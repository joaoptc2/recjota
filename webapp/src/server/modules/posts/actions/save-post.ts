import 'server-only';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { Permission } from '@/server/authz/permissions';
import { clientPolicy, postPolicy } from '@/server/authz/policies';
import { allows, assertCan, can } from '@/server/authz/policy';
import { type DbOrTx, type Transaction, withTransaction } from '@/server/db/client';
import { campaigns, clients, mediaAssets, socialAccounts } from '@/server/db/schema';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import {
  type ClientRow,
  displayTimezone,
  findClientByUlid,
} from '@/server/modules/clients/queries';
import { PostStatus } from '@/shared/enums';
import { resolveLocalInput, sameMinute } from '@/shared/rules/datetime';
import {
  POST_FORM_MESSAGES,
  type PostComposerData,
  postComposerSchema,
} from '@/shared/schemas/posts';
import { createPostRecord, type PostInput, updatePostRecord } from '../persistence';
import { countSiblings, findPostByUlid, lockPostById, type PostRow } from '../records';
import { POST_MESSAGES } from '../rules';

export type SaveMode = 'autosave' | 'save';

export interface SavePostResult {
  post: PostRow;
  client: Pick<ClientRow, 'id' | 'ulid' | 'name' | 'timezone'>;
  /** O post nasceu nesta chamada. */
  created: boolean;
  versionCreated: boolean;
  returnedToClient: boolean;
  /** Posts irmãos criados nesta chamada ("Publicar também em"). */
  siblings: PostRow[];
}

/**
 * Pode editar este post? Sem `posts.update` no cliente (ou cliente alheio) →
 * 403 pela policy. Com a permissão, mas em status que não se edita
 * (publicando, publicado, cancelado), a resposta é a frase do Laravel
 * ("Este post está publicado e não pode mais ser editado.", 409), não um
 * 403 sem explicação: é o que o composer aberto mostra quando o motor leva o
 * post adiante enquanto alguém escreve (POSTS-332).
 */
export function assertCanEditPost(ctx: RequestContext, post: PostRow): void {
  if (!allows(ctx, Permission.PostsUpdate, post.clientId)) {
    throw new ForbiddenError();
  }
  if (!can(ctx, postPolicy, 'update', post)) {
    throw new DomainError(POST_MESSAGES.notEditable(post.status), {
      code: 'post_not_editable',
      status: 409,
    });
  }
}

async function clientById(
  db: DbOrTx,
  id: number,
  missingMessage: string = POST_MESSAGES.clientNotFound,
): Promise<ClientRow> {
  const [client] = await db
    .select()
    .from(clients)
    .where(and(eq(clients.id, id), isNull(clients.deletedAt)))
    .limit(1);
  if (client === undefined) {
    throw new NotFoundError(missingMessage);
  }
  return client;
}

/**
 * Conta ou campanha escolhida por ULID: precisa existir, não estar excluída
 * e ser do cliente do post (no Laravel não havia essa checagem, POSTS-247).
 * Referência de fora vira erro no campo, sem dizer de quem é.
 */
async function resolveAccount(
  db: DbOrTx,
  clientId: number,
  ulid: string | null,
  field: string,
  message: string,
): Promise<number | null> {
  if (ulid === null) {
    return null;
  }
  if (!isUlid(ulid)) {
    throw ValidationError.field(field, message);
  }
  const [account] = await db
    .select({ id: socialAccounts.id })
    .from(socialAccounts)
    .where(
      and(
        eq(socialAccounts.ulid, ulid),
        eq(socialAccounts.clientId, clientId),
        isNull(socialAccounts.deletedAt),
      ),
    )
    .limit(1);
  if (account === undefined) {
    throw ValidationError.field(field, message);
  }
  return account.id;
}

async function resolveCampaign(
  db: DbOrTx,
  clientId: number,
  ulid: string | null,
): Promise<number | null> {
  if (ulid === null) {
    return null;
  }
  const [campaign] = isUlid(ulid)
    ? await db
        .select({ id: campaigns.id })
        .from(campaigns)
        .where(
          and(
            eq(campaigns.ulid, ulid),
            eq(campaigns.clientId, clientId),
            isNull(campaigns.deletedAt),
          ),
        )
        .limit(1)
    : [];
  if (campaign === undefined) {
    throw ValidationError.field('campaign', POST_MESSAGES.campaignNotFound);
  }
  return campaign.id;
}

