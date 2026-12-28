import 'server-only';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { Permission } from '@/server/authz/permissions';
import {
  approvalLinkPolicy,
  approvalPolicy,
  commentPolicy,
  postPolicy,
} from '@/server/authz/policies';
import { allowsGlobally, assertCan, can, isClient } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  approvalLinks,
  approvals,
  clientSettings,
  clients,
  comments,
  MorphType,
  mediaAssets,
  postMedia,
  posts,
  users,
} from '@/server/db/schema';
import { memoizePerRequestByQuery } from '@/server/lib/request-memo';
import {
  type ClientOption,
  displayTimezone,
  listClientOptions,
  resolveClientSelection,
} from '@/server/modules/clients/queries';
import { toMediaAssetView } from '@/server/modules/media/queries';
import {
  type ApprovalQueuePage,
  type QueueCard,
  type QueueComment,
  type QueueMedia,
  queueHref,
} from '@/shared/approval-queue-view';
import {
  AppModule,
  ApprovalRole,
  ApprovalStatus,
  PostStatus,
  PostType,
  RoleName,
} from '@/shared/enums';
import { MediaProcessingStatus } from '@/shared/enums/media-processing-status';
import { POST_ROUTES } from '@/shared/posts-view';
import {
  approvalSendLabel,
  canSendFromQueue,
  DEFAULT_QUEUE_FILTER,
  parseQueueFilter,
  QUEUE_FILTER_LABELS,
  QUEUE_FILTER_PARAM,
  QUEUE_FILTERS,
  QUEUE_MESSAGES,
  type QueueArea,
  queueFilterStatuses,
  queueMetaLine,
} from '@/shared/rules/approval-queue';
import { APPROVAL_ROLE_MESSAGES } from '@/shared/rules/approval-roles';
import { captionExcerpt, isApprovalOverdue } from '@/shared/rules/approvals';
import { formatDateTimeIn } from '@/shared/rules/datetime';
import { type Delivery, deliveryOfVersion, queueRoundBadge } from '@/shared/rules/video-review';
import { APPROVE_ALL_MAX_ITEMS } from '@/shared/schemas/approvals';
import { commentMedia, reviewCommentColumns, reviewCommentFields } from './comments-view';
import {
  type ApprovalPerson,
  approvalPeopleByClient,
  deciderNames,
  emailRecipients,
  isEffectiveDecider,
  reviewerCommentCounts,
} from './people';
import { LINKS_PER_POST, toLinkRows } from './queries';
import { approvalEmailClientIds } from './records';
import { clientRounds, type DeliveryMediaItem, revisionStates } from './rounds';

/**
 * Fila de aprovação (`ApprovalQueue` do Laravel) nos dois lados:
 * `/painel/aprovacoes` (agência: o que está travado e com quem; enviar e
 * reenviar o link) e `/portal/aprovacoes` (cliente: decidir sem precisar do
 * e-mail). Regras (ARQUITETURA, seção 22):
 *
 * - `viewAny` de Post (`posts.view`) para abrir; toda consulta pelo
 *   `tenantScope`, sem posts excluídos nem de cliente arquivado;
 * - filtro na URL (`?filtro=`), valor desconhecido = "Pendentes" (no Laravel
 *   a lista saía sem filtro de status, APROVACAO-204); ordem `scheduled_at
 *   ASC NULLS LAST` e id (Adaptações, item 16);
 * - o portal não mostra rascunho nem revisão interna (APROVACAO-201);
 * - o "pedido pendente" de cada cartão é o da **versão atual**: prazo,
 *   "prazo vencido", "Reenviar link" e a faixa de atrasados não olham o
 *   pedido de uma versão que morreu (no Laravel olhavam, APROVACAO-284);
 * - decidir só aparece com pedido da versão atual (o post devolvido ao
 *   cliente sem pedido explica que falta reenviar, APROVACAO-285);
 * - conversa: a agência vê todos (com "interno" e a versão), o cliente só os
 *   não internos (APROVACAO-103).
 *
 * `now` entra de fora para os testes não dependerem do relógio.
 */

export type QueueParams = Readonly<Record<string, string | string[] | undefined>>;

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

const CARD_CAPTION_LIMIT = 160;

interface QueuePostRow {
  id: number;
  ulid: string;
  clientId: number;
  status: PostStatus;
  type: PostType;
  caption: string | null;
  scheduledAt: Date | null;
  currentVersion: number;
  clientName: string;
  clientTimezone: string | null;
}

