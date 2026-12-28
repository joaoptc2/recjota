import 'server-only';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  sql,
} from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { postPolicy } from '@/server/authz/policies';
import { can, seesEveryClient } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { approvals, clients, posts, socialAccounts, tasks } from '@/server/db/schema';
import { instagramEnabled } from '@/server/lib/features';
import { receivesAgencyPush } from '@/server/modules/approvals/records';
import { byName, displayTimezone } from '@/server/modules/clients/queries';
import { agencyNavigationFor, canOpenAgencyArea } from '@/server/modules/shell/navigation';
import { pushPublicKey } from '@/server/push/config';
import { queueHref } from '@/shared/approval-queue-view';
import { CALENDAR_PATH } from '@/shared/calendar-view';
import type {
  AgencyDashboard,
  DashboardPostRow,
  DashboardShortcut,
  DashboardStat,
} from '@/shared/dashboard-view';
import { ApprovalStatus, PostStatus, TaskStatus } from '@/shared/enums';
import { AGENCY_NAV } from '@/shared/navigation';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import { POST_ROUTES } from '@/shared/posts-view';
import {
  DASHBOARD_DUE_SOON_HOURS,
  DASHBOARD_LIST_LIMIT,
  DASHBOARD_MESSAGES,
  DASHBOARD_TODAY_WINDOW_HOURS,
  DASHBOARD_TOKEN_DAYS,
  dashboardCaption,
  dashboardErrorExcerpt,
  isLaterToday,
  myTaskDueLabel,
  overdueTone,
  problemTone,
  stuckDeadlineLine,
  stuckMetaLine,
  tokenExpiryLabel,
} from '@/shared/rules/dashboard';
import {
  formatDateTimeIn,
  formatIn,
  isInMonthOf,
  monthWindowAround,
} from '@/shared/rules/datetime';
import { accountHandle } from '@/shared/rules/posts';
import { isTaskOverdue } from '@/shared/rules/tasks';
import { TASKS_PATH, tasksHref } from '@/shared/tasks-view';

/**
 * Painel inicial da agência (`/painel`, `Agency\DashboardController` do
 * Laravel, TELAS-112 a TELAS-117, CLIENTES-082 a CLIENTES-088). Como no
 * Laravel, a página não chama policy (qualquer usuário ativo da agência
 * abre, AUTH-318): **toda consulta passa pelo `tenantScope`** — gestor e
 * criador veem só os clientes vinculados, owner e admin, todos (CLIENTES-129)
 * — e deixa de fora o que foi excluído e os clientes arquivados (como o
 * calendário e a fila, seção 19 da ARQUITETURA).
 *
 * Os indicadores contam tudo (no Laravel contavam a lista já cortada em 8,
 * TELAS-222). "Aguardando cliente" conta os posts nessa situação, como no
 * Laravel (inclusive o devolvido ao cliente sem pedido aberto, APROVACAO-285);
 * "Vence em 24h" e o prazo em "Travado com o cliente" consideram só o pedido
 * pendente da **versão atual** do post (APROVACAO-192; seção 23).
 * Além do Laravel: o prazo de decisão em "Travado com o cliente"
 * (CLIENTES-292), "Próximas publicações" e os atalhos (seção 23).
 *
 * Módulos (ESPEC-FASE-5, P-D6): os números e as listas de posts (indicadores, travados, falhas,
 * contas, hoje, atrasados, próximas, volume) só com `postPolicy.viewAny` (módulo Calendário e
 * posts); "Minhas tarefas" só com o módulo Tarefas. Os blocos de galerias, comercial e financeiro
 * já cortam pelas próprias policies. `areaLabels` são as áreas do menu (sem o Painel), para o
 * texto do painel sem nenhum bloco.
 */
export interface AgencyDashboardPage extends AgencyDashboard {
  showsPosts: boolean;
  showsTasks: boolean;
  areaLabels: string[];
}

