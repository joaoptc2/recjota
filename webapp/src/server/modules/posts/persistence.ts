import 'server-only';
import { and, eq, inArray, isNull, lt, or } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import type { DbOrTx } from '@/server/db/client';
import {
  approvalLinks,
  clientSettings,
  clients,
  mediaAssets,
  postMedia,
  posts,
  postVersions,
} from '@/server/db/schema';
import { DomainError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { ApprovalStatus, PostStatus, PostType } from '@/shared/enums';
import { sameMinute, truncateToMinute } from '@/shared/rules/datetime';
import {
  containerContentKey,
  isApprovedVersionCurrent,
  relevantContentKey,
  requiresApproval,
  returnsToClientOnEdit,
  VERSION_SUMMARIES,
  versionSnapshot,
} from '@/shared/rules/post-lifecycle';
import { loadPostMedia, type PostMediaWithAsset, type PostRow } from './records';
import { POST_MESSAGES } from './rules';
import {
  clearedContainerColumns,
  clearedFailureColumns,
  keepsFailedContainer,
  transitionPost,
} from './transition';

/**
 * Peças internas dos casos de uso de post (CreatePost, UpdatePost,
 * SyncPostMedia, RecordPostVersion do Laravel). Recebem dados já validados
 * e autorizados, sempre dentro de uma transação aberta pelo caso de uso.
 */

/** Item de mídia do post (`PostData::media`). */
export interface PostMediaInput {
  mediaAssetId: number;
  altText?: string | null;
  thumbnailOffsetMs?: number | null;
}

/** Entrada tipada de criação e edição (`PostData`, POSTS-036). `scheduledAt` em UTC. */
export interface PostInput {
  clientId: number;
  type: PostType;
  caption: string | null;
  firstComment: string | null;
  socialAccountId: number | null;
  campaignId: number | null;
  scheduledAt: Date | null;
  media: readonly PostMediaInput[];
  /** Quem criou (só na criação; editar não troca o autor, POSTS-216). */
  createdBy: number | null;
}

function causerId(ctx: RequestContext): number | null {
  return ctx.user?.id ?? null;
}

// ---------------------------------------------------------------------------
// SyncPostMedia (POSTS-042 a POSTS-044, POSTS-325)

/**
 * Confere a mídia antes de gravar, na ordem do Laravel: (1) quantidade
 * acima do máximo do tipo; (2) mídia de outro cliente; (3) mídia repetida.
 * Diferença (POSTS-325): a checagem de cliente também vê as excluídas e as
 * inexistentes, recusadas com mensagem (no Laravel, a excluída de outro
 * cliente passava e a inexistente virava erro de banco).
 *
 * As mídias são lidas com `FOR KEY SHARE` (B-09): a exclusão na Biblioteca
 * trava a mídia com `FOR UPDATE`, conta os posts que a usam e só então faz o
 * soft delete e apaga os arquivos. Sem a trava, uma exclusão confirmada entre
 * esta leitura e o INSERT em `post_media` contava 0 vínculos, apagava os
 * arquivos, e o post ficava apontando para uma mídia excluída e sem arquivo.
 * Com ela, quem chega depois espera: se o salvamento travou primeiro, a
 * exclusão vê o vínculo novo e responde "em uso" (409); se a exclusão travou
 * primeiro, esta leitura devolve a linha já excluída (`deleted_at`, relida
 * depois da espera no READ COMMITTED) e o salvamento recusa no campo. `KEY
 * SHARE` não espera o worker que grava a miniatura (UPDATE sem mudar a
 * chave) e não se cruza com a exclusão (post → mídia aqui, só mídia lá).
 */
export async function assertMediaForPost(
  db: DbOrTx,
  post: { clientId: number; type: PostType },
  items: readonly PostMediaInput[],
): Promise<void> {
  const max = PostType.maxMediaItems(post.type);
  if (items.length > max) {
    throw ValidationError.field(
      'media',
      `${PostType.label(post.type)} aceita no máximo ${max} ${max === 1 ? 'mídia' : 'itens'}.`,
    );
  }
  if (items.length === 0) {
    return;
  }
  const ids = items.map((item) => item.mediaAssetId);
  const found = await db
    .select({
      id: mediaAssets.id,
      clientId: mediaAssets.clientId,
      filename: mediaAssets.filename,
      deletedAt: mediaAssets.deletedAt,
    })
    .from(mediaAssets)
    .where(inArray(mediaAssets.id, ids))
    .for('key share');
  if (found.some((asset) => asset.clientId !== post.clientId)) {
    throw ValidationError.field('media', POST_MESSAGES.mediaOtherClient);
  }
  if (new Set(found.map((asset) => asset.id)).size !== new Set(ids).size) {
    throw ValidationError.field('media', POST_MESSAGES.mediaNotFound);
  }
  const deleted = found.find((asset) => asset.deletedAt !== null);
  if (deleted !== undefined) {
    throw ValidationError.field('media', POST_MESSAGES.mediaDeleted(deleted.filename));
  }
  if (new Set(ids).size !== ids.length) {
    throw ValidationError.field('media', POST_MESSAGES.mediaDuplicated);
  }
}

/**
 * Substitui a mídia do post na ordem recebida (`position` 0, 1, 2…). Apaga e
 * recria por causa do índice único `(post_id, position)`: reordenar nunca
 * colide (POSTS-044). Diferenças do Laravel (POSTS-243, POSTS-342): o texto
 * alternativo, o `thumbnail_offset_ms` e o `cover_path` de uma mídia que
 * continua no post são mantidos quando o item não traz outro valor; e lista
 * igual à gravada (mesmas mídias, mesma ordem, mesmo texto alternativo) não
 * mexe em nada.
 */
export async function syncPostMedia(
  db: DbOrTx,
  post: Pick<PostRow, 'id' | 'clientId' | 'type'>,
  items: readonly PostMediaInput[],
  existing?: readonly PostMediaWithAsset[],
): Promise<boolean> {
  await assertMediaForPost(db, post, items);
  const current = existing ?? (await loadPostMedia(post.id, db));
  const previous = new Map(current.map((row) => [row.mediaAssetId, row]));
  const next = items.map((item, position) => {
    const before = previous.get(item.mediaAssetId);
    return {
      postId: post.id,
      mediaAssetId: item.mediaAssetId,
      position,
      altText: item.altText !== undefined ? item.altText : (before?.altText ?? null),
      thumbnailOffsetMs:
        item.thumbnailOffsetMs !== undefined
          ? item.thumbnailOffsetMs
          : (before?.thumbnailOffsetMs ?? null),
      coverPath: before?.coverPath ?? null,
    };
  });
  const unchanged =
    next.length === current.length &&
    next.every((item, index) => {
      const row = current[index];
      return (
        row !== undefined &&
        row.mediaAssetId === item.mediaAssetId &&
        row.position === item.position &&
        row.altText === item.altText &&
        row.thumbnailOffsetMs === item.thumbnailOffsetMs
      );
    });
  if (unchanged) {
    return false;
  }
  await db.delete(postMedia).where(eq(postMedia.postId, post.id));
  if (next.length > 0) {
    await db.insert(postMedia).values(next);
  }
  return true;
}

// ---------------------------------------------------------------------------
// RecordPostVersion (POSTS-045, POSTS-046)

/** Grava a versão `current_version` do post com o snapshot e o resumo. */
export async function recordPostVersion(
  db: DbOrTx,
  post: PostRow,
  summary: string,
  authorId: number | null,
): Promise<void> {
  const media = await loadPostMedia(post.id, db);
  await db.insert(postVersions).values({
    postId: post.id,
    version: post.currentVersion,
    snapshot: versionSnapshot({
      type: post.type,
      caption: post.caption,
      firstComment: post.firstComment,
      scheduledAt: post.scheduledAt,
      socialAccountId: post.socialAccountId,
      campaignId: post.campaignId,
      status: post.status,
      media: media.map((item) => ({
        mediaAssetId: item.mediaAssetId,
        position: item.position,
        altText: item.altText,
        thumbnailOffsetMs: item.thumbnailOffsetMs,
        filename: item.filename,
        checksum: item.checksum,
      })),
    }),
    changeSummary: summary,
    createdBy: authorId,
  });
}

// ---------------------------------------------------------------------------
// CreatePost (POSTS-039 a POSTS-041)

/**
 * Cria o post em rascunho: `approval_status` = `not_required` quando o
 * cliente dispensou aprovação (`client_settings.approval_required = false`),
 * senão `pending` (sem configuração salva também é `pending`, CLIENTES-016);
 * `current_version` nasce 1 pelo padrão da coluna; mídia sincronizada;
 * versão 1 "Rascunho criado"; auditoria `created`.
 */
export async function createPostRecord(
  db: DbOrTx,
  ctx: RequestContext,
  input: PostInput,
  options: { siblingGroupId?: number | null } = {},
): Promise<PostRow> {
  const [client] = await db
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.id, input.clientId), isNull(clients.deletedAt)))
    .limit(1);
  if (client === undefined) {
    throw new NotFoundError(POST_MESSAGES.clientNotFound);
  }
  const [settings] = await db
    .select({ approvalRequired: clientSettings.approvalRequired })
    .from(clientSettings)
    .where(eq(clientSettings.clientId, client.id))
    .limit(1);
  const [created] = await db
    .insert(posts)
    .values({
      clientId: client.id,
      type: input.type,
      caption: input.caption,
      firstComment: input.firstComment,
      socialAccountId: input.socialAccountId,
      campaignId: input.campaignId,
      scheduledAt: truncateToMinute(input.scheduledAt),
      createdBy: input.createdBy,
      siblingGroupId: options.siblingGroupId ?? null,
      status: PostStatus.Draft,
      approvalStatus:
        settings?.approvalRequired === false ? ApprovalStatus.NotRequired : ApprovalStatus.Pending,
    })
    .returning();
  if (created === undefined) {
    throw new DomainError('Não foi possível criar o post agora. Tente de novo em instantes.');
  }
  if (input.media.length > 0) {
    await syncPostMedia(db, created, input.media, []);
  }
  await recordPostVersion(db, created, VERSION_SUMMARIES.created, input.createdBy);
  await auditModelChange(
    { model: 'Post', event: 'created', subjectId: created.id, after: created, causer: ctx },
    db,
  );
  return created;
}