/** Pedidos pendentes por post (só os da versão atual interessam; o mais recente vence). */
async function pendingByPost(db: DbOrTx, rows: readonly QueuePostRow[]) {
  const map = new Map<number, typeof approvals.$inferSelect>();
  if (rows.length === 0) {
    return map;
  }
  const versions = new Map(rows.map((row) => [row.id, row.currentVersion]));
  const pending = await db
    .select()
    .from(approvals)
    .where(
      and(
        inArray(
          approvals.postId,
          rows.map((row) => row.id),
        ),
        eq(approvals.status, ApprovalStatus.Pending),
      ),
    )
    .orderBy(desc(approvals.requestedAt), desc(approvals.id));
  for (const approval of pending) {
    if (versions.get(approval.postId) === approval.postVersion && !map.has(approval.postId)) {
      map.set(approval.postId, approval);
    }
  }
  return map;
}

/** Mídias dos posts, na ordem (só as não excluídas), pela rota autenticada da mídia. */
export async function mediaByPost(
  db: DbOrTx,
  postIds: readonly number[],
): Promise<Map<number, QueueMedia[]>> {
  const map = new Map<number, QueueMedia[]>();
  if (postIds.length === 0) {
    return map;
  }
  const rows = await db
    .select({ postId: postMedia.postId, altText: postMedia.altText, asset: mediaAssets })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(and(inArray(postMedia.postId, [...postIds]), isNull(mediaAssets.deletedAt)))
    .orderBy(asc(postMedia.postId), asc(postMedia.position), asc(postMedia.id));
  for (const row of rows) {
    const view = toMediaAssetView(row.asset);
    const list = map.get(row.postId) ?? [];
    list.push({
      key: view.ulid,
      ulid: view.ulid,
      // Revisão de vídeo (V-D11): o player toca o original pela rota autenticada (com `Range`).
      videoUrl: view.isVideo ? view.originalUrl : null,
      durationMs: view.isVideo ? row.asset.durationMs : null,
      thumbUrl: view.thumbUrl,
      previewUrl: view.previewUrl,
      isVideo: view.isVideo,
      alt: row.altText?.trim() || view.filename,
      placeholder:
        view.thumbUrl !== null
          ? null
          : view.processingStatus === MediaProcessingStatus.Pending
            ? 'Processando…'
            : 'Sem miniatura',
    });
    map.set(row.postId, list);
  }
  return map;
}

/** O que a conversa precisa para rotular as entregas e as mídias de cada post (trilha V). */
export interface CommentReviewContext {
  deliveries: readonly Delivery[];
  mediaByVersion: ReadonlyMap<number, readonly DeliveryMediaItem[]>;
  currentVersion: number;
}

const NO_REVIEW: CommentReviewContext = {
  deliveries: [],
  mediaByVersion: new Map(),
  currentVersion: 0,
};

/**
 * Conversa dos posts: a agência vê todos; o usuário do cliente, só os não
 * internos (o filtro é da consulta). Do mais novo para o mais antigo
 * (APROVACAO-060), com o autor ("Convidado" sem usuário nem nome) e a data
 * no fuso do cliente do post. Cada comentário leva a entrega, a mídia e o momento do vídeo
 * (trilha V), pelo contexto de cada post (`review`).
 */
export async function commentsByPost(
  db: DbOrTx,
  ctx: RequestContext,
  rows: ReadonlyArray<{ id: number; clientTimezone: string | null }>,
  review: ReadonlyMap<number, CommentReviewContext> = new Map(),
): Promise<Map<number, QueueComment[]>> {
  const map = new Map<number, QueueComment[]>();
  if (rows.length === 0) {
    return map;
  }
  const zones = new Map(rows.map((row) => [row.id, displayTimezone(row.clientTimezone)]));
  const conditions = [
    eq(comments.commentableType, MorphType.Post),
    inArray(
      comments.commentableId,
      rows.map((row) => row.id),
    ),
    isNull(comments.deletedAt),
  ];
  if (ctx.user === null || isClient(ctx)) {
    conditions.push(eq(comments.isInternal, false));
  }
  const commentRows = await db
    .select({
      postId: comments.commentableId,
      body: comments.body,
      isInternal: comments.isInternal,
      guestName: comments.guestName,
      userName: users.name,
      version: comments.postVersion,
      createdAt: comments.createdAt,
      ...reviewCommentColumns,
    })
    .from(comments)
    .leftJoin(users, eq(users.id, comments.userId))
    .leftJoin(commentMedia, eq(commentMedia.id, comments.mediaAssetId))
    .where(and(...conditions))
    .orderBy(desc(comments.createdAt), desc(comments.id));
  for (const row of commentRows) {
    const list = map.get(row.postId) ?? [];
    list.push({
      key: `c${list.length}`,
      authorName: row.userName ?? row.guestName ?? 'Convidado',
      body: row.body,
      isInternal: row.isInternal,
      version: row.version,
      createdAtLabel: formatDateTimeIn(row.createdAt, zones.get(row.postId) ?? 'UTC'),
      ...reviewCommentFields(row, review.get(row.postId) ?? NO_REVIEW),
    });
    map.set(row.postId, list);
  }
  return map;
}

