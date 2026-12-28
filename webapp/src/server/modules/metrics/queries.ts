import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy, reportPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import { logger as defaultLogger, type Logger } from '@/server/lib/logger';
import { memoizePerRequestByQuery, type PageQuery } from '@/server/lib/request-memo';
import {
  type ClientRow,
  displayTimezone,
  findClientByUlid,
  listClientOptions,
  resolveClientSelection,
} from '@/server/modules/clients/queries';
import { agencyReportsSection, portalReportsSection } from '@/server/modules/reports/queries';
import { getShellBranding, resolvePrimaryColor } from '@/server/modules/shell/queries';
import { PostType } from '@/shared/enums';
import {
  type AgencyReportsPage,
  type MetricsChartView,
  type MetricsDashboardView,
  type PortalReportsPage,
  REPORT_ROUTES,
} from '@/shared/metrics-view';
import { chartLineColors } from '@/shared/rules/color';
import { formatIn, timezoneLabel } from '@/shared/rules/datetime';
import {
  csvParamsFor,
  dashboardRange,
  engagementChangePoints,
  engagementHint,
  followersDelta,
  followersHint,
  followersTone,
  formatMetricNumber,
  formatMetricPercent,
  localDay,
  METRICS_MESSAGES,
  METRICS_PERIODS,
  type MetricsPeriod,
  parseMetricsPeriod,
  polyline,
  rangeLabel,
  reachChangePercent,
  reachHint,
  reachTone,
  seriesUpTo,
  topPostCaption,
} from '@/shared/rules/metrics';
import { safePermalink } from '@/shared/rules/publishing';
import {
  cachedMetricsSummary,
  computeMetricsSummary,
  type MetricsSummary,
  metricsSummaryCacheKey,
} from './summary';

/**
 * Leituras das telas de relatórios (`Agency\ReportController::index`,
 * `Portal\ReportController` e `Reports\MetricsDashboard` do Laravel; ARQUITETURA, seção 27).
 *
 * - Agência (`/painel/relatorios`): `reports.view`; cliente pelo `?cliente=` (padrão: o primeiro
 *   por nome; alheio → 403 pela policy; inexistente/malformado → 404; nenhum cliente → volta
 *   para Clientes com o erro do Laravel).
 * - Portal (`/portal/relatorios`): `reports.view`; a união dos clientes do usuário com seletor
 *   (padrão: o primeiro vínculo, o mesmo do cabeçalho); sem vínculo, o estado vazio. Nada
 *   técnico: sem CSV, sem horário UTC da coleta.
 * - Período pelo `?periodo=` (7, 30, 90, mes; o resto vale 30), no fuso do cliente.
 *
 * O resumo vem do cache de 5 min (`cachedMetricsSummary`), como o `Cache::remember` do Laravel.
 */

export interface ReportsDeps {
  now?: Date;
  logger?: Logger;
}

type DashboardClient = Pick<ClientRow, 'id' | 'ulid' | 'name' | 'timezone' | 'brandColors'>;

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** 'AAAA-MM-DD' → 'dd/mm/aaaa' (o dia das métricas, que é o dia UTC). */
function metricDayLabel(day: string): string {
  const [year, month, date] = day.split('-');
  return `${date}/${month}/${year}`;
}

function chartOf(
  summary: MetricsSummary,
  key: 'reach' | 'followers',
  color: string,
  lastDay: string | null,
): MetricsChartView {
  // Portal: a série termina no dia de hoje do cliente; o dia UTC seguinte, que ainda não chegou
  // para ele, não aparece como "indisponível" (METRICAS-185).
  const daily = lastDay === null ? summary.daily : seriesUpTo(summary.daily, lastDay);
  const endDay = daily.at(-1)?.date ?? summary.toDay;
  const values = daily.map((point) => point[key]);
  const reach = key === 'reach';
  return {
    title: reach ? 'Alcance por dia' : 'Seguidores',
    label: reach ? 'Alcance por dia' : 'Seguidores por dia',
    color: chartLineColors(color),
    segments: polyline(values),
    emptyText: reach ? METRICS_MESSAGES.reachChartEmpty : METRICS_MESSAGES.followersChartEmpty,
    // Alcance: os dias (UTC) da série, não o `from`/`to` no fuso do cliente (METRICAS-185);
    // seguidores: o número no início e no fim (METRICAS-134).
    startLabel: reach
      ? metricDayLabel(summary.fromDay)
      : formatMetricNumber(summary.followersStart),
    endLabel: reach ? metricDayLabel(endDay) : formatMetricNumber(summary.followersEnd),
    valueLabel: reach ? 'Alcance' : 'Seguidores',
    points: daily.map((point) => ({
      day: metricDayLabel(point.date),
      value: formatMetricNumber(point[key]),
    })),
  };
}

