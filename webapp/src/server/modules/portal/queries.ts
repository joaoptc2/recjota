import 'server-only';
import { and, asc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { Permission } from '@/server/authz/permissions';
import { approvalPolicy, postPolicy } from '@/server/authz/policies';
import { allowsGlobally, can } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { approvals, clients, posts, socialAccounts } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { memoizePerRequest } from '@/server/lib/request-memo';
import { reviewDeliveriesView, whatChangedOf } from '@/server/modules/approvals/comments-view';
import { assertPortalCan } from '@/server/modules/approvals/portal-access';
import { commentsByPost, mediaByPost } from '@/server/modules/approvals/queue';
import { approvalEmailClientIds, receivesPortalPush } from '@/server/modules/approvals/records';
import {
  clientRounds,
  mediaOfDeliveries,
  revisionStateOfPost,
} from '@/server/modules/approvals/rounds';
import { byName, displayTimezone, listClientOptions } from '@/server/modules/clients/queries';
import { findPostByUlid } from '@/server/modules/posts/records';
import { portalNavigationFor } from '@/server/modules/shell/navigation';
import { getPortalClient } from '@/server/modules/shell/queries';
import { pushPublicKey } from '@/server/push/config';
import {
  PORTAL_ROUTES,
  type PortalHomePage,
  type PortalPostItem,
  type PortalPostPage,
  queueHref,
} from '@/shared/approval-queue-view';
import { AppModule, ApprovalStatus, PostStatus, PostType } from '@/shared/enums';
import { MEDIA_ROUTES } from '@/shared/media-routes';
import {
  isPostVisibleToClient,
  portalAwaitingTitle,
  portalDeadlineLine,
  portalMetaLine,
  portalMonthHint,
  QUEUE_MESSAGES,
} from '@/shared/rules/approval-queue';
import { captionExcerpt } from '@/shared/rules/approvals';
import {
  formatDateTimeIn,
  formatIn,
  isInMonthOf,
  monthWindowAround,
} from '@/shared/rules/datetime';
import { accountHandle } from '@/shared/rules/posts';
import { clientDeliveryHeading, latestDelivery } from '@/shared/rules/video-review';

/**
 * Leituras do portal do cliente (`Portal\DashboardController`,
 * `Portal\PostController`, `Portal\ReportController` do Laravel). Toda lista
 * passa pelo `tenantScope` (o usuário do cliente só alcança os clientes
 * dele, sem os arquivados); o post por ULID é carregado sem escopo e a
 * policy responde 403 para o de outro cliente (APROVACAO-101, APROVACAO-242).
 * O cliente nunca vê rascunho nem revisão interna (seção 22 da ARQUITETURA).
 * Usuário com mais de um cliente vê a união (cada item diz de qual cliente
 * é); a marca do cabeçalho é a do primeiro vínculo (APROVACAO-068).
 */

const UPCOMING_LIMIT = 6;

/**
 * Fuso do portal: o do cliente da marca do cabeçalho (o primeiro vínculo, APROVACAO-068); sem
 * cliente, o padrão da agência. É o "hoje" e o mês do "Seu painel" e do calendário do portal
 * (cada post continua no fuso do **seu** cliente).
 */
export async function portalTimeZone(ctx: RequestContext): Promise<string> {
  const portalClient = ctx.user === null ? null : await getPortalClient(ctx.user.id);
  if (portalClient === null) {
    return displayTimezone(null);
  }
  const [row] = await getDb()
    .select({ timezone: clients.timezone })
    .from(clients)
    .where(eq(clients.ulid, portalClient.ulid))
    .limit(1);
  return displayTimezone(row?.timezone ?? null);
}

interface PortalRow {
  id: number;
  ulid: string;
  status: PostStatus;
  type: PostType;
  caption: string | null;
  scheduledAt: Date | null;
  clientName: string;
  clientTimezone: string | null;
}

function toItem(row: PortalRow, limit: number, emptyCaption: string, showClient: boolean) {
  const timeZone = displayTimezone(row.clientTimezone);
  const scheduledLabel =
    row.scheduledAt === null ? null : formatDateTimeIn(row.scheduledAt, timeZone);
  const item: PortalPostItem = {
    postUlid: row.ulid,
    href: PORTAL_ROUTES.post(row.ulid),
    captionExcerpt: captionExcerpt(row.caption, limit, emptyCaption),
    metaLine: portalMetaLine(PostType.label(row.type), scheduledLabel),
    statusLabel: PostStatus.label(row.status),
    statusClasses: PostStatus.badgeClasses(row.status),
    clientName: showClient ? row.clientName : null,
  };
  return { item, scheduledLabel };
}

const portalRowColumns = {
  id: posts.id,
  ulid: posts.ulid,
  status: posts.status,
  type: posts.type,
  caption: posts.caption,
  scheduledAt: posts.scheduledAt,
  clientName: clients.name,
  clientTimezone: clients.timezone,
};

/**
 * "Seu painel" (`/portal`, APROVACAO-067, APROVACAO-132 a APROVACAO-135):
 * os posts aguardando o cliente (por data, os sem data primeiro, como o
 * MySQL, APROVACAO-295), o prazo mais próximo — só dos pedidos da versão
 * atual (APROVACAO-192) —, o caminho para Aprovações ("Decidir" só com algum
 * pedido pendente da versão atual; sem ele, "Ver", como para o visualizador),
 * as próximas publicações (6 na lista; o indicador
 * conta todas, APROVACAO-207) e os publicados no mês **no fuso de cada
 * cliente** (no Laravel, o mês UTC, TELAS-224). `/portal` não chama policy,
 * como no Laravel (TELAS-419): só o escopo.
 *
 * Módulos (ESPEC-FASE-5, P-D6 e P.5): cada cartão só com o módulo dele — a faixa "aguardam" e o
 * "Nada aguardando" com Aprovações (`approvalPolicy.viewQueue`); os indicadores e as próximas
 * publicações com Calendário (`postPolicy.viewAny`). Fotos, Contratos e Pagamentos cortam pelas
 * próprias consultas. `hasAreas` = alguma área liberada além do "Seu painel", Pedidos inclusive (sem nenhuma, a tela
 * diz para falar com a agência, sem "módulo" nem "permissão").
 */
export interface PortalHomeView extends PortalHomePage {
  showsApprovals: boolean;
  showsPosts: boolean;
  hasAreas: boolean;
}

export async function getPortalHome(
  ctx: RequestContext,
  now: Date = new Date(),
): Promise<PortalHomeView> {
  const db = getDb();
  const options = await listClientOptions(ctx);
  const showClient = options.length > 1;
  const canDecide = allowsGlobally(ctx, Permission.ApprovalsDecide, AppModule.Aprovacoes);
  const showsApprovals = can(ctx, approvalPolicy, 'viewQueue');
  const showsPosts = can(ctx, postPolicy, 'viewAny');
  // "Pedidos" (A2) é área de verdade desde a Fase 5: conta como área liberada (LENTE-03).
  const hasAreas = portalNavigationFor(ctx).some((key) => key !== 'home');
  const portalZone = await portalTimeZone(ctx);
  const monthLabel = formatIn(now, "MMMM 'de' yyyy", portalZone);

  if (options.length === 0) {
    return {
      showsApprovals,
      showsPosts,
      hasAreas,
      hasClients: false,
      canDecide,
      awaiting: [],
      awaitingTitle: null,
      deadlineLine: null,
      upcoming: [],
      upcomingCount: null,
      publishedThisMonth: null,
      monthLabel,
      monthHint: monthLabel,
      approvalsHref: null,
      push: null,
    };
  }

  // Sem o módulo, as consultas de posts não devolvem nada (e os cartões não aparecem).
  const visible = showsPosts
    ? and(tenantScope(ctx, posts.clientId), isNull(posts.deletedAt), isNull(clients.deletedAt))
    : sql`false`;
  const awaitingRows = !showsApprovals
    ? []
    : await db
        .select(portalRowColumns)
        .from(posts)
        .innerJoin(clients, eq(clients.id, posts.clientId))
        .where(and(visible, eq(posts.status, PostStatus.AwaitingClient)))
        .orderBy(sql`${posts.scheduledAt} asc nulls first`, asc(posts.id));

  // Prazo mais próximo: só pedidos pendentes da versão atual de posts aguardando.
  const [deadline] =
    awaitingRows.length === 0
      ? []
      : await db
          .select({ dueAt: approvals.dueAt, clientTimezone: clients.timezone })
          .from(approvals)
          .innerJoin(posts, eq(posts.id, approvals.postId))
          .innerJoin(clients, eq(clients.id, posts.clientId))
          .where(
            and(
              inArray(
                approvals.postId,
                awaitingRows.map((row) => row.id),
              ),
              eq(approvals.status, ApprovalStatus.Pending),
              eq(approvals.postVersion, posts.currentVersion),
              sql`${approvals.dueAt} is not null`,
            ),
          )
          .orderBy(asc(approvals.dueAt))
          .limit(1);

  // Algum post aguardando tem pedido pendente da versão atual (o mesmo predicado da decisão na
  // página do post e na fila): só então o caminho é "Decidir em Aprovações". O post aprovado e
  // editado depois volta a aguardar o cliente sem pedido (APROVACAO-285): conta na faixa, como
  // no Laravel (APROVACAO-331), mas não há o que decidir até a equipe reenviar.
  const [decidable] =
    !canDecide || awaitingRows.length === 0
      ? []
      : await db
          .select({ postId: approvals.postId })
          .from(approvals)
          .innerJoin(posts, eq(posts.id, approvals.postId))
          .where(
            and(
              inArray(
                approvals.postId,
                awaitingRows.map((row) => row.id),
              ),
              eq(approvals.status, ApprovalStatus.Pending),
              eq(approvals.postVersion, posts.currentVersion),
            ),
          )
          .limit(1);

  const upcomingRows = await db
    .select(portalRowColumns)
    .from(posts)
    .innerJoin(clients, eq(clients.id, posts.clientId))
    .where(
      and(
        visible,
        inArray(posts.status, [PostStatus.Approved, PostStatus.Scheduled]),
        gte(posts.scheduledAt, now),
      ),
    )
    .orderBy(asc(posts.scheduledAt), asc(posts.id));

  // Publicados no mês: o mês é o do fuso de cada cliente (a faixa da consulta cobre o mês
  // corrente em qualquer fuso; `monthWindowAround`), conferido post a post no fuso dele. O
  // rótulo é o mês no fuso do cliente do portal; os clientes em que o mês corrente é outro
  // (perto da virada, em outro fuso) entram na dica com o mês que conta para eles — a mesma
  // solução do "Volume publicado no mês" do painel.
  const clientZones = await db
    .select({ name: clients.name, timezone: clients.timezone })
    .from(clients)
    .where(and(tenantScope(ctx, clients.id), isNull(clients.deletedAt)))
    .orderBy(byName(clients.name), asc(clients.id));
  const otherMonths = new Map<string, string[]>();
  for (const row of clientZones) {
    const clientMonth = formatIn(now, "MMMM 'de' yyyy", displayTimezone(row.timezone));
    if (clientMonth !== monthLabel) {
      otherMonths.set(clientMonth, [...(otherMonths.get(clientMonth) ?? []), row.name]);
    }
  }
  const window = monthWindowAround(now);
  const publishedRows = await db
    .select({ publishedAt: posts.publishedAt, clientTimezone: clients.timezone })
    .from(posts)
    .innerJoin(clients, eq(clients.id, posts.clientId))
    .where(
      and(
        visible,
        eq(posts.status, PostStatus.Published),
        gte(posts.publishedAt, window.start),
        lt(posts.publishedAt, window.end),
      ),
    );
  const publishedThisMonth = publishedRows.filter(
    (row) =>
      row.publishedAt !== null &&
      isInMonthOf(row.publishedAt, now, displayTimezone(row.clientTimezone)),
  ).length;

  const dueAt = deadline?.dueAt ?? null;
  return {
    showsApprovals,
    showsPosts,
    hasAreas,
    hasClients: true,
    // Quem decide **e** tem o que decidir agora (o rótulo do caminho para Aprovações); a faixa
    // usa a permissão sozinha ("aguarda sua aprovação" para quem decide, APROVACAO-331).
    canDecide: canDecide && decidable !== undefined,
    awaiting: awaitingRows.map((row) => toItem(row, 70, 'Sem legenda', showClient).item),
    awaitingTitle:
      awaitingRows.length === 0 ? null : portalAwaitingTitle(awaitingRows.length, canDecide),
    deadlineLine:
      dueAt === null
        ? null
        : portalDeadlineLine(
            formatDateTimeIn(dueAt, displayTimezone(deadline?.clientTimezone ?? null)),
            dueAt.getTime() < now.getTime(),
          ),
    upcoming: upcomingRows.slice(0, UPCOMING_LIMIT).map((row) => {
      const { item, scheduledLabel } = toItem(row, 50, 'Sem legenda', showClient);
      return { ...item, scheduledLabel: scheduledLabel ?? '' };
    }),
    upcomingCount: upcomingRows.length,
    publishedThisMonth,
    monthLabel,
    monthHint: portalMonthHint(
      monthLabel,
      [...otherMonths].map(([month, clientNames]) => ({ monthLabel: month, clientNames })),
    ),
    approvalsHref: can(ctx, postPolicy, 'viewAny') ? PORTAL_ROUTES.approvals : null,
    // Quem recebe o push do pedido (o vínculo decide, não o papel global).
    push:
      ctx.user !== null && (await receivesPortalPush(ctx.user.id, db))
        ? { publicKey: pushPublicKey() }
        : null,
  };
}

/**
 * "Post para revisão" (`/portal/posts/<ulid>`, APROVACAO-136, APROVACAO-137,
 * TELAS-182): `view` no post (de outro cliente → 403; inexistente ou
 * excluído → 404). Rascunho e revisão interna → 404 com o motivo (o cliente
 * não vê o trabalho da equipe; no Laravel abria qualquer status,
 * APROVACAO-328). Cliente arquivado: o contexto já o tira dos clientes do
 * usuário e a policy nega; para quem tinha vínculo com ele, a recusa vira
 * 404 com "Este perfil não está mais ativo…" (`assertPortalCan`; no Laravel,
 * 403), e para quem não tinha, continua 403. Além do Laravel: as mídias, o
 * formulário de comentário e, para quem decide um post aguardando com pedido
 * da versão atual, o caminho para decidir em Aprovações (APROVACAO-331).
 */
export async function getPortalPost(ctx: RequestContext, ulid: string): Promise<PortalPostPage> {
  const db = getDb();
  const post = await findPostByUlid(ulid, db);
  await assertPortalCan(ctx, 'view', post, db);
  if (!isPostVisibleToClient(post.status)) {
    throw new NotFoundError(QUEUE_MESSAGES.portalPostInPreparation);
  }
  const [client] = await db
    .select({ name: clients.name, timezone: clients.timezone, deletedAt: clients.deletedAt })
    .from(clients)
    .where(eq(clients.id, post.clientId))
    .limit(1);
  if (client === undefined || client.deletedAt !== null) {
    // Só com um contexto montado antes do arquivamento (a policy já negou acima nos demais).
    throw new NotFoundError(QUEUE_MESSAGES.portalArchivedClient);
  }
  const timeZone = displayTimezone(client.timezone);
  const [account] =
    post.socialAccountId === null
      ? []
      : await db
          .select({ username: socialAccounts.username, displayName: socialAccounts.displayName })
          .from(socialAccounts)
          .where(eq(socialAccounts.id, post.socialAccountId))
          .limit(1);
  const [pending] = await db
    .select({ id: approvals.id })
    .from(approvals)
    .where(
      and(
        eq(approvals.postId, post.id),
        eq(approvals.postVersion, post.currentVersion),
        eq(approvals.status, ApprovalStatus.Pending),
      ),
    )
    .limit(1);
  // Revisão de vídeo (trilha V): entregas, mídias de cada V, rodadas e "O que mudou".
  const revision = await revisionStateOfPost(db, post);
  const deliveryMedia = await mediaOfDeliveries(db, post, revision.deliveries);
  const reviewContext = new Map([
    [
      post.id,
      {
        deliveries: revision.deliveries,
        mediaByVersion: deliveryMedia.byVersion,
        currentVersion: post.currentVersion,
      },
    ],
  ]);
  const [media, conversation, options] = await Promise.all([
    mediaByPost(db, [post.id]),
    commentsByPost(db, ctx, [{ id: post.id, clientTimezone: client.timezone }], reviewContext),
    listClientOptions(ctx),
  ]);
  const awaiting = post.status === PostStatus.AwaitingClient;
  const decides = awaiting && pending !== undefined && can(ctx, postPolicy, 'decide', post);
  const latest = latestDelivery(revision.deliveries);
  return {
    postUlid: post.ulid,
    clientName: client.name,
    showClientName: options.length > 1,
    statusLabel: PostStatus.label(post.status),
    statusClasses: PostStatus.badgeClasses(post.status),
    scheduledLine:
      post.scheduledAt === null
        ? 'data a combinar'
        : `previsto para ${formatDateTimeIn(post.scheduledAt, timeZone)}`,
    caption: post.caption?.trim() ? post.caption : 'Sem legenda.',
    metaLine: `${PostType.label(post.type)} · ${account === undefined ? 'conta a definir' : accountHandle(account)}`,
    media: media.get(post.id) ?? [],
    comments: conversation.get(post.id) ?? [],
    // Quem acompanha o cliente não comenta (ESPEC-FASE-5, A.6: `postPolicy.comment`).
    canComment: can(ctx, postPolicy, 'comment', post),
    decideHref: decides ? queueHref('portal', { post: post.ulid }) : null,
    waitingNote:
      awaiting && pending === undefined
        ? ctx.user !== null && (await approvalEmailClientIds(ctx.user.id, db)).has(post.clientId)
          ? QUEUE_MESSAGES.waitingResendPortal
          : QUEUE_MESSAGES.waitingResendPortalViewer
        : null,
    deliveryHeading:
      latest !== null && latest.postVersion === post.currentVersion
        ? clientDeliveryHeading(latest)
        : null,
    deliveries: reviewDeliveriesView(
      post,
      revision.deliveries,
      deliveryMedia,
      {
        video: (assetUlid) => MEDIA_ROUTES.file(assetUlid, 'original'),
        preview: (assetUlid) => MEDIA_ROUTES.file(assetUlid, 'preview'),
      },
      'Versão atual',
    ),
    whatChanged: await whatChangedOf(db, post, revision.deliveries),
    rounds: clientRounds(revision.rounds, decides),
  };
}

/**
 * `getPortalPost` uma vez por requisição: a página "Post para revisão" e o
 * `generateMetadata` dela usam a mesma leitura (`memoizePerRequest`, mesma
 * autorização).
 */
export const loadPortalPostPage = memoizePerRequest(getPortalPost);
