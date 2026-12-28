import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { RATE_LIMITS, rateLimitIp, throttle } from '@/server/auth/rate-limit';
import type { RequestContext } from '@/server/authz/context';
import { commentPolicy, postPolicy } from '@/server/authz/policies';
import { assertCan, can, isClient } from '@/server/authz/policy';
import { type DbOrTx, getDb, type Transaction, withTransaction } from '@/server/db/client';
import { approvalLinks, comments, MorphType, mediaAssets, posts, users } from '@/server/db/schema';
import {
  DomainError,
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  ValidationError,
} from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { displayTimezone } from '@/server/modules/clients/queries';
import { findPostByUlid, type PostRow } from '@/server/modules/posts/records';
import { POST_MESSAGES } from '@/server/modules/posts/rules';
import type { MagicLinkCommentData } from '@/shared/approvals-view';
import { ApprovalRole, UserType } from '@/shared/enums';
import { isPostVisibleToClient, QUEUE_MESSAGES } from '@/shared/rules/approval-queue';
import { APPROVAL_ROLE_MESSAGES, accessComments } from '@/shared/rules/approval-roles';
import { APPROVAL_MESSAGES, magicLinkUnavailableReason } from '@/shared/rules/approvals';
import { isVideoMime } from '@/shared/rules/media';
import {
  formatTimecode,
  timecodeFitsDuration,
  VIDEO_REVIEW_MESSAGES,
} from '@/shared/rules/video-review';
import {
  commentDoneSchema,
  commentSchema,
  APPROVAL_FORM_FIELDS as F,
  magicLinkCommentSchema,
} from '@/shared/schemas/approvals';
import { clientConversation } from '../comments-view';
import { MagicLinkUnavailableError } from '../magic-link-errors';
import { approvalPeopleOf, currentLinkAccess } from '../people';
import { assertPortalCan } from '../portal-access';
import {
  type ApprovalLinkRow,
  clientBasics,
  findLinkByToken,
  findPendingApproval,
} from '../records';
import { mediaOfDeliveries, reviewableMediaIds } from '../rounds';

/** Erro do campo com a mesma frase como mensagem geral (as telas a mostram junto do botão). */
function fieldError(field: string, message: string): ValidationError {
  return new ValidationError({ [field]: [message] }, message);
}

type MediaAssetRow = typeof mediaAssets.$inferSelect;

/**
 * A mídia citada pelo comentário (ESPEC-FASE-5, V.4 item 1, V-D13): tem de ser do post — da versão
 * atual ou de uma V entregue (`currentOnly`: só a atual, no link mágico, que mostra só ela) —,
 * senão 422; de outro cliente, 403 (como todo registro de outro cliente carregado por ULID). Com
 * marca de tempo: a mídia tem de ser vídeo e o momento caber na duração (com 1 s de folga; sem
 * duração, até 3 h). Tempo sem mídia: vale o único vídeo da versão atual; com zero ou vários,
 * 422 pedindo para escolher.
 */
async function resolveCommentMedia(
  db: DbOrTx,
  post: PostRow,
  mediaUlid: string | null,
  timecodeMs: number | null,
  options: { currentOnly?: boolean } = {},
): Promise<MediaAssetRow | null> {
  if (mediaUlid === null) {
    if (timecodeMs === null) {
      return null;
    }
    const current = await mediaOfDeliveries(db, post, []);
    const videos = current.current.filter((item) => isVideoMime(item.asset.mimeType));
    const only = videos.length === 1 ? videos[0] : undefined;
    if (only === undefined) {
      throw fieldError(F.timecode, VIDEO_REVIEW_MESSAGES.timecodeNeedsVideo);
    }
    return checkTimecode(only.asset, timecodeMs);
  }
  if (!isUlid(mediaUlid)) {
    throw fieldError(F.mediaUlid, VIDEO_REVIEW_MESSAGES.mediaNotInPost);
  }
  const [asset] = await db
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.ulid, mediaUlid), isNull(mediaAssets.deletedAt)))
    .limit(1);
  if (asset === undefined) {
    throw fieldError(F.mediaUlid, VIDEO_REVIEW_MESSAGES.mediaNotInPost);
  }
  if (asset.clientId !== post.clientId) {
    throw new ForbiddenError();
  }
  const allowed = options.currentOnly
    ? new Set((await mediaOfDeliveries(db, post, [])).current.map((item) => item.asset.id))
    : await reviewableMediaIds(db, post);
  if (!allowed.has(asset.id)) {
    throw fieldError(F.mediaUlid, VIDEO_REVIEW_MESSAGES.mediaNotInPost);
  }
  return timecodeMs === null ? asset : checkTimecode(asset, timecodeMs);
}