/**
 * ULIDs das mídias → ids, na ordem. Carrega sem escopo e com as excluídas:
 * a conferência de cliente, de exclusão e de repetição é de
 * `assertMediaForPost`, com as mensagens do Laravel. ULID que não existe →
 * erro no campo (no Laravel, erro de banco, POSTS-325).
 */
async function resolveMedia(db: DbOrTx, ulids: readonly string[]): Promise<number[]> {
  if (ulids.length === 0) {
    return [];
  }
  if (ulids.some((ulid) => !isUlid(ulid))) {
    throw ValidationError.field('media', POST_MESSAGES.mediaNotFound);
  }
  const rows = await db
    .select({ id: mediaAssets.id, ulid: mediaAssets.ulid })
    .from(mediaAssets)
    .where(inArray(mediaAssets.ulid, [...new Set(ulids)]));
  const byUlid = new Map(rows.map((row) => [row.ulid, row.id]));
  return ulids.map((ulid) => {
    const id = byUlid.get(ulid);
    if (id === undefined) {
      throw ValidationError.field('media', POST_MESSAGES.mediaNotFound);
    }
    return id;
  });
}

/**
 * Edição simultânea (POSTS-331, B-06 a B-08): o post mudou desde que o composer abriu? O
 * token é o `lock_version`, que o trigger do banco soma em **todo** UPDATE do post: a troca
 * só de campanha (que não cria versão, POSTS-217), o envio para aprovação, a aprovação que
 * agenda (preenche `scheduled_at`), o reagendamento pelo calendário e as transições do motor.
 * Conferir só `current_version` deixava esses casos passarem: a tela antiga devolvia a
 * campanha anterior, apagava a data gravada pela aprovação ou criava a versão 2 e matava os
 * links que acabavam de sair. `expectedVersion` fica como reserva para quem não manda o
 * token (pedido montado à mão); com os dois, o token já cobre a versão. Diferente → 409
 * com a frase do conflito (o salvamento automático para).
 */
function assertUnchangedSinceScreen(existing: PostRow, data: PostComposerData): void {
  const changed =
    data.expectedLockVersion !== null
      ? existing.lockVersion !== data.expectedLockVersion
      : data.expectedVersion !== null && existing.currentVersion !== data.expectedVersion;
  if (changed) {
    throw new DomainError(POST_MESSAGES.versionConflict(existing), {
      code: 'post_version_conflict',
      status: 409,
    });
  }
}

/**
 * Salvar pelo composer (`PostComposer::persist`, POSTS-071, POSTS-072):
 * "Salvar rascunho" (`mode: 'save'`) e o salvamento automático
 * (`'autosave'`). Post novo: `view` no cliente e `create` (posts.create);
 * post existente: `update` (posts.update no cliente e status editável) e o
 * post sem nenhuma gravação desde que a tela abriu (`expectedLockVersion`,
 * `assertUnchangedSinceScreen`) — senão a gravação é recusada com a
 * explicação, em vez de sobrescrever o que outra janela, o envio ou a
 * decisão gravaram (no Laravel vencia o último salvamento, POSTS-331). O
 * resultado traz o `lock_version` lido no fim da transação: a resposta leva
 * à tela o token do que ficou gravado.
 *
 * Diferenças do Laravel (ARQUITETURA, seção 18):
 * - pôr ou mudar a data exige `posts.schedule` no cliente, a mesma
 *   permissão do arrastar no calendário (POSTS-226): o criador vê o campo
 *   só para leitura;
 * - conta, campanha e contas extras precisam ser do cliente (POSTS-247);
 * - os posts irmãos ("Publicar também em", POSTS-078) nascem no "Salvar
 *   rascunho" do post novo, com o conteúdo daquele momento e na mesma
 *   transação do principal (no Laravel, no primeiro salvamento automático,
 *   com o que estivesse preenchido, cada um na sua transação, POSTS-248,
 *   POSTS-341); só um rascunho que ainda não tem irmãos os ganha.
 */
export async function savePostDraft(
  ctx: RequestContext,
  input: unknown,
  options: { mode: SaveMode },
): Promise<SavePostResult> {
  const data = parseInput(postComposerSchema, input);
  return withTransaction((tx) => savePostDraftInTransaction(tx, ctx, data, options));
}

/**
 * O salvamento dentro de uma transação aberta por quem chama: o envio para
 * aprovação pelo composer (`saveAndSubmitForApproval`, módulo approvals)
 * salva e envia na mesma transação — se o envio for recusado (bloqueios,
 * permissão), nada do que estava no composer é gravado, como no Laravel,
 * que conferia os bloqueios antes de salvar (APROVACAO-048).
 */