/** Cor de linha do gráfico de seguidores (`#059669` no Laravel). */
const FOLLOWERS_COLOR = '#059669';

async function buildDashboard(
  ctx: RequestContext,
  mode: 'agency' | 'portal',
  client: DashboardClient,
  period: MetricsPeriod,
  options: { selectorVisible: boolean },
  deps: ReportsDeps,
): Promise<MetricsDashboardView> {
  const now = deps.now ?? new Date();
  const log = deps.logger ?? defaultLogger;
  const timeZone = displayTimezone(client.timezone);
  const range = dashboardRange(period, now, timeZone);
  const summary = await cachedMetricsSummary(
    metricsSummaryCacheKey(client.id, period, range.to),
    () => computeMetricsSummary(ctx, client.id, range.from, range.to, undefined, { timeZone }),
    log,
  );
  const lastDay = mode === 'portal' ? localDay(now, timeZone) : null;
  const branding = await getShellBranding();
  const primary = resolvePrimaryColor(client.brandColors?.primary, branding.primaryColor);
  const delta = followersDelta(summary.followersStart, summary.followersEnd);
  const reachChange = reachChangePercent(summary.reach, summary.previousReach);
  const engagementChange = engagementChangePoints(
    summary.engagementRate,
    summary.previousEngagementRate,
  );
  const route = mode === 'agency' ? REPORT_ROUTES.agency : REPORT_ROUTES.portal;
  const clientParam = mode === 'agency' || options.selectorVisible ? client.ulid : null;

  return {
    mode,
    clientUlid: client.ulid,
    clientName: client.name,
    period,
    periods: METRICS_PERIODS.map((item) => ({
      value: item.value,
      label: item.label,
      href: route({ cliente: clientParam, periodo: item.value }),
      current: item.value === period,
    })),
    rangeLabel: rangeLabel(range, timeZone),
    timezoneLabel: mode === 'agency' ? `fuso ${timeZone}` : timezoneLabel(timeZone),
    csvHref:
      mode === 'agency'
        ? REPORT_ROUTES.csv(client.ulid, csvParamsFor(period, now, timeZone))
        : null,
    daysNote: mode === 'agency' ? METRICS_MESSAGES.daysNote : null,
    hasAnyData: summary.hasAnyData,
    stats: [
      {
        label: 'Seguidores',
        value: summary.followersEnd === null ? null : formatMetricNumber(summary.followersEnd),
        hint: followersHint(delta),
        tone: followersTone(delta),
      },
      {
        label: 'Alcance',
        value: summary.reach === null ? null : formatMetricNumber(summary.reach),
        hint: reachHint(reachChange),
        tone: reachTone(reachChange),
      },
      {
        label: 'Impressões',
        value: summary.impressions === null ? null : formatMetricNumber(summary.impressions),
        hint: METRICS_MESSAGES.impressionsHint,
        tone: 'default',
      },
      {
        label: 'Engajamento médio',
        value: summary.engagementRate === null ? null : formatMetricPercent(summary.engagementRate),
        hint: engagementHint(summary.postsMeasured, summary.postsPublished, engagementChange),
        tone: 'default',
      },
    ],
    reachChart: chartOf(summary, 'reach', primary, lastDay),
    followersChart: chartOf(summary, 'followers', FOLLOWERS_COLOR, lastDay),
    topPosts: summary.topPosts.map((post) => ({
      key: post.ulid,
      caption: topPostCaption(post.caption),
      meta: `${formatIn(new Date(post.publishedAt), 'dd/MM/yyyy', timeZone)} · ${PostType.label(post.type)}`,
      permalink: safePermalink(post.permalink),
      thumbUrl: post.thumbUrl,
      thumbAlt: post.thumbAlt ?? '',
      reach: formatMetricNumber(post.reach),
      engagement: formatMetricPercent(post.engagementRate),
    })),
    months: summary.months.map((month) => ({
      month: month.month,
      label: month.label,
      posts: month.posts,
      reach: formatMetricNumber(month.reach),
      followers: formatMetricNumber(month.followers),
      engagement: formatMetricPercent(month.engagement),
    })),
  };
}