function checkTimecode(asset: MediaAssetRow, timecodeMs: number): MediaAssetRow {
  if (!isVideoMime(asset.mimeType)) {
    throw fieldError(F.timecode, VIDEO_REVIEW_MESSAGES.timecodeNeedsVideo);
  }
  if (!timecodeFitsDuration(timecodeMs, asset.durationMs)) {
    throw fieldError(
      F.timecode,
      VIDEO_REVIEW_MESSAGES.timecodeTooLong(formatTimecode(asset.durationMs ?? 0)),
    );
  }
  return asset;
}

/**
 * Comentário na conversa do post (`ApprovalQueue::comment`, APROVACAO-058):
 * `view` no post **e** `comments.create` (a fila do Laravel só conferia o
 * `view`, APROVACAO-310); texto obrigatório até 2000 caracteres, sem
 * controles; preso à versão atual. "Interno" só vale com `comments.internal`
 * (owner, admin, gestor, criador): o usuário do cliente que marca a caixa
 * por fora grava um comentário normal, sem erro (APROVACAO-104). Criar
 * comentário não notifica ninguém (APROVACAO-059). Comentário interno nunca
 * chega ao cliente: as consultas do link mágico, do portal e dos e-mails
 * filtram `is_internal` (APROVACAO-103). O usuário do cliente não comenta
 * em rascunho nem em revisão interna, que o portal não mostra (404, como a
 * página do post do portal; no Laravel comentava em qualquer post do
 * cliente pelo id, APROVACAO-328). Post de cliente arquivado → 404
 * (`clientArchivedEdit`), sem gravar: o usuário do cliente já recebe o 404
 * do perfil inativo no `assertPortalCan`; owner/admin, que alcançam o
 * arquivado, também não comentam (como a edição, seção 19).
 *
 * Fase 5 (A.6, A-D11): a regra é `postPolicy.comment` — `comments.create` na área `conteudo` e,
 * para o usuário do cliente, papel diferente de "Acompanha"; quem acompanha recebe 403 com o que
 * fazer (pedir o papel Revisa), sem gravar.
 *
 * Revisão de vídeo (V.4 item 1, V-D2, V-D13): o comentário pode citar uma mídia do post (atual ou
 * de uma V entregue) e um momento do vídeo; ganha ULID (para "Marcar como feito").
 */
export async function createPostComment(
  ctx: RequestContext,
  input: unknown,
): Promise<{ internal: boolean; message: string }> {
  const data = parseInput(commentSchema, input);
  return withTransaction(async (tx) => {
    const post = await findPostByUlid(data.postUlid, tx);
    await assertPortalCan(ctx, 'view', post, tx);
    if (isClient(ctx) && !isPostVisibleToClient(post.status)) {
      throw new NotFoundError(QUEUE_MESSAGES.portalPostInPreparation);
    }
    if (isClient(ctx) && ctx.approvalRoles.get(post.clientId) === ApprovalRole.Follower) {
      throw new ForbiddenError(APPROVAL_ROLE_MESSAGES.followerCannotComment);
    }
    assertCan(ctx, postPolicy, 'comment', post);
    if ((await clientBasics(post.clientId, tx)).deletedAt !== null) {
      throw new NotFoundError(POST_MESSAGES.clientArchivedEdit);
    }
    const media = await resolveCommentMedia(tx, post, data.mediaUlid, data.timecode);
    const internal = data.internal && can(ctx, commentPolicy, 'createInternal');
    await tx.insert(comments).values({
      clientId: post.clientId,
      commentableType: MorphType.Post,
      commentableId: post.id,
      userId: ctx.user?.id ?? null,
      body: data.body,
      isInternal: internal,
      postVersion: post.currentVersion,
      mediaAssetId: media?.id ?? null,
      timecodeMs: media === null ? null : data.timecode,
    });
    return {
      internal,
      message: internal ? APPROVAL_MESSAGES.internalCommentSaved : APPROVAL_MESSAGES.commentSaved,
    };
  });
}