export async function savePostDraftInTransaction(
  tx: Transaction,
  ctx: RequestContext,
  data: PostComposerData,
  options: { mode: SaveMode },
): Promise<SavePostResult> {
  let existing: PostRow | null = null;
  let client: ClientRow;
  if (data.postUlid !== null) {
    existing = await findPostByUlid(data.postUlid, tx, { forUpdate: true });
    assertCanEditPost(ctx, existing);
    assertUnchangedSinceScreen(existing, data);
    // Post de cliente arquivado: a mensagem não manda escolher outro cliente
    // (o composer de um post existente não tem seletor de cliente).
    client = await clientById(tx, existing.clientId, POST_MESSAGES.clientArchivedEdit);
  } else {
    if (data.clientUlid === null) {
      throw new NotFoundError(POST_MESSAGES.clientNotFound);
    }
    client = await findClientByUlid(data.clientUlid, tx);
    assertCan(ctx, clientPolicy, 'view', client);
    assertCan(ctx, postPolicy, 'create');
  }

  const timeZone = displayTimezone(client.timezone);
  let scheduledAt: Date | null = null;
  if (data.scheduledAt !== null) {
    // O mesmo texto que o composer mostrou para a data gravada mantém a data
    // (inclusive na 2ª ocorrência de um horário repetido do horário de verão).
    scheduledAt = resolveLocalInput(data.scheduledAt, timeZone, existing?.scheduledAt ?? null);
    if (scheduledAt === null) {
      throw ValidationError.field('scheduledAt', POST_FORM_MESSAGES.scheduledAt);
    }
  }
  const dateChanged =
    existing === null ? scheduledAt !== null : !sameMinute(existing.scheduledAt, scheduledAt);
  if (dateChanged && !allows(ctx, Permission.PostsSchedule, client.id)) {
    throw ValidationError.field('scheduledAt', POST_MESSAGES.scheduleNotAllowed);
  }

  const socialAccountId = await resolveAccount(
    tx,
    client.id,
    data.socialAccount,
    'socialAccount',
    POST_MESSAGES.accountNotFound,
  );
  const campaignId = await resolveCampaign(tx, client.id, data.campaign);
  const mediaIds = await resolveMedia(tx, data.media);
  const postInput: PostInput = {
    clientId: client.id,
    type: data.type,
    caption: data.caption,
    firstComment: data.firstComment,
    socialAccountId,
    campaignId,
    scheduledAt,
    media: mediaIds.map((mediaAssetId) => ({ mediaAssetId })),
    createdBy: ctx.user?.id ?? null,
  };

  let post: PostRow;
  let versionCreated = true;
  let returnedToClient = false;
  if (existing === null) {
    post = await createPostRecord(tx, ctx, postInput);
  } else {
    const result = await updatePostRecord(tx, ctx, existing, postInput);
    post = result.post;
    versionCreated = result.versionCreated;
    returnedToClient = result.returnedToClient;
  }

  const siblings: PostRow[] = [];
  if (options.mode === 'save' && data.extraAccounts.length > 0) {
    const extraIds: number[] = [];
    for (const ulid of new Set(data.extraAccounts)) {
      const id = await resolveAccount(
        tx,
        client.id,
        ulid,
        'extraAccounts',
        POST_MESSAGES.extraAccountNotFound,
      );
      if (id !== null && id !== post.socialAccountId) {
        extraIds.push(id);
      }
    }
    if (extraIds.length > 0) {
      if (post.status !== PostStatus.Draft || post.siblingGroupId !== null) {
        throw ValidationError.field('extraAccounts', POST_MESSAGES.siblingsOnlyForDraft);
      }
      if ((await countSiblings(post.id, tx)) > 0) {
        throw ValidationError.field('extraAccounts', POST_MESSAGES.siblingsAlreadyCreated);
      }
      for (const accountId of extraIds) {
        siblings.push(
          await createPostRecord(
            tx,
            ctx,
            { ...postInput, socialAccountId: accountId },
            { siblingGroupId: post.id },
          ),
        );
      }
    }
  }

  // O token que a tela recebe é o do fim da transação: um mesmo salvamento pode fazer
  // mais de um UPDATE no post (e o envio pelo composer faz outros depois deste).
  post = await lockPostById(post.id, tx);

  return {
    post,
    client: { id: client.id, ulid: client.ulid, name: client.name, timezone: client.timezone },
    created: existing === null,
    versionCreated,
    returnedToClient,
    siblings,
  };
}