/** Links emitidos por post (os mais recentes primeiro, até `LINKS_PER_POST` por post). */
async function linksByPost(db: DbOrTx, postIds: readonly number[]) {
  const map = new Map<number, Array<typeof approvalLinks.$inferSelect>>();
  if (postIds.length === 0) {
    return map;
  }
  const rows = await db
    .select()
    .from(approvalLinks)
    .where(inArray(approvalLinks.postId, [...postIds]))
    .orderBy(desc(approvalLinks.createdAt), desc(approvalLinks.id));
  for (const row of rows) {
    if (row.postId === null) {
      continue;
    }
    const list = map.get(row.postId) ?? [];
    if (list.length < LINKS_PER_POST) {
      list.push(row);
    }
    map.set(row.postId, list);
  }
  return map;
}

/**
 * Revisão interna e "tem decisor" por cliente (o texto do botão de envio da agência). "Tem decisor"
 * é o mesmo critério do envio (`submit.ts`): alguém que decide, com o módulo Aprovações e e-mail
 * (ESPEC-FASE-5, A.6); sem ele, o envio gera o link avulso ("Gerar link").
 */
async function sendContextByClient(
  db: DbOrTx,
  clientIds: readonly number[],
  peopleByClient: ReadonlyMap<number, readonly ApprovalPerson[]>,
) {
  const internal = new Set<number>();
  const withApprovers = new Set<number>();
  if (clientIds.length === 0) {
    return { internal, withApprovers };
  }
  const settings = await db
    .select({ clientId: clientSettings.clientId })
    .from(clientSettings)
    .where(
      and(
        inArray(clientSettings.clientId, [...clientIds]),
        eq(clientSettings.internalReviewRequired, true),
      ),
    );
  for (const row of settings) {
    internal.add(row.clientId);
  }
  for (const id of clientIds) {
    if (emailRecipients(peopleByClient.get(id) ?? []).some(isEffectiveDecider)) {
      withApprovers.add(id);
    }
  }
  return { internal, withApprovers };
}

/**
 * A fila de um dos lados. Agência: seletor de cliente com "Todos os
 * clientes" (alheio → 403, inexistente → 404, malformado → todos; com um
 * cliente só, abre nele, como o calendário e as tarefas). Portal: os
 * clientes do usuário (com mais de um, cada cartão diz de qual é).
 */
