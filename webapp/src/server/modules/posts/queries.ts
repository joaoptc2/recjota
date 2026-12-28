import 'server-only';
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { Permission } from '@/server/authz/permissions';
import {
  clientPolicy,
  commentPolicy,
  postPolicy,
  socialAccountPolicy,
} from '@/server/authz/policies';
import { allows, assertCan, can, isClient } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  campaigns,
  clients,
  comments,
  hashtagSets,
  MorphType,
  mediaAssets,
  metricsPost,
  postMedia,
  posts,
  postVersions,
  socialAccounts,
  users,
} from '@/server/db/schema';
import { formatInTimeZone } from '@/server/lib/dates';
import { NotFoundError } from '@/server/lib/errors';
import { instagramEnabled } from '@/server/lib/features';
import { memoizePerRequest, memoizePerRequestByQuery } from '@/server/lib/request-memo';
import {
  commentMedia,
  reviewCommentColumns,
  reviewCommentFields,
  reviewDeliveriesView,
} from '@/server/modules/approvals/comments-view';
import { mediaOfDeliveries, revisionStateOfPost } from '@/server/modules/approvals/rounds';
import {
  byName,
  type ClientOption,
  type ClientRow,
  displayTimezone,
  findClientByUlid,
  resolveClientSelection,
} from '@/server/modules/clients/queries';
import { getLibraryCloudPicker } from '@/server/modules/cloud/queries';
import { canUploadToClient } from '@/server/modules/media/access';
import { type MediaAssetRow, toMediaAssetView } from '@/server/modules/media/queries';
import type { ReviewCommentFields, ReviewDelivery } from '@/shared/approvals-view';
import {
  AppModule,
  ApprovalStatus,
  ConnectionStatus,
  PostStatus,
  PostType,
  UserType,
} from '@/shared/enums';
import { MEDIA_ROUTES } from '@/shared/media-routes';
import type {
  ComposerAccount,
  ComposerBestHours,
  ComposerData,
  ComposerMedia,
  ComposerPostState,
  PostMarkPublishedView,
  PostPublicationView,
} from '@/shared/posts-view';
import {
  bestHoursSentence,
  bestHoursUnavailableSentence,
  bestPostingHours,
  type MeasuredPost,
} from '@/shared/rules/best-hours';
import {
  formatDateTimeIn,
  formatLocalWithUtcIn,
  timezoneLabel,
  toLocalInputIn,
} from '@/shared/rules/datetime';
import {
  accountHandle,
  accountOptionLabel,
  captionCounters,
  VERSIONS_PER_POST,
} from '@/shared/rules/posts';
import {
  attemptsLabel,
  publishOutcomeUnknown,
  retryWouldDuplicate,
  safePermalink,
} from '@/shared/rules/publishing';
import { limitText } from '@/shared/rules/text';
import { CURRENT_UNSENT_OPTION_LABEL, versionSentAsLabel } from '@/shared/rules/video-review';
import { findPostByUlid, type PostRow } from './records';
import { POST_MESSAGES } from './rules';

/**
 * Leituras do módulo de posts para as telas. Post por ULID carregado sem
 * escopo (a policy responde 403 para cliente alheio, 404 para inexistente
 * ou excluído); listas do cliente pelo escopo de tenant **e** pelo cliente.
 */

/** Mídia do composer (sem id inteiro nem caminho; miniatura pela rota autenticada). */
export function toComposerMedia(asset: MediaAssetRow): ComposerMedia {
  const view = toMediaAssetView(asset);
  return {
    ulid: asset.ulid,
    filename: asset.filename,
    mimeType: asset.mimeType,
    sizeBytes: asset.sizeBytes,
    width: asset.width,
    height: asset.height,
    durationMs: asset.durationMs,
    isVideo: view.isVideo,
    thumbUrl: view.thumbUrl,
    processingStatus: asset.processingStatus,
    dimensionsLabel: view.dimensionsLabel,
    durationLabel: view.durationLabel,
  };
}