// ---------------------------------------------------------------------------
// UpdatePost (POSTS-047 a POSTS-052)

export interface UpdateResult {
  post: PostRow;
  /** Nasceu versão nova (o conteúdo que o cliente vê mudou). */
  versionCreated: boolean;
  /** O post voltou para o cliente (era aprovado/agendado). */
  returnedToClient: boolean;
}

function contentOf(post: PostRow, media: readonly PostMediaWithAsset[]) {
  return relevantContentKey({
    type: post.type,
    caption: post.caption,
    firstComment: post.firstComment,
    scheduledAt: post.scheduledAt,
    socialAccountId: post.socialAccountId,
    media: media.map((item) => ({
      mediaAssetId: item.mediaAssetId,
      position: item.position,
      altText: item.altText,
    })),
  });
}

function containerOf(post: PostRow, media: readonly PostMediaWithAsset[]) {
  return containerContentKey({
    type: post.type,
    caption: post.caption,
    socialAccountId: post.socialAccountId,
    media: media.map((item) => ({
      mediaAssetId: item.mediaAssetId,
      position: item.position,
      thumbnailOffsetMs: item.thumbnailOffsetMs,
      coverPath: item.coverPath,
    })),
  });
}

/**
 * Edita o post (já travado com `FOR UPDATE` por quem chama). Grava os
 * campos e a mídia; se o "conteúdo relevante" (o que o cliente vê) mudou,
 * incrementa `current_version` e grava a versão ("Conteúdo alterado" ou o
 * resumo dado). Post aprovado ou agendado volta para `awaiting_client`, com
 * `approval_status` pendente, sem `approved_version` e com os links
 * mágicos da versão anterior revogados (POSTS-051). Nos demais status, só a
 * versão muda (POSTS-052).
 *
 * Diferenças do Laravel, registradas na ARQUITETURA: campo vazio limpa o
 * valor gravado e lista de mídia vazia tira todas as mídias (no Laravel a
 * edição não conseguia limpar nada, POSTS-215); o autor (`created_by`) não
 * muda (POSTS-216); data no mesmo minuto da gravada não muda (POSTS-339); e
 * um post "Falhou" de cliente com aprovação cujo conteúdo mudou volta para
 * rascunho (a aprovação era de outra versão e "Falhou" não tem transição
 * para "Aguardando cliente"), zerando a falha — no Laravel ele ficava preso
 * (POSTS-309). E o container mantido por uma falha transitória no
 * `media_publish` sai (com `publish_meta`) quando muda o que vai nele —
 * tipo, legenda, conta ou mídia —, em qualquer status: no Laravel ele era
 * reaproveitado e o Instagram publicava a versão antiga (INSTAGRAM-226).
 * Mudar só a data ou o primeiro comentário o mantém (`containerContentKey`), inclusive quando
 * o post "Falhou" com aprovação volta para rascunho.
 */