// ---------------------------------------------------------------------------
// Comentário avulso pelo link mágico (V-D12)

export interface MagicLinkCommentResult {
  message: string;
  data: MagicLinkCommentData;
}

/** Limite próprio do comentário pelo link, com o texto que diz o que fazer (o texto fica no campo). */
async function throttleComment(limit: (typeof RATE_LIMITS)['magicLinkComment'], key: string) {
  try {
    await throttle(limit, key);
  } catch (error) {
    if (error instanceof RateLimitedError) {
      throw new RateLimitedError(error.retryAfterSeconds, VIDEO_REVIEW_MESSAGES.tooManyComments);
    }
    throw error;
  }
}

/**
 * O link ainda serve para comentar? Revogado → 404 (como a mídia do link); vencido ou de versão
 * que mudou → 410 com o motivo. **Esgotado não impede**: o comentário não gasta uso, e a abertura
 * que gastou o último uso não pode deixar a pessoa sem comentar na tela que acabou de abrir.
 */
function assertLinkComments(
  link: Pick<ApprovalLinkRow, 'boundVersion' | 'revokedAt' | 'expiresAt' | 'usedCount' | 'maxUses'>,
  currentVersion: number | null,
  now: Date,
): void {
  const reason = magicLinkUnavailableReason({ ...link, usedCount: 0 }, currentVersion, now);
  if (reason === 'revoked') {
    throw new NotFoundError(APPROVAL_MESSAGES.magicLinkGone);
  }
  if (reason !== null) {
    throw new MagicLinkUnavailableError(reason);
  }
}

async function assertClientActive(clientId: number, db: DbOrTx): Promise<void> {
  const client = await clientBasics(clientId, db);
  if (client.deletedAt !== null) {
    throw new NotFoundError(APPROVAL_MESSAGES.magicLinkGone);
  }
}

/** Versão atual do post do link (o motivo "alterado"), sem travar. */
async function currentVersionOf(postId: number | null): Promise<number | null> {
  if (postId === null) {
    return null;
  }
  const [row] = await getDb()
    .select({ version: posts.currentVersion })
    .from(posts)
    .where(and(eq(posts.id, postId), isNull(posts.deletedAt)))
    .limit(1);
  return row?.version ?? null;
}

/** O post do formulário, por ULID, travado para leitura (`FOR SHARE`); excluído ou inexistente → 404. */
async function lockPostForComment(tx: Transaction, postUlid: string): Promise<PostRow> {
  if (!isUlid(postUlid)) {
    throw new NotFoundError(POST_MESSAGES.postNotFound);
  }
  const [post] = await tx
    .select()
    .from(posts)
    .where(and(eq(posts.ulid, postUlid), isNull(posts.deletedAt)))
    .limit(1)
    .for('share');
  if (post === undefined) {
    throw new NotFoundError(POST_MESSAGES.postNotFound);
  }
  return post;
}