/** Situação do post para o composer e a página do post. */
export function toPostState(post: PostRow): ComposerPostState {
  return {
    ulid: post.ulid,
    status: post.status,
    statusLabel: PostStatus.label(post.status),
    statusClasses: PostStatus.badgeClasses(post.status),
    approvalStatus: post.approvalStatus,
    approvalLabel: ApprovalStatus.label(post.approvalStatus),
    approvalClasses: ApprovalStatus.badgeClasses(post.approvalStatus),
    version: post.currentVersion,
    lockVersion: post.lockVersion,
    scheduledAtIso: post.scheduledAt === null ? null : post.scheduledAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Listas do composer (POSTS-061)

export type AccountRow = Pick<
  typeof socialAccounts.$inferSelect,
  'id' | 'ulid' | 'username' | 'displayName' | 'accountType' | 'connectionStatus'
>;

/**
 * Contas do cliente (conectadas ou não), por usuário sem diferenciar
 * maiúsculas nem acentos, as sem usuário por último e o id como desempate
 * (POSTS-348: a ordem do MySQL dependia da collation e dos nulos).
 */
export async function clientAccounts(
  ctx: RequestContext,
  clientId: number,
  db: DbOrTx,
): Promise<AccountRow[]> {
  return db
    .select({
      id: socialAccounts.id,
      ulid: socialAccounts.ulid,
      username: socialAccounts.username,
      displayName: socialAccounts.displayName,
      accountType: socialAccounts.accountType,
      connectionStatus: socialAccounts.connectionStatus,
    })
    .from(socialAccounts)
    .where(
      and(
        tenantScope(ctx, socialAccounts.clientId),
        eq(socialAccounts.clientId, clientId),
        isNull(socialAccounts.deletedAt),
      ),
    )
    .orderBy(sql`${byName(socialAccounts.username)} asc nulls last`, asc(socialAccounts.id));
}

function toComposerAccount(account: AccountRow): ComposerAccount {
  return {
    ulid: account.ulid,
    label: accountOptionLabel(account),
    handle: accountHandle(account),
    username: account.username,
    displayName: account.displayName,
    accountType: account.accountType,
    connectionStatus: account.connectionStatus,
  };
}

/** Campanhas do cliente por início decrescente, as sem data por último (como no MySQL), id como desempate. */
export async function clientCampaigns(ctx: RequestContext, clientId: number, db: DbOrTx) {
  return db
    .select({ id: campaigns.id, ulid: campaigns.ulid, name: campaigns.name })
    .from(campaigns)
    .where(
      and(
        tenantScope(ctx, campaigns.clientId),
        eq(campaigns.clientId, clientId),
        isNull(campaigns.deletedAt),
      ),
    )
    .orderBy(sql`${campaigns.startsAt} desc nulls last`, desc(campaigns.id));
}

/** Conjuntos de hashtags do cliente por nome. */
async function clientHashtagSets(ctx: RequestContext, clientId: number, db: DbOrTx) {
  return db
    .select({ ulid: hashtagSets.ulid, name: hashtagSets.name, hashtags: hashtagSets.hashtags })
    .from(hashtagSets)
    .where(and(tenantScope(ctx, hashtagSets.clientId), eq(hashtagSets.clientId, clientId)))
    .orderBy(byName(hashtagSets.name), asc(hashtagSets.id));
}

// ---------------------------------------------------------------------------
// Melhores horários (POSTS-081 a POSTS-083)

/**
 * Posts publicados e medidos de cada conta: a métrica mais recente de cada
 * post (`latestMetric`) com `engagement_rate` não nulo. Consulta sem escopo
 * de tenant, como no Laravel: as contas já são do cliente aberto.
 */
export async function measuredPostsByAccount(
  accountIds: readonly number[],
  db: DbOrTx = getDb(),
): Promise<Map<number, MeasuredPost[]>> {
  const byAccount = new Map<number, MeasuredPost[]>();
  if (accountIds.length === 0) {
    return byAccount;
  }
  const rows = await db
    .selectDistinctOn([metricsPost.postId], {
      accountId: posts.socialAccountId,
      publishedAt: posts.publishedAt,
      engagementRate: metricsPost.engagementRate,
    })
    .from(metricsPost)
    .innerJoin(posts, eq(posts.id, metricsPost.postId))
    .where(
      and(
        inArray(posts.socialAccountId, [...accountIds]),
        eq(posts.status, PostStatus.Published),
        isNotNull(posts.publishedAt),
        isNull(posts.deletedAt),
      ),
    )
    .orderBy(metricsPost.postId, desc(metricsPost.collectedAt), desc(metricsPost.id));
  for (const row of rows) {
    if (row.accountId === null || row.publishedAt === null || row.engagementRate === null) {
      continue;
    }
    const list = byAccount.get(row.accountId) ?? [];
    list.push({ publishedAt: row.publishedAt, engagementRate: row.engagementRate });
    byAccount.set(row.accountId, list);
  }
  return byAccount;
}

async function bestHoursFor(
  accounts: readonly AccountRow[],
  timeZone: string,
  db: DbOrTx,
): Promise<Record<string, ComposerBestHours>> {
  const measured = await measuredPostsByAccount(
    accounts.map((account) => account.id),
    db,
  );
  const result: Record<string, ComposerBestHours> = {};
  for (const account of accounts) {
    const list = measured.get(account.id) ?? [];
    result[account.ulid] = {
      sentence: bestHoursSentence(bestPostingHours(list, timeZone)),
      unavailable: bestHoursUnavailableSentence(list.length),
    };
  }
  return result;
}

// ---------------------------------------------------------------------------
// Composer (POSTS-057 a POSTS-062, POSTS-167, POSTS-168)

async function composerDataFor(
  ctx: RequestContext,
  client: ClientRow,
  post: PostRow | null,
  db: DbOrTx,
): Promise<ComposerData> {
  const timeZone = displayTimezone(client.timezone);
  const accounts = await clientAccounts(ctx, client.id, db);
  const campaignRows = await clientCampaigns(ctx, client.id, db);
  const sets = await clientHashtagSets(ctx, client.id, db);

  let media: ComposerMedia[] = [];
  let removedMediaCount = 0;
  if (post !== null) {
    const rows = await db
      .select({ asset: mediaAssets })
      .from(postMedia)
      .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
      .where(eq(postMedia.postId, post.id))
      .orderBy(asc(postMedia.position), asc(postMedia.id));
    media = rows
      .filter((row) => row.asset.deletedAt === null)
      .map((row) => toComposerMedia(row.asset));
    removedMediaCount = rows.length - media.length;
  }

  const ulidOfAccount = (id: number | null) =>
    accounts.find((account) => account.id === id)?.ulid ?? '';
  const ulidOfCampaign = (id: number | null) =>
    campaignRows.find((campaign) => campaign.id === id)?.ulid ?? '';
  // Post novo: a primeira conta conectada (POSTS-059), na ordem da lista.
  const defaultAccount =
    accounts.find((account) => account.connectionStatus === ConnectionStatus.Connected)?.ulid ?? '';

  return {
    client: { ulid: client.ulid, name: client.name, timeZone },
    post: post === null ? null : toPostState(post),
    initial:
      post === null
        ? {
            type: PostType.FeedImage,
            caption: '',
            firstComment: '',
            socialAccount: defaultAccount,
            campaign: '',
            scheduledAt: '',
            media: [],
          }
        : {
            type: post.type,
            caption: post.caption ?? '',
            firstComment: post.firstComment ?? '',
            socialAccount: ulidOfAccount(post.socialAccountId),
            campaign: ulidOfCampaign(post.campaignId),
            scheduledAt: toLocalInputIn(post.scheduledAt, timeZone),
            media,
          },
    accounts: accounts.map(toComposerAccount),
    campaigns: campaignRows.map(({ ulid, name }) => ({ ulid, name })),
    hashtagSets: sets.map((set) => ({
      ulid: set.ulid,
      name: set.name,
      hashtags: Array.isArray(set.hashtags) ? set.hashtags.map(String) : [],
    })),
    bestHours: await bestHoursFor(accounts, timeZone, db),
    permissions: {
      canSchedule: allows(ctx, Permission.PostsSchedule, client.id),
      canRequestApproval: allows(ctx, Permission.ApprovalsRequest, client.id),
      // Envio pelo composer: `media.upload` na área Calendário e posts (ESPEC-FASE-5, P-D6).
      canUploadMedia: canUploadToClient(ctx, client.id, AppModule.Conteudo),
      canConnectInstagram: can(ctx, socialAccountPolicy, 'create'),
    },
    removedMediaCount,
    instagramEnabled: instagramEnabled(),
    cloud: await getLibraryCloudPicker(ctx, client.ulid, null),
  };
}

export type NewPostPage =
  | { kind: 'no-client' }
  | { kind: 'composer'; clientOptions: ClientOption[]; data: ComposerData };

/**
 * `/painel/posts/novo` (POSTS-142, POSTS-164, POSTS-167): `create` de Post
 * (posts.create); o cliente pelo `?cliente=` (sem ele, o primeiro por nome,
 * de qualquer situação, POSTS-322; ULID de cliente que o usuário não alcança
 * → 403; inexistente → 404; nenhum cliente → `no-client`).
 */
export async function getNewPostPage(
  ctx: RequestContext,
  params: Record<string, string | string[] | undefined>,
): Promise<NewPostPage> {
  assertCan(ctx, postPolicy, 'create');
  const requested = Array.isArray(params.cliente) ? params.cliente[0] : params.cliente;
  const selection = await resolveClientSelection(ctx, requested, 'required');
  if (selection.selected === null) {
    return { kind: 'no-client' };
  }
  const db = getDb();
  const client = await findClientByUlid(selection.selected.ulid, db);
  return {
    kind: 'composer',
    clientOptions: selection.options,
    data: await composerDataFor(ctx, client, null, db),
  };
}

/**
 * `/painel/posts/<ulid>/editar` (POSTS-149, POSTS-168): `update` no post
 * (posts.update no cliente **e** status editável; post de outro cliente ou
 * não editável → 403, como no Laravel). Post de cliente arquivado → 404
 * (`clientArchivedEdit`), como evento, tarefa, campanha e briefing (seção 19):
 * o composer abriria e todo salvamento seria recusado.
 */
export async function getEditPostPage(ctx: RequestContext, ulid: string): Promise<ComposerData> {
  const db = getDb();
  const post = await findPostByUlid(ulid, db);
  assertCan(ctx, postPolicy, 'update', post);
  const client = await clientOf(post, db);
  if (client.deletedAt !== null) {
    throw new NotFoundError(POST_MESSAGES.clientArchivedEdit);
  }
  return composerDataFor(ctx, client, post, db);
}

async function clientOf(post: PostRow, db: DbOrTx): Promise<ClientRow> {
  const [client] = await db.select().from(clients).where(eq(clients.id, post.clientId)).limit(1);
  if (client === undefined) {
    throw new Error(`Post ${post.id} sem cliente`);
  }
  return client;
}

// ---------------------------------------------------------------------------
// Página do post (POSTS-184 a POSTS-186)

export interface PostDetail {
  ulid: string;
  client: { ulid: string; name: string };
  state: ComposerPostState;
  caption: string | null;
  firstComment: string | null;
  typeLabel: string;
  accountLabel: string;
  campaignName: string | null;
  authorName: string | null;
  /** "15/03/2026 18:00 (horário de Brasília) — 15/03/2026 21:00 UTC" ou "—". */
  scheduleLabel: string;
  counters: ReturnType<typeof captionCounters>;
  media: ComposerMedia[];
  /** As `VERSIONS_PER_POST` versões mais recentes (da maior para a menor). */
  versions: Array<{
    version: number;
    summary: string | null;
    authorName: string | null;
    createdAtLabel: string;
    /** "enviada como V2" (trilha V, V-D4), ou `null` na versão que não foi ao cliente. */
    sentAs: string | null;
  }>;
  /** Quantas versões o post tem ao todo (para "Mostrando as 20 … de N"). */
  versionsTotal: number;
  comments: Array<
    ReviewCommentFields & {
      id: string;
      authorName: string;
      isInternal: boolean;
      body: string;
      version: number | null;
      createdAtLabel: string;
      /** "Marcar como feito" (V-D14): pedido do cliente com ULID, para a agência. */
      canMarkDone: boolean;
    }
  >;
  /** Revisão de vídeo (trilha V): o player com o seletor de entregas. */
  review: { deliveries: ReviewDelivery[] };
  /** Resultado do motor de publicação (ARQUITETURA, seção 25), ou `null` antes de publicar. */
  publication: PostPublicationView | null;
  /** "Marcar como publicado" (post aprovado ou agendado de cliente ativo; ARQUITETURA §34). */
  markPublished: PostMarkPublishedView | null;
  permissions: {
    canEdit: boolean;
    /** `comments.create` (todos os papéis). */
    canComment: boolean;
    /** `comments.internal`: a caixa "Interno — o cliente não vê". */
    canCommentInternally: boolean;
  };
}

/**
 * `/painel/posts/<ulid>` (POSTS-184): `view` no post. Comentários pelo
 * `visibleTo`: usuário do cliente não vê os internos (POSTS-165); mais
 * recentes primeiro (POSTS-321). Post de cliente arquivado (só owner/admin
 * o alcançam) abre para leitura: sem "Editar post" e sem o formulário de
 * comentário, que o servidor recusaria (404).
 */
export async function getPostDetail(ctx: RequestContext, ulid: string): Promise<PostDetail> {
  const db = getDb();
  const post = await findPostByUlid(ulid, db);
  assertCan(ctx, postPolicy, 'view', post);
  const client = await clientOf(post, db);
  const active = client.deletedAt === null;
  const timeZone = displayTimezone(client.timezone);

  const [account] =
    post.socialAccountId === null
      ? []
      : await db
          .select({ username: socialAccounts.username, displayName: socialAccounts.displayName })
          .from(socialAccounts)
          .where(eq(socialAccounts.id, post.socialAccountId))
          .limit(1);
  const [campaign] =
    post.campaignId === null
      ? []
      : await db
          .select({ name: campaigns.name })
          .from(campaigns)
          .where(and(eq(campaigns.id, post.campaignId), isNull(campaigns.deletedAt)))
          .limit(1);
  const [author] =
    post.createdBy === null
      ? []
      : await db
          .select({ name: users.name })
          .from(users)
          .where(eq(users.id, post.createdBy))
          .limit(1);

  const mediaRows = await db
    .select({ asset: mediaAssets })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(and(eq(postMedia.postId, post.id), isNull(mediaAssets.deletedAt)))
    .orderBy(asc(postMedia.position), asc(postMedia.id));

  const versionRows = await db
    .select({
      version: postVersions.version,
      summary: postVersions.changeSummary,
      authorName: users.name,
      createdAt: postVersions.createdAt,
    })
    .from(postVersions)
    .leftJoin(users, eq(users.id, postVersions.createdBy))
    .where(eq(postVersions.postId, post.id))
    .orderBy(desc(postVersions.version))
    .limit(VERSIONS_PER_POST);
  const [{ versionsTotal } = { versionsTotal: 0 }] =
    versionRows.length < VERSIONS_PER_POST
      ? [{ versionsTotal: versionRows.length }]
      : await db
          .select({ versionsTotal: sql<number>`count(*)::int` })
          .from(postVersions)
          .where(eq(postVersions.postId, post.id));

  const commentConditions = [
    eq(comments.commentableType, MorphType.Post),
    eq(comments.commentableId, post.id),
    isNull(comments.deletedAt),
  ];
  if (ctx.user === null || isClient(ctx)) {
    commentConditions.push(eq(comments.isInternal, false));
  }
  const commentRows = await db
    .select({
      id: comments.id,
      body: comments.body,
      isInternal: comments.isInternal,
      guestName: comments.guestName,
      userId: comments.userId,
      userName: users.name,
      userType: users.type,
      version: comments.postVersion,
      createdAt: comments.createdAt,
      ...reviewCommentColumns,
    })
    .from(comments)
    .leftJoin(users, eq(users.id, comments.userId))
    .leftJoin(commentMedia, eq(commentMedia.id, comments.mediaAssetId))
    .where(and(...commentConditions))
    .orderBy(desc(comments.createdAt), desc(comments.id));

  // Revisão de vídeo (trilha V): entregas V1/V2, mídias de cada uma e "Marcar como feito".
  const revision = await revisionStateOfPost(db, post);
  const deliveryMedia = await mediaOfDeliveries(db, post, revision.deliveries);
  const reviewContext = {
    deliveries: revision.deliveries,
    mediaByVersion: deliveryMedia.byVersion,
    currentVersion: post.currentVersion,
  };
  // Só o pedido do cliente (não interno) ganha "Marcar como feito"; a policy decide quem marca.
  const canResolve =
    active &&
    can(ctx, commentPolicy, 'resolve', {
      clientId: post.clientId,
      isInternal: false,
      userId: null,
    });

  return {
    ulid: post.ulid,
    client: { ulid: client.ulid, name: client.name },
    state: toPostState(post),
    caption: post.caption,
    firstComment: post.firstComment,
    typeLabel: PostType.label(post.type),
    accountLabel: account === undefined ? '—' : accountHandle(account),
    campaignName: campaign?.name ?? null,
    authorName: author?.name ?? null,
    scheduleLabel: formatLocalWithUtcIn(post.scheduledAt, timeZone),
    counters: captionCounters(post.caption ?? ''),
    media: mediaRows.map((row) => toComposerMedia(row.asset)),
    versions: versionRows.map((row) => ({
      version: row.version,
      summary: row.summary,
      authorName: row.authorName,
      createdAtLabel: formatDateTimeIn(row.createdAt, timeZone),
      sentAs: versionSentAsLabel(revision.deliveries, row.version),
    })),
    versionsTotal,
    comments: commentRows.map((row, index) => ({
      // Chave da lista: posição (o id inteiro não sai do servidor).
      id: `c${index}`,
      authorName: row.userName ?? row.guestName ?? 'Convidado',
      isInternal: row.isInternal,
      body: row.body,
      version: row.version,
      createdAtLabel: formatDateTimeIn(row.createdAt, timeZone),
      ...reviewCommentFields(row, reviewContext),
      canMarkDone:
        canResolve &&
        row.ulid !== null &&
        !row.isInternal &&
        (row.userId === null || row.userType === UserType.Client),
    })),
    review: {
      deliveries: reviewDeliveriesView(
        post,
        revision.deliveries,
        deliveryMedia,
        {
          video: (assetUlid) => MEDIA_ROUTES.file(assetUlid, 'original'),
          preview: (assetUlid) => MEDIA_ROUTES.file(assetUlid, 'preview'),
        },
        CURRENT_UNSENT_OPTION_LABEL,
      ),
    },
    publication: publicationView(
      post,
      timeZone,
      active && can(ctx, postPolicy, 'reschedule', post),
      instagramEnabled(),
    ),
    markPublished: markPublishedView(post, timeZone, active, can(ctx, postPolicy, 'publish', post)),
    permissions: {
      canEdit: active && can(ctx, postPolicy, 'update', post),
      canComment: active && can(ctx, commentPolicy, 'create'),
      canCommentInternally: active && can(ctx, commentPolicy, 'createInternal'),
    },
  };
}

/**
 * O que a página do post mostra do motor: publicando, publicado (com o link), falhou (motivo,
 * tentativas, próxima tentativa e "Publicar de novo" com `reschedule`, salvo quando ele
 * duplicaria o post: já publicado, ou um `media_publish` ficou sem resposta e a falha foi
 * definitiva — 6ª tentativa, conta desconectada ou reconsulta que falhou de vez) ou reagendado
 * por cota (agendado com a mensagem do motor). Nos outros estados, nada.
 */
function publicationView(
  post: PostRow,
  timeZone: string,
  canReschedule: boolean,
  automatic: boolean,
): PostPublicationView | null {
  const base = {
    automatic,
    linkMissingNote: false,
    publishedAtLabel: null,
    permalink: null,
    lastError: post.lastError,
    lastErrorIsPermanent: post.lastErrorIsPermanent,
    attemptsLabel: post.publishAttempts > 0 ? attemptsLabel(post.publishAttempts) : null,
    nextAttemptLabel: null,
    canRetry: false,
    alreadyPublished: false,
    unconfirmedPublish: false,
    canReschedule,
  };
  switch (post.status) {
    case PostStatus.Publishing:
      return { ...base, kind: 'publishing', lastError: null };
    case PostStatus.Published:
      return {
        ...base,
        kind: 'published',
        lastError: null,
        attemptsLabel: null,
        publishedAtLabel:
          post.publishedAt === null ? null : formatDateTimeIn(post.publishedAt, timeZone),
        permalink: safePermalink(post.externalPermalink),
        // O motor publicou e o link não veio (ou veio fora do instagram.com): a seção explica.
        // Marcado à mão sem link (nem mídia do Instagram, nem link gravado): nada a explicar.
        linkMissingNote:
          safePermalink(post.externalPermalink) === null &&
          (post.externalPostId !== null || post.externalPermalink !== null),
      };
    case PostStatus.Failed:
      if (!automatic) {
        // Modo organizador: nada do motor (motivo do Instagram, tentativas, "Publicar de novo").
        return { ...base, kind: 'failed', lastError: null, attemptsLabel: null };
      }
      return {
        ...base,
        kind: 'failed',
        nextAttemptLabel:
          post.lastErrorIsPermanent || post.nextAttemptAt === null
            ? null
            : formatDateTimeIn(post.nextAttemptAt, timeZone),
        alreadyPublished: retryWouldDuplicate(post),
        unconfirmedPublish: publishOutcomeUnknown(post),
        canRetry: canReschedule && !retryWouldDuplicate(post) && !publishOutcomeUnknown(post),
      };
    case PostStatus.Scheduled:
      // O aviso do adiamento por cota é do motor: no modo organizador não aparece.
      return post.lastError === null || !automatic
        ? null
        : { ...base, kind: 'rescheduled', attemptsLabel: null };
    default:
      return null;
  }
}

/**
 * "Marcar como publicado" na página do post (Fase 1; ARQUITETURA §34): só para post aprovado ou
 * agendado de cliente ativo. Quem tem `publish` (posts.publish no cliente) vê o formulário com
 * "agora" no fuso do cliente; os outros (o criador), o que fazer.
 */
function markPublishedView(
  post: PostRow,
  timeZone: string,
  active: boolean,
  canPublish: boolean,
  now: Date = new Date(),
): PostMarkPublishedView | null {
  if (!active || !PostStatus.canBeMarkedPublished(post.status)) {
    return null;
  }
  if (!canPublish) {
    return { canMark: false, hint: MARK_PUBLISHED_HINT };
  }
  return {
    canMark: true,
    lockVersion: post.lockVersion,
    nowLocal: toLocalInputIn(now, timeZone),
    timeZoneLabel: timezoneLabel(timeZone),
  };
}

const MARK_PUBLISHED_HINT =
  'Quando o post for ao ar no Instagram, peça a quem pode publicar posts deste cliente para marcá-lo como publicado aqui.';

// ---------------------------------------------------------------------------
// "Últimos posts" da página do cliente (CLIENTES-022, CLIENTES-145)

export interface RecentPostItem {
  ulid: string;
  captionLabel: string;
  typeLabel: string;
  scheduledLabel: string;
  statusLabel: string;
  statusClasses: string;
}

/**
 * Os 10 últimos posts do cliente por `scheduled_at` decrescente, os sem
 * data por último (como no MySQL, CLIENTES-188) e o id como desempate;
 * legenda cortada em 70 (`Str::limit`) ou "Sem legenda".
 */
export async function listRecentClientPosts(
  ctx: RequestContext,
  clientId: number,
  limit = 10,
): Promise<RecentPostItem[]> {
  const db = getDb();
  const [client] = await db
    .select({ timezone: clients.timezone })
    .from(clients)
    .where(eq(clients.id, clientId))
    .limit(1);
  const timeZone = displayTimezone(client?.timezone);
  const rows = await db
    .select({
      ulid: posts.ulid,
      caption: posts.caption,
      type: posts.type,
      scheduledAt: posts.scheduledAt,
      status: posts.status,
    })
    .from(posts)
    .where(
      and(tenantScope(ctx, posts.clientId), eq(posts.clientId, clientId), isNull(posts.deletedAt)),
    )
    .orderBy(sql`${posts.scheduledAt} desc nulls last`, desc(posts.id))
    .limit(limit);
  return rows.map((row) => ({
    ulid: row.ulid,
    captionLabel:
      row.caption !== null && row.caption.trim() !== ''
        ? limitText(row.caption, 70)
        : 'Sem legenda',
    typeLabel: PostType.label(row.type),
    scheduledLabel: formatDateTimeIn(row.scheduledAt, timeZone),
    statusLabel: PostStatus.label(row.status),
    statusClasses: PostStatus.badgeClasses(row.status),
  }));
}

/**
 * Bloco "Últimos posts" da página do cliente: `view` no cliente (403 para
 * cliente alheio) e `posts.view`; com `create` de Post, o botão "Novo post"
 * leva ao composer já com o cliente.
 */
export async function getClientRecentPosts(
  ctx: RequestContext,
  clientUlid: string,
): Promise<{ items: RecentPostItem[]; canView: boolean; canCreate: boolean }> {
  const client = await findClientByUlid(clientUlid);
  assertCan(ctx, clientPolicy, 'view', client);
  const canView = can(ctx, postPolicy, 'viewAny');
  return {
    items: canView ? await listRecentClientPosts(ctx, client.id) : [],
    canView,
    canCreate: can(ctx, postPolicy, 'create'),
  };
}

/** "HH:mm:ss" agora, no fuso do cliente (indicador do salvamento automático, POSTS-136). */
export function savedAtLabel(timeZone: string | null, now: Date = new Date()): string {
  return formatInTimeZone(now, 'HH:mm:ss', displayTimezone(timeZone));
}

/**
 * Leituras das páginas de post uma vez por requisição: a página e o
 * `generateMetadata` dela usam a mesma (mesma autorização; o 403 vira o
 * título da página de acesso negado, B-26).
 */
export const loadPostDetailPage = memoizePerRequest(getPostDetail);
export const loadEditPostPage = memoizePerRequest(getEditPostPage);
export const loadNewPostPage = memoizePerRequestByQuery(getNewPostPage);