export async function updatePostRecord(
  db: DbOrTx,
  ctx: RequestContext,
  before: PostRow,
  input: Omit<PostInput, 'clientId' | 'createdBy'>,
  options: { summary?: string } = {},
): Promise<UpdateResult> {
  const mediaBefore = await loadPostMedia(before.id, db);
  const scheduledAt = sameMinute(before.scheduledAt, input.scheduledAt)
    ? before.scheduledAt
    : truncateToMinute(input.scheduledAt);
  const fields = {
    type: input.type,
    caption: input.caption,
    firstComment: input.firstComment,
    socialAccountId: input.socialAccountId,
    campaignId: input.campaignId,
    scheduledAt,
  };
  await syncPostMedia(db, { ...before, type: input.type }, input.media, mediaBefore);
  const mediaAfter = await loadPostMedia(before.id, db);
  const draft: PostRow = { ...before, ...fields };
  const changed = contentOf(draft, mediaAfter) !== contentOf(before, mediaBefore);
  const fieldsChanged = Object.entries(fields).some(([key, value]) => {
    const previous = before[key as keyof typeof fields];
    return value instanceof Date || previous instanceof Date
      ? !sameMinute((previous as Date | null) ?? null, (value as Date | null) ?? null)
      : previous !== value;
  });
  const containerChanges =
    before.externalContainerId !== null &&
    containerOf(draft, mediaAfter) !== containerOf(before, mediaBefore)
      ? clearedContainerColumns()
      : {};
  const containerStale = Object.keys(containerChanges).length > 0;

  if (!changed) {
    // Sem mudança no que o cliente vê: grava o resto (a campanha) sem versão nova (POSTS-217).
    if (!fieldsChanged && !containerStale) {
      return { post: before, versionCreated: false, returnedToClient: false };
    }
    const [saved] = await db
      .update(posts)
      .set({ ...fields, ...containerChanges })
      .where(eq(posts.id, before.id))
      .returning();
    const post = saved ?? before;
    await auditModelChange(
      { model: 'Post', event: 'updated', subjectId: post.id, before, after: post, causer: ctx },
      db,
    );
    return { post, versionCreated: false, returnedToClient: false };
  }

  const version = before.currentVersion + 1;
  // Fora de "Falhou", `last_error` é o aviso do adiamento por cota com a data que o motor
  // escolheu ("…reagendado automaticamente para {data}"): a versão nova criada por uma pessoa o
  // tira, senão ele voltaria com a data velha quando o post voltasse a "Agendado" (aprovação
  // com publicação automática). Em "Falhou" o motivo da falha continua valendo.
  const staleNotice = before.status === PostStatus.Failed ? {} : { lastError: null };
  let post: PostRow;
  let returnedToClient = false;
  if (returnsToClientOnEdit(before.status)) {
    post = await transitionPost(db, before, PostStatus.AwaitingClient, {
      ...fields,
      ...containerChanges,
      ...staleNotice,
      currentVersion: version,
      approvalStatus: ApprovalStatus.Pending,
      approvedVersion: null,
    });
    returnedToClient = true;
    // Link emitido para a versão anterior (ou sem versão) não decide mais nada.
    await db
      .update(approvalLinks)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(approvalLinks.postId, post.id),
          isNull(approvalLinks.revokedAt),
          or(isNull(approvalLinks.boundVersion), lt(approvalLinks.boundVersion, version)),
        ),
      );
  } else if (before.status === PostStatus.Failed && requiresApproval(before)) {
    // O container mantido pela falha no `media_publish` (inclusive a 6ª sem resposta, que
    // esgotou, ou a reconsulta dele que caiu: `publishOutcomeUnknown`) fica se o que vai nele
    // não mudou:
    // aprovado de novo, o motor o reconsulta e para em PUBLISHED se a Meta publicou. Zerá-lo
    // aqui levaria a um container novo e a um segundo `media_publish` — o post em dobro
    // (ARQUITETURA §25).
    post = await transitionPost(db, before, PostStatus.Draft, {
      ...fields,
      ...clearedFailureColumns({ keepContainer: keepsFailedContainer(before) && !containerStale }),
      currentVersion: version,
      approvalStatus: ApprovalStatus.Pending,
      approvedVersion: null,
    });
  } else {
    const [saved] = await db
      .update(posts)
      .set({ ...fields, ...containerChanges, ...staleNotice, currentVersion: version })
      .where(eq(posts.id, before.id))
      .returning();
    if (saved === undefined) {
      throw new NotFoundError(POST_MESSAGES.postNotFound);
    }
    post = saved;
  }
  await recordPostVersion(db, post, options.summary ?? VERSION_SUMMARIES.changed, causerId(ctx));
  await auditModelChange(
    { model: 'Post', event: 'updated', subjectId: post.id, before, after: post, causer: ctx },
    db,
  );
  return { post, versionCreated: true, returnedToClient };
}

/** A aprovação continua valendo depois de uma mudança só de data? (POSTS-229) */
export function keepsApprovalOnReschedule(post: PostRow): boolean {
  return isApprovedVersionCurrent(post);
}