/**
 * Comentário avulso pelo link mágico (ESPEC-FASE-5, V-D12; caso de uso único, A.10 itens 5 e 6),
 * sem login e ignorando quem estiver logado:
 *
 * - limites próprios, antes de tudo: 60 por hora por IP e 100 por dia por link (no Redis); **não
 *   consome uso do link** (`used_count` conta aberturas);
 * - link inexistente ou revogado → 404; vencido ou de post editado → 410; cliente arquivado → 404;
 * - acesso (A-D6): link `view` → 403; link com destinatário cujo papel efetivo atual é
 *   "Acompanha" (ou que perdeu o módulo Aprovações, A.6 item 5) → 403, com o mesmo texto;
 * - na transação, a ordem de travas da A.8: post (`FOR SHARE`) → pessoas (`FOR SHARE`, só com
 *   destinatário) → link (`FOR SHARE`); post de outro cliente → 403; link de um post comentando
 *   outro post → 403; no lote, a versão do cartão tem de ser a atual (409);
 * - só enquanto há pedido pendente da versão atual (depois da decisão, 409: a conversa fica só
 *   para leitura);
 * - o nome vem do destinatário; sem ele, "Seu nome" é obrigatório (422);
 * - grava `user_id` nulo, `guest_name`, `guest_email` do link, nunca interno, preso à versão atual,
 *   com a mídia e o momento (só mídia da versão atual: o link não mostra as Vs anteriores);
 * - não manda e-mail (APROVACAO-059): "Solicitar ajustes" fecha a rodada e avisa a equipe.
 */
export async function commentByMagicLink(
  token: string,
  input: unknown,
  options: { ip: string; now?: Date },
): Promise<MagicLinkCommentResult> {
  const now = options.now ?? new Date();
  await throttleComment(RATE_LIMITS.magicLinkComment, rateLimitIp(options.ip));
  const link = await findLinkByToken(token);
  if (link === null) {
    throw new NotFoundError(APPROVAL_MESSAGES.magicLinkGone);
  }
  await throttleComment(RATE_LIMITS.magicLinkCommentPerLink, link.ulid);
  await assertClientActive(link.clientId, getDb());
  assertLinkComments(link, await currentVersionOf(link.postId), now);
  const { people } = await approvalPeopleOf(link.clientId, getDb());
  if (!accessComments(currentLinkAccess(link, people))) {
    throw new ForbiddenError(VIDEO_REVIEW_MESSAGES.linkViewCannotComment);
  }
  const data = parseInput(magicLinkCommentSchema, input);
  const guestName = link.recipientName ?? data.name;
  if (guestName === null) {
    throw fieldError(F.name, VIDEO_REVIEW_MESSAGES.nameRequired);
  }

  return withTransaction(async (tx) => {
    const post = await lockPostForComment(tx, data.postUlid);
    if (post.clientId !== link.clientId) {
      throw new ForbiddenError();
    }
    if (link.postId !== null && link.postId !== post.id) {
      throw new ForbiddenError(VIDEO_REVIEW_MESSAGES.linkOtherPost);
    }
    // Lote: o link não é preso à versão; a do cartão vem no formulário e tem de ser a atual.
    if (link.postId === null && data.expectedVersion !== post.currentVersion) {
      throw new DomainError(APPROVAL_MESSAGES.batchVersionChanged(post.currentVersion), {
        code: 'approval_version_changed',
        status: 409,
      });
    }
    await assertClientActive(link.clientId, tx);
    // O acesso de novo com as pessoas travadas (users → client_user → approval_guests): o
    // rebaixamento confirmado antes já vale; o que chega depois espera este comentário.
    if (link.recipientEmail !== null) {
      const locked = await approvalPeopleOf(link.clientId, tx, { forLinks: true });
      if (!accessComments(currentLinkAccess(link, locked.people))) {
        throw new ForbiddenError(VIDEO_REVIEW_MESSAGES.linkViewCannotComment);
      }
    }
    const [lockedLink] = await tx
      .select()
      .from(approvalLinks)
      .where(eq(approvalLinks.id, link.id))
      .limit(1)
      .for('share');
    if (lockedLink === undefined) {
      throw new NotFoundError(APPROVAL_MESSAGES.magicLinkGone);
    }
    assertLinkComments(lockedLink, link.postId === null ? null : post.currentVersion, now);
    const pending = await findPendingApproval(post.id, post.currentVersion, tx);
    if (pending === null) {
      throw new DomainError(VIDEO_REVIEW_MESSAGES.commentsClosed, {
        code: 'approval_comments_closed',
        status: 409,
      });
    }
    const media = await resolveCommentMedia(tx, post, data.mediaUlid, data.timecode, {
      currentOnly: true,
    });
    await tx.insert(comments).values({
      clientId: post.clientId,
      commentableType: MorphType.Post,
      commentableId: post.id,
      userId: null,
      guestName,
      guestEmail: link.recipientEmail,
      body: data.body,
      isInternal: false,
      postVersion: post.currentVersion,
      mediaAssetId: media?.id ?? null,
      timecodeMs: media === null ? null : data.timecode,
    });
    const client = await clientBasics(post.clientId, tx);
    return {
      message: VIDEO_REVIEW_MESSAGES.commentSavedLink,
      data: {
        postUlid: post.ulid,
        comments: await clientConversation(tx, post, displayTimezone(client.timezone)),
      },
    };
  });
}