export async function getApprovalQueue(
  ctx: RequestContext,
  area: QueueArea,
  params: QueueParams,
  now: Date = new Date(),
): Promise<ApprovalQueuePage> {
  // A fila é uma lista de posts e exige o módulo Aprovações (ESPEC-FASE-5, P-D6).
  assertCan(ctx, approvalPolicy, 'viewQueue');
  const db = getDb();
  const filter = parseQueueFilter(params[QUEUE_FILTER_PARAM]);

  let options: ClientOption[];
  let explicit: ClientOption | null = null;
  let chosen: ClientOption | null = null;
  if (area === 'agency') {
    const selection = await resolveClientSelection(ctx, first(params.cliente), 'optional');
    options = selection.options;
    explicit = selection.selected;
    chosen = selection.selected ?? (options.length === 1 ? (options[0] ?? null) : null);
  } else {
    options = await listClientOptions(ctx);
  }
  const chosenId =
    chosen === null
      ? null
      : ((
          await db
            .select({ id: clients.id })
            .from(clients)
            .where(eq(clients.ulid, chosen.ulid))
            .limit(1)
        )[0]?.id ?? null);

  const statuses = queueFilterStatuses(filter, area);
  const rows: QueuePostRow[] =
    options.length === 0
      ? []
      : await db
          .select({
            id: posts.id,
            ulid: posts.ulid,
            clientId: posts.clientId,
            status: posts.status,
            type: posts.type,
            caption: posts.caption,
            scheduledAt: posts.scheduledAt,
            currentVersion: posts.currentVersion,
            clientName: clients.name,
            clientTimezone: clients.timezone,
          })
          .from(posts)
          .innerJoin(clients, eq(clients.id, posts.clientId))
          .where(
            and(
              tenantScope(ctx, posts.clientId),
              isNull(posts.deletedAt),
              isNull(clients.deletedAt),
              inArray(posts.status, statuses),
              chosenId === null ? undefined : eq(posts.clientId, chosenId),
            ),
          )
          .orderBy(sql`${posts.scheduledAt} asc nulls last`, asc(posts.id));

  const ids = rows.map((row) => row.id);
  // Links emitidos (Revogar/Reemitir) só na agência, para quem gere os links.
  const linkRows =
    area === 'agency'
      ? rows.filter((row) => can(ctx, approvalLinkPolicy, 'view', { clientId: row.clientId }))
      : [];
  const clientIds = [...new Set(rows.map((row) => row.clientId))];
  // As pessoas da aprovação de cada cliente (A1): o "tem decisor" do envio, a linha do link de
  // quem saiu (sem "Reemitir"), a faixa do revisor e os "Comentários de revisores (N)".
  const peopleByClient = new Map(
    [...(await approvalPeopleByClient(clientIds, db))].map(([id, list]) => [id, list.people]),
  );
  // Revisão de vídeo (trilha V): entregas e rodadas de todos os posts numa leva só.
  const revisions = await revisionStates(db, rows);
  const reviewByPost = new Map(
    rows.map((row) => [
      row.id,
      {
        deliveries: revisions.get(row.id)?.deliveries ?? [],
        mediaByVersion: new Map<number, DeliveryMediaItem[]>(),
        currentVersion: row.currentVersion,
      },
    ]),
  );
  const [pending, media, conversation, sendContext, issued] = await Promise.all([
    pendingByPost(db, rows),
    mediaByPost(db, ids),
    commentsByPost(db, ctx, rows, reviewByPost),
    area === 'agency' ? sendContextByClient(db, clientIds, peopleByClient) : Promise.resolve(null),
    linksByPost(
      db,
      linkRows.map((row) => row.id),
    ),
  ]);

  const viewerOnly =
    area === 'portal' && !allowsGlobally(ctx, Permission.ApprovalsDecide, AppModule.Aprovacoes);
  // "Você recebe um e-mail" só para quem recebe o pedido por e-mail (vínculo client_admin).
  const emailedClients =
    area === 'portal' && ctx.user !== null
      ? await approvalEmailClientIds(ctx.user.id, db)
      : new Set<number>();
  const multiClient = options.length > 1;
  const decidableRows = rows.filter(
    (row) =>
      row.status === PostStatus.AwaitingClient &&
      pending.get(row.id) != null &&
      can(ctx, postPolicy, 'decide', row),
  );
  const reviewerComments = await reviewerCommentCounts(db, decidableRows, peopleByClient);
  const cards = rows.map((row): QueueCard => {
    const timeZone = displayTimezone(row.clientTimezone);
    const request = pending.get(row.id) ?? null;
    const awaiting = row.status === PostStatus.AwaitingClient;
    const canDecide = awaiting && request !== null && can(ctx, postPolicy, 'decide', row);
    // Faixa do papel no portal (A.6): quem revisa vê quem decide; quem acompanha, que não precisa
    // fazer nada.
    const approvalRole = isClient(ctx) ? (ctx.approvalRoles.get(row.clientId) ?? null) : null;
    const roleNote =
      area !== 'portal' || !awaiting || request === null || canDecide
        ? null
        : approvalRole === ApprovalRole.Reviewer
          ? APPROVAL_ROLE_MESSAGES.portalReviewerBanner(
              deciderNames(peopleByClient.get(row.clientId) ?? []),
            )
          : approvalRole === ApprovalRole.Follower
            ? APPROVAL_ROLE_MESSAGES.portalFollowerBanner
            : null;
    const revision = revisions.get(row.id);
    const canSend =
      sendContext !== null &&
      canSendFromQueue(row.status) &&
      can(ctx, postPolicy, 'requestApproval', row);
    return {
      postUlid: row.ulid,
      version: row.currentVersion,
      status: row.status,
      statusLabel: PostStatus.label(row.status),
      statusClasses: PostStatus.badgeClasses(row.status),
      clientName: area === 'agency' || multiClient ? row.clientName : null,
      captionExcerpt: captionExcerpt(row.caption, CARD_CAPTION_LIMIT),
      caption: row.caption ?? '',
      metaLine: queueMetaLine(
        PostType.label(row.type),
        row.scheduledAt === null ? null : formatDateTimeIn(row.scheduledAt, timeZone),
      ),
      dueLine:
        request?.dueAt == null
          ? null
          : `responder até ${formatDateTimeIn(request.dueAt, timeZone)}`,
      overdue: request !== null && isApprovalOverdue(request, now),
      media: media.get(row.id) ?? [],
      postHref: area === 'agency' ? POST_ROUTES.show(row.ulid) : null,
      sendLabel:
        canSend && sendContext !== null
          ? approvalSendLabel(
              row.status,
              sendContext.internal.has(row.clientId),
              request !== null,
              sendContext.withApprovers.has(row.clientId),
            )
          : null,
      canDecide,
      canComment: can(ctx, postPolicy, 'comment', row),
      reviewerComments: canDecide ? (reviewerComments.get(row.id) ?? 0) : null,
      waitingNote:
        awaiting && request === null
          ? area === 'portal'
            ? emailedClients.has(row.clientId)
              ? QUEUE_MESSAGES.waitingResendPortal
              : QUEUE_MESSAGES.waitingResendPortalViewer
            : can(ctx, postPolicy, 'requestApproval', row)
              ? QUEUE_MESSAGES.waitingResendAgency
              : QUEUE_MESSAGES.waitingResendAgencyNoSend
          : roleNote !== null
            ? roleNote
            : awaiting && viewerOnly
              ? QUEUE_MESSAGES.viewerNote
              : null,
      comments: conversation.get(row.id) ?? [],
      links: toLinkRows(ctx, issued.get(row.id) ?? [], {
        currentVersion: row.currentVersion,
        hasPending: request !== null,
        clientArchived: false,
        people: peopleByClient.get(row.clientId) ?? [],
        timeZone,
        now,
      }),
      roundBadge:
        area === 'agency' && revision !== undefined
          ? queueRoundBadge(revision.rounds, awaiting && request !== null)
          : null,
      deliveryLabel:
        deliveryOfVersion(revision?.deliveries ?? [], row.currentVersion)?.label ?? null,
      rounds:
        area === 'portal'
          ? clientRounds(revision?.rounds ?? null, canDecide)
          : { counter: null, extraWarning: null },
    };
  });

  const decidable = cards.filter((card) => card.canDecide);
  // "Aprovar todos": portal, papel global de aprovador (APROVACAO-294), "Pendentes" e algo a decidir.
  const approveAllShown =
    area === 'portal' &&
    filter === DEFAULT_QUEUE_FILTER &&
    ctx.roles.includes(RoleName.ClientAdmin) &&
    decidable.length > 0;
  const requestedPost = first(params.post);
  return {
    area,
    client: chosen === null ? null : { ulid: chosen.ulid, name: chosen.name },
    clientOptions: area === 'agency' ? options : [],
    seesEveryClient: ctx.system === true || ctx.accessibleClientIds === 'all',
    hasClients: options.length > 0,
    filter,
    filters: QUEUE_FILTERS.map((value) => ({
      value,
      label: QUEUE_FILTER_LABELS[value],
      href: queueHref(area, { cliente: explicit?.ulid ?? null, filtro: value }),
      current: value === filter,
    })),
    cards,
    overdueCount: area === 'agency' ? cards.filter((card) => card.overdue).length : 0,
    approveAll: approveAllShown
      ? decidable
          .slice(0, APPROVE_ALL_MAX_ITEMS)
          .map((card) => ({ postUlid: card.postUlid, version: card.version }))
      : null,
    approveAllRemaining: approveAllShown
      ? Math.max(0, decidable.length - APPROVE_ALL_MAX_ITEMS)
      : 0,
    clientSelectorKeep: filter === DEFAULT_QUEUE_FILTER ? {} : { [QUEUE_FILTER_PARAM]: filter },
    canComment: can(ctx, commentPolicy, 'create'),
    canCommentInternally: area === 'agency' && can(ctx, commentPolicy, 'createInternal'),
    openPostUlid:
      requestedPost !== undefined && cards.some((card) => card.postUlid === requestedPost)
        ? requestedPost
        : null,
    viewerOnly,
  };
}

/** A fila de cada lado uma vez por requisição (página e `generateMetadata`, B-26). */
export const loadAgencyApprovalQueue = memoizePerRequestByQuery((ctx, query) =>
  getApprovalQueue(ctx, 'agency', query),
);
export const loadPortalApprovalQueue = memoizePerRequestByQuery((ctx, query) =>
  getApprovalQueue(ctx, 'portal', query),
);