export async function getAgencyDashboard(
  ctx: RequestContext,
  now: Date = new Date(),
): Promise<AgencyDashboardPage> {
  const db = getDb();
  const showsPosts = can(ctx, postPolicy, 'viewAny');
  const opensTasks = canOpenAgencyArea(ctx, 'tasks');
  // Sem o módulo, as consultas de posts não devolvem nada (e não são mostradas).
  const visiblePost = showsPosts
    ? and(tenantScope(ctx, posts.clientId), isNull(posts.deletedAt), isNull(clients.deletedAt))
    : sql`false`;

  const clientRows = await db
    .select({ id: clients.id, ulid: clients.ulid, name: clients.name, timezone: clients.timezone })
    .from(clients)
    .where(and(tenantScope(ctx, clients.id), isNull(clients.deletedAt)))
    .orderBy(byName(clients.name), asc(clients.id));

  // --- Travado com o cliente (e o indicador "Aguardando cliente") -------------------------
  const awaiting = and(visiblePost, eq(posts.status, PostStatus.AwaitingClient));
  const [awaitingCount] = await db
    .select({ total: count() })
    .from(posts)
    .innerJoin(clients, eq(clients.id, posts.clientId))
    .where(awaiting);
  const stuckRows = await db
    .select({
      id: posts.id,
      ulid: posts.ulid,
      clientId: posts.clientId,
      status: posts.status,
      caption: posts.caption,
      scheduledAt: posts.scheduledAt,
      clientName: clients.name,
      clientTimezone: clients.timezone,
      username: socialAccounts.username,
      displayName: socialAccounts.displayName,
      accountId: socialAccounts.id,
    })
    .from(posts)
    .innerJoin(clients, eq(clients.id, posts.clientId))
    .leftJoin(
      socialAccounts,
      and(eq(socialAccounts.id, posts.socialAccountId), isNull(socialAccounts.deletedAt)),
    )
    .where(awaiting)
    // `orderBy('scheduled_at')` do MySQL: os sem data primeiro (TELAS-397), id como desempate.
    .orderBy(sql`${posts.scheduledAt} asc nulls first`, asc(posts.id))
    .limit(DASHBOARD_LIST_LIMIT);
  const pendingByPost = new Map<number, { dueAt: Date | null }>();
  if (stuckRows.length > 0) {
    const pendingRows = await db
      .select({ postId: approvals.postId, dueAt: approvals.dueAt })
      .from(approvals)
      .innerJoin(posts, eq(posts.id, approvals.postId))
      .where(
        and(
          inArray(
            approvals.postId,
            stuckRows.map((row) => row.id),
          ),
          eq(approvals.status, ApprovalStatus.Pending),
          eq(approvals.postVersion, posts.currentVersion),
        ),
      );
    for (const row of pendingRows) {
      pendingByPost.set(row.postId, { dueAt: row.dueAt });
    }
  }

  // --- Vence em 24h --------------------------------------------------------------------------
  const dueLimit = new Date(now.getTime() + DASHBOARD_DUE_SOON_HOURS * 3_600_000);
  const [dueSoonCount] = await db
    .select({ total: count() })
    .from(approvals)
    .innerJoin(posts, eq(posts.id, approvals.postId))
    .innerJoin(clients, eq(clients.id, posts.clientId))
    .where(
      and(
        visiblePost,
        eq(posts.status, PostStatus.AwaitingClient),
        eq(approvals.status, ApprovalStatus.Pending),
        eq(approvals.postVersion, posts.currentVersion),
        isNotNull(approvals.dueAt),
        gte(approvals.dueAt, now),
        lte(approvals.dueAt, dueLimit),
      ),
    );

  // Publicação automática (`INSTAGRAM_ENABLED`): ligada, os blocos do Instagram; desligada (o
  // organizador, Fase 1; ARQUITETURA §34), "Para publicar hoje" e "Atrasados" no lugar deles.
  const automatic = instagramEnabled();

  // --- Publicações com falha ---------------------------------------------------------------
  const failedWhere = and(visiblePost, eq(posts.status, PostStatus.Failed));
  const [failedCount] = !automatic
    ? [{ total: 0 }]
    : await db
        .select({ total: count() })
        .from(posts)
        .innerJoin(clients, eq(clients.id, posts.clientId))
        .where(failedWhere);
  const failedRows = !automatic
    ? []
    : await db
        .select({
          ulid: posts.ulid,
          caption: posts.caption,
          lastError: posts.lastError,
        })
        .from(posts)
        .innerJoin(clients, eq(clients.id, posts.clientId))
        .where(failedWhere)
        .orderBy(desc(posts.updatedAt), desc(posts.id))
        .limit(DASHBOARD_LIST_LIMIT);

  // --- Contas que vão parar de publicar (e "Tokens expirando") -----------------------------
  const tokenLimit = new Date(now.getTime() + DASHBOARD_TOKEN_DAYS * 86_400_000);
  const expiringWhere = and(
    showsPosts ? undefined : sql`false`,
    tenantScope(ctx, socialAccounts.clientId),
    isNull(socialAccounts.deletedAt),
    isNull(clients.deletedAt),
    isNotNull(socialAccounts.tokenExpiresAt),
    lte(socialAccounts.tokenExpiresAt, tokenLimit),
  );
  const [expiringCount] = !automatic
    ? [{ total: 0 }]
    : await db
        .select({ total: count() })
        .from(socialAccounts)
        .innerJoin(clients, eq(clients.id, socialAccounts.clientId))
        .where(expiringWhere);
  const expiringRows = !automatic
    ? []
    : await db
        .select({
          ulid: socialAccounts.ulid,
          username: socialAccounts.username,
          displayName: socialAccounts.displayName,
          tokenExpiresAt: socialAccounts.tokenExpiresAt,
          clientName: clients.name,
          clientTimezone: clients.timezone,
        })
        .from(socialAccounts)
        .innerJoin(clients, eq(clients.id, socialAccounts.clientId))
        .where(expiringWhere)
        .orderBy(asc(socialAccounts.tokenExpiresAt), asc(socialAccounts.id))
        .limit(DASHBOARD_LIST_LIMIT);

  // --- Minhas tarefas ------------------------------------------------------------------------
  const taskRows =
    ctx.user === null || !opensTasks
      ? []
      : await db
          .select({
            ulid: tasks.ulid,
            title: tasks.title,
            status: tasks.status,
            dueAt: tasks.dueAt,
            clientUlid: clients.ulid,
            clientName: clients.name,
            clientTimezone: clients.timezone,
          })
          .from(tasks)
          .innerJoin(clients, eq(clients.id, tasks.clientId))
          .where(
            and(
              tenantScope(ctx, tasks.clientId),
              isNull(tasks.deletedAt),
              isNull(clients.deletedAt),
              eq(tasks.assigneeId, ctx.user.id),
              ne(tasks.status, TaskStatus.Done),
            ),
          )
          // Prazo crescente com as sem prazo por último, como o quadro e o texto "ordenadas
          // pelo prazo" (no MySQL as sem prazo vinham primeiro, TELAS-397).
          .orderBy(sql`${tasks.dueAt} asc nulls last`, asc(tasks.id))
          .limit(DASHBOARD_LIST_LIMIT);

  // --- Próximas publicações ------------------------------------------------------------------
  const upcomingRows = await db
    .select({
      ulid: posts.ulid,
      status: posts.status,
      caption: posts.caption,
      scheduledAt: posts.scheduledAt,
      clientName: clients.name,
      clientTimezone: clients.timezone,
      username: socialAccounts.username,
      displayName: socialAccounts.displayName,
      accountId: socialAccounts.id,
    })
    .from(posts)
    .innerJoin(clients, eq(clients.id, posts.clientId))
    .leftJoin(
      socialAccounts,
      and(eq(socialAccounts.id, posts.socialAccountId), isNull(socialAccounts.deletedAt)),
    )
    .where(
      and(
        visiblePost,
        inArray(posts.status, [PostStatus.Approved, PostStatus.Scheduled]),
        gte(posts.scheduledAt, now),
      ),
    )
    .orderBy(asc(posts.scheduledAt), asc(posts.id))
    .limit(DASHBOARD_LIST_LIMIT);

  // --- Para publicar hoje e Atrasados (só no organizador) -----------------------------------
  // Aprovados ou agendados: os que vão sair (o motor desligado não os publica). "Para hoje": do
  // agora ao fim do dia no fuso de cada cliente (a janela da consulta cobre qualquer fuso e cada
  // linha é conferida no do seu cliente); "Atrasados": a hora já passou, do mais recente ao mais
  // antigo. Os dois contam tudo (como os outros indicadores) e listam até 8.
  const readyPost = and(
    visiblePost,
    inArray(posts.status, [PostStatus.Approved, PostStatus.Scheduled]),
  );
  const organizerRow = {
    ulid: posts.ulid,
    status: posts.status,
    caption: posts.caption,
    scheduledAt: posts.scheduledAt,
    clientName: clients.name,
    clientTimezone: clients.timezone,
    username: socialAccounts.username,
    displayName: socialAccounts.displayName,
    accountId: socialAccounts.id,
  };
  const todayCandidates = automatic
    ? []
    : await db
        .select(organizerRow)
        .from(posts)
        .innerJoin(clients, eq(clients.id, posts.clientId))
        .leftJoin(
          socialAccounts,
          and(eq(socialAccounts.id, posts.socialAccountId), isNull(socialAccounts.deletedAt)),
        )
        .where(
          and(
            readyPost,
            gte(posts.scheduledAt, now),
            lt(
              posts.scheduledAt,
              new Date(now.getTime() + DASHBOARD_TODAY_WINDOW_HOURS * 3_600_000),
            ),
          ),
        )
        .orderBy(asc(posts.scheduledAt), asc(posts.id));
  const todayRows = todayCandidates.filter(
    (row) =>
      row.scheduledAt !== null &&
      isLaterToday(row.scheduledAt, now, displayTimezone(row.clientTimezone)),
  );
  const overdueWhere = and(readyPost, lt(posts.scheduledAt, now));
  const [overdueCount] = automatic
    ? [{ total: 0 }]
    : await db
        .select({ total: count() })
        .from(posts)
        .innerJoin(clients, eq(clients.id, posts.clientId))
        .where(overdueWhere);
  const overdueRows = automatic
    ? []
    : await db
        .select(organizerRow)
        .from(posts)
        .innerJoin(clients, eq(clients.id, posts.clientId))
        .leftJoin(
          socialAccounts,
          and(eq(socialAccounts.id, posts.socialAccountId), isNull(socialAccounts.deletedAt)),
        )
        .where(overdueWhere)
        .orderBy(desc(posts.scheduledAt), desc(posts.id))
        .limit(DASHBOARD_LIST_LIMIT);

  // --- Volume publicado no mês (no fuso de cada cliente) -----------------------------------
  const window = monthWindowAround(now);
  const publishedRows =
    clientRows.length === 0
      ? []
      : await db
          .select({ clientId: posts.clientId, publishedAt: posts.publishedAt })
          .from(posts)
          .innerJoin(clients, eq(clients.id, posts.clientId))
          .where(
            and(
              visiblePost,
              eq(posts.status, PostStatus.Published),
              gte(posts.publishedAt, window.start),
              lt(posts.publishedAt, window.end),
            ),
          );
  const zoneByClient = new Map(clientRows.map((row) => [row.id, displayTimezone(row.timezone)]));
  const monthLabelIn = (zone: string) => formatIn(now, "MMMM 'de' yyyy", zone);
  const agencyMonth = monthLabelIn(displayTimezone(null));
  const publishedByClient = new Map<number, number>();
  for (const row of publishedRows) {
    const zone = zoneByClient.get(row.clientId);
    if (row.publishedAt !== null && zone !== undefined && isInMonthOf(row.publishedAt, now, zone)) {
      publishedByClient.set(row.clientId, (publishedByClient.get(row.clientId) ?? 0) + 1);
    }
  }

  const opensClients = canOpenAgencyArea(ctx, 'clients');
  const opensApprovals = canOpenAgencyArea(ctx, 'approvals');
  const approvalsHref = opensApprovals ? queueHref('agency', {}) : null;

  const stats: DashboardStat[] = [
    {
      label: DASHBOARD_MESSAGES.statAwaiting,
      value: awaitingCount?.total ?? 0,
      hint: DASHBOARD_MESSAGES.statAwaitingHint,
      tone: 'warn',
      href: approvalsHref,
    },
    {
      label: DASHBOARD_MESSAGES.statDueSoon,
      value: dueSoonCount?.total ?? 0,
      hint: DASHBOARD_MESSAGES.statDueSoonHint,
      tone: 'warn',
      href: approvalsHref,
    },
    ...(automatic
      ? [
          {
            label: DASHBOARD_MESSAGES.statFailed,
            value: failedCount?.total ?? 0,
            hint: DASHBOARD_MESSAGES.statFailedHint,
            tone: problemTone(failedCount?.total ?? 0),
            href: null,
          },
          {
            label: DASHBOARD_MESSAGES.statTokens,
            value: expiringCount?.total ?? 0,
            hint: DASHBOARD_MESSAGES.statTokensHint,
            tone: problemTone(expiringCount?.total ?? 0),
            href: null,
          },
        ]
      : [
          {
            label: DASHBOARD_MESSAGES.statToday,
            value: todayRows.length,
            hint: DASHBOARD_MESSAGES.statTodayHint,
            tone: 'default' as const,
            href: null,
          },
          {
            label: DASHBOARD_MESSAGES.statOverdue,
            value: overdueCount?.total ?? 0,
            hint: DASHBOARD_MESSAGES.statOverdueHint,
            tone: overdueTone(overdueCount?.total ?? 0),
            href: null,
          },
        ]),
  ];

  const shortcuts: DashboardShortcut[] = [];
  if (clientRows.length > 0 && can(ctx, postPolicy, 'create')) {
    shortcuts.push({ label: 'Novo post', href: POST_ROUTES.create(), primary: true });
  }
  if (canOpenAgencyArea(ctx, 'calendar')) {
    shortcuts.push({ label: 'Calendário', href: CALENDAR_PATH, primary: false });
  }
  if (approvalsHref !== null) {
    shortcuts.push({ label: 'Aprovações', href: approvalsHref, primary: false });
  }
  if (opensTasks) {
    shortcuts.push({ label: 'Tarefas', href: TASKS_PATH, primary: false });
  }

  const postRow = (
    row: (typeof upcomingRows)[number],
    deadline: DashboardPostRow['deadline'],
  ): DashboardPostRow => {
    const timeZone = displayTimezone(row.clientTimezone);
    return {
      ulid: row.ulid,
      href: POST_ROUTES.show(row.ulid),
      caption: dashboardCaption(row.caption),
      metaLine: stuckMetaLine(
        row.clientName,
        row.accountId === null ? null : accountHandle(row),
        row.scheduledAt === null ? null : formatDateTimeIn(row.scheduledAt, timeZone),
      ),
      statusLabel: PostStatus.label(row.status),
      statusClasses: PostStatus.badgeClasses(row.status),
      deadline,
    };
  };

  const openKeys = new Set(agencyNavigationFor(ctx));
  return {
    mode: automatic ? 'automatic' : 'organizer',
    hasClients: clientRows.length > 0,
    seesEveryClient: seesEveryClient(ctx),
    clientsHref: opensClients ? CLIENT_ROUTES.list : null,
    showsPosts,
    showsTasks: opensTasks,
    areaLabels: AGENCY_NAV.filter((item) => item.key !== 'dashboard' && openKeys.has(item.key)).map(
      (item) => item.label,
    ),
    stats: showsPosts ? stats : [],
    shortcuts,
    stuck: stuckRows.map((row) =>
      postRow(
        row,
        stuckDeadlineLine(
          pendingByPost.get(row.id) ?? null,
          displayTimezone(row.clientTimezone),
          now,
          can(ctx, postPolicy, 'requestApproval', { clientId: row.clientId, status: row.status }),
        ),
      ),
    ),
    failed: failedRows.map((row) => ({
      ulid: row.ulid,
      href: POST_ROUTES.show(row.ulid),
      caption: dashboardCaption(row.caption),
      error: dashboardErrorExcerpt(row.lastError),
    })),
    expiringAccounts: expiringRows.map((row) => ({
      ulid: row.ulid,
      handle: accountHandle(row),
      clientName: row.clientName,
      expiryLabel:
        row.tokenExpiresAt === null
          ? ''
          : tokenExpiryLabel(row.tokenExpiresAt, displayTimezone(row.clientTimezone)),
    })),
    myTasks: taskRows.map((row) => {
      const overdue = isTaskOverdue(row, now);
      return {
        ulid: row.ulid,
        title: row.title,
        clientName: row.clientName,
        dueLabel: myTaskDueLabel(row.dueAt, displayTimezone(row.clientTimezone), overdue),
        overdue,
        href: opensTasks ? tasksHref({ cliente: row.clientUlid, mine: true }) : null,
      };
    }),
    upcoming: upcomingRows.map((row) => postRow(row, null)),
    today: todayRows.slice(0, DASHBOARD_LIST_LIMIT).map((row) => postRow(row, null)),
    overdue: overdueRows.map((row) =>
      postRow(row, { text: DASHBOARD_MESSAGES.overdueLine, overdue: true }),
    ),
    volume: (showsPosts ? clientRows : []).map((row) => {
      const clientMonth = monthLabelIn(zoneByClient.get(row.id) ?? displayTimezone(null));
      return {
        clientUlid: row.ulid,
        clientName: row.name,
        href: opensClients ? CLIENT_ROUTES.show(row.ulid) : null,
        published: publishedByClient.get(row.id) ?? 0,
        // Perto da virada, o mês do fuso do cliente não é o do subtítulo: a linha diz qual conta.
        monthLabel: clientMonth === agencyMonth ? null : clientMonth,
      };
    }),
    monthLabel: agencyMonth,
    push:
      ctx.user !== null && (await receivesAgencyPush(ctx.user.id, db))
        ? { publicKey: pushPublicKey() }
        : null,
  };
}