// ---------------------------------------------------------------------------
// "Marcar como feito" (V-D14)

/**
 * "Marcar como feito" / "Desfazer feito" num pedido do cliente (V-D14): `view` no post e
 * `commentPolicy.resolve` (só a agência, com `posts.view` no cliente). Só comentário **não
 * interno do cliente** (convidado do link ou usuário do cliente); comentário antigo sem ULID não
 * ganha "Feito". Grava ou limpa `resolved_at`/`resolved_by`, com auditoria (`Comment updated`,
 * sem o texto do comentário). Marcar o que já está marcado não grava de novo. Cliente arquivado →
 * 404 (como a edição).
 */
export async function setCommentDone(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ message: string; changed: boolean }> {
  const data = parseInput(commentDoneSchema, input);
  return withTransaction(async (tx) => {
    const post = await findPostByUlid(data.postUlid, tx);
    assertCan(ctx, postPolicy, 'view', post);
    if ((await clientBasics(post.clientId, tx)).deletedAt !== null) {
      throw new NotFoundError(POST_MESSAGES.clientArchivedEdit);
    }
    if (!isUlid(data.commentUlid)) {
      throw new NotFoundError(VIDEO_REVIEW_MESSAGES.doneNoUlid);
    }
    const [row] = await tx
      .select({ comment: comments, authorType: users.type })
      .from(comments)
      .leftJoin(users, eq(users.id, comments.userId))
      .where(
        and(
          eq(comments.ulid, data.commentUlid),
          eq(comments.commentableType, MorphType.Post),
          eq(comments.commentableId, post.id),
          isNull(comments.deletedAt),
        ),
      )
      .limit(1)
      .for('update', { of: comments });
    if (row === undefined) {
      throw new NotFoundError(
        'Este comentário não está mais neste post. Atualize a página para ver a conversa atual.',
      );
    }
    const { comment } = row;
    assertCan(ctx, commentPolicy, 'resolve', comment);
    const fromClient =
      !comment.isInternal && (comment.userId === null || row.authorType === UserType.Client);
    if (!fromClient) {
      throw new DomainError(VIDEO_REVIEW_MESSAGES.doneOnlyClient, {
        code: 'comment_not_from_client',
        status: 422,
      });
    }
    const isDone = comment.resolvedAt !== null;
    if (isDone === data.done) {
      return {
        message: data.done ? VIDEO_REVIEW_MESSAGES.doneSaved : VIDEO_REVIEW_MESSAGES.doneUndone,
        changed: false,
      };
    }
    const resolvedAt = data.done ? now : null;
    await tx
      .update(comments)
      .set({ resolvedAt, resolvedBy: data.done ? (ctx.user?.id ?? null) : null, updatedAt: now })
      .where(eq(comments.id, comment.id));
    await recordActivity(
      {
        logName: 'Comment',
        description: 'updated',
        event: 'updated',
        subject: { type: MorphType.Post, id: post.id },
        causerId: ctx.user?.id ?? null,
        properties: {
          client_id: post.clientId,
          post_ulid: post.ulid,
          comment_ulid: comment.ulid,
          old: { resolved_at: comment.resolvedAt?.toISOString() ?? null },
          attributes: { resolved_at: resolvedAt?.toISOString() ?? null },
        },
      },
      tx,
    );
    return {
      message: data.done ? VIDEO_REVIEW_MESSAGES.doneSaved : VIDEO_REVIEW_MESSAGES.doneUndone,
      changed: true,
    };
  });
}