export type AgencyReportsResult = AgencyReportsPage | { kind: 'no-client' };

/** `/painel/relatorios` (`Agency\ReportController::index` + o painel em modo agência). */
export async function getAgencyReports(
  ctx: RequestContext,
  query: PageQuery,
  deps: ReportsDeps = {},
): Promise<AgencyReportsResult> {
  assertCan(ctx, reportPolicy, 'viewAny');
  const selection = await resolveClientSelection(ctx, firstValue(query.cliente), 'required');
  if (selection.selected === null) {
    return { kind: 'no-client' };
  }
  const client = await findClientByUlid(selection.selected.ulid);
  assertCan(ctx, clientPolicy, 'view', client);
  const dashboard = await buildDashboard(
    ctx,
    'agency',
    client,
    parseMetricsPeriod(query.periodo),
    { selectorVisible: true },
    deps,
  );
  const pdfs = await agencyReportsSection(ctx, client, deps.now ?? new Date());
  return { kind: 'page', clientOptions: selection.options, dashboard, pdfs };
}

/** Primeiro vínculo do usuário do cliente (o do cabeçalho do portal), sem os arquivados. */
async function firstLinkedClient(ctx: RequestContext): Promise<ClientRow | null> {
  const firstId = ctx.accessibleClientIds === 'all' ? undefined : ctx.accessibleClientIds[0];
  if (firstId === undefined) {
    return null;
  }
  const [row] = await getDb()
    .select()
    .from(clients)
    .where(and(tenantScope(ctx, clients.id), eq(clients.id, firstId), isNull(clients.deletedAt)))
    .limit(1);
  return row ?? null;
}

/**
 * `/portal/relatorios`: o painel enxuto do cliente escolhido entre os do usuário (a união,
 * APROVACAO-068/211, TELAS-420). `?cliente=` de um cliente que existe e não é dele → 403 pela
 * policy; inexistente, malformado ou arquivado → 404. Sem vínculo: `dashboard` nulo.
 */
export async function getPortalReportsPage(
  ctx: RequestContext,
  query: PageQuery,
  deps: ReportsDeps = {},
): Promise<PortalReportsPage> {
  assertCan(ctx, reportPolicy, 'viewAny');
  const options = await listClientOptions(ctx);
  const requested = firstValue(query.cliente);
  let client: ClientRow | null;
  if (requested !== undefined && requested.trim() !== '') {
    client = await findClientByUlid(requested);
    assertCan(ctx, clientPolicy, 'view', client);
  } else {
    client = await firstLinkedClient(ctx);
  }
  if (client === null) {
    return { dashboard: null, clientOptions: options, pdfs: null };
  }
  assertCan(ctx, clientPolicy, 'view', client);
  const dashboard = await buildDashboard(
    ctx,
    'portal',
    client,
    parseMetricsPeriod(query.periodo),
    { selectorVisible: options.length > 1 },
    deps,
  );
  const pdfs = await portalReportsSection(ctx, client, deps.now ?? new Date());
  return { dashboard, clientOptions: options, pdfs };
}

/** Relatórios da agência uma vez por requisição (página e `generateMetadata`, B-26). */
export const loadAgencyReports = memoizePerRequestByQuery((ctx, query) =>
  getAgencyReports(ctx, query),
);

/** Relatórios do portal uma vez por requisição (página e `generateMetadata`, B-26). */
export const loadPortalReportsPage = memoizePerRequestByQuery((ctx, query) =>
  getPortalReportsPage(ctx, query),
);
