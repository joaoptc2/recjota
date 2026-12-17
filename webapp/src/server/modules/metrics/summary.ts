import 'server-only';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, max, sum } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  mediaAssets,
  metricsAccountDaily,
  metricsPost,
  postMedia,
  posts,
  socialAccounts,
} from '@/server/db/schema';
import { deleteRedisKeys, escapeRedisGlob } from '@/server/jobs/purge';
import { getRedis, whenRedisReady, withTimeout } from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import type { Logger } from '@/server/lib/logger';
import { toMediaAssetView } from '@/server/modules/media/queries';
import { PostStatus, type PostType } from '@/shared/enums';
import {
  averageEngagement,
  type DailyPoint,
  type DailyRow,
  dailySeries,
  followersAtEdge,
  lastDayOfMonth,
  lastSixMonths,
  localMonthOf,
  localMonthWindow,
  previousDayWindow,
  previousUtcDayRange,
  shortMonthLabel,
  sortTopPosts,
  sumOrNull,
  type UtcDayRange,
  utcDayRange,
} from '@/shared/rules/metrics';
import { accountHandle } from '@/shared/rules/posts';

/**
 * Resumo do período de um cliente (`MetricsSummary::forClient` e `MetricsPeriodSummary`,
 * METRICAS-030 a METRICAS-046; ARQUITETURA, seção 27). Só lê o banco — nada aqui fala com a
 * API. É o mesmo resumo para o painel da agência, o portal, o CSV e (no passo D2) o PDF.
 *
 * - O período vira dias UTC inteiros (o dia das métricas é o dia UTC, como no Laravel).
 * - Contas consideradas: **todas** as do cliente, inclusive as desconectadas (soft delete) e de
 *   qualquer status (METRICAS-031, METRICAS-195).
 * - Soma de métrica nula quando nenhum dia a informou; seguidores pela ponta (primeiro e último
 *   dia com dado; sem nenhum no período, o último dia conhecido antes, METRICAS-035/203).
 * - Posts: publicados no período, não excluídos, com a coleta mais recente; "medidos" = com
 *   coleta (mesmo com taxa nula, METRICAS-199).
 * - Período anterior de mesma duração; 6 meses que terminam no mês UTC do fim.
 *
 * Toda consulta passa pelo `tenantScope` do contexto de quem pede e filtra o cliente
 * explicitamente (a autorização acontece antes, na entrada: página, CSV ou job).
 */

export interface SummaryTopPost {
  ulid: string;
  caption: string | null;
  type: PostType;
  /** ISO 8601 (UTC). */
  publishedAt: string;
  permalink: string | null;
  /** "@usuário" da conta, ou `null` com a conta desconectada (METRICAS-264). */
  accountHandle: string | null;
  /** Miniatura da primeira mídia (rota autenticada), `null` sem mídia ou com ela excluída. */
  thumbUrl: string | null;
  /** `post_media.alt_text`, senão o nome do arquivo (METRICAS-263). */
  thumbAlt: string | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  saves: number | null;
  shares: number | null;
  engagementRate: number | null;
}

export interface SummaryMonth {
  /** 'AAAA-MM'. */
  month: string;
  /** "Set/2026". */
  label: string;
  posts: number;
  reach: number | null;
  followers: number | null;
  engagement: number | null;
}

/** O resumo, em JSON puro (vai para o cache do Redis e para o PDF do passo D2). */
export interface MetricsSummary {
  /** 00:00:00.000 UTC do primeiro dia (ISO). */
  from: string;
  /** 23:59:59.999 UTC do último dia (ISO). */
  to: string;
  fromDay: string;
  toDay: string;
  followersStart: number | null;
  followersEnd: number | null;
  reach: number | null;
  impressions: number | null;
  profileViews: number | null;
  websiteClicks: number | null;
  postsPublished: number;
  postsMeasured: number;
  engagementRate: number | null;
  previousReach: number | null;
  previousEngagementRate: number | null;
  topPosts: SummaryTopPost[];
  daily: DailyPoint[];
  months: SummaryMonth[];
  hasAnyData: boolean;
}

interface FullDailyRow extends DailyRow {
  impressions: number | null;
  profileViews: number | null;
  websiteClicks: number | null;
}

interface PeriodPost {
  id: number;
  ulid: string;
  caption: string | null;
  type: PostType;
  publishedAt: Date;
  permalink: string | null;
  username: string | null;
  displayName: string | null;
  accountId: number | null;
  metric: LatestMetric | null;
}

interface LatestMetric {
  reach: number | null;
  likes: number | null;
  comments: number | null;
  saves: number | null;
  shares: number | null;
  engagementRate: number | null;
}

async function clientAccountIds(
  ctx: RequestContext,
  clientId: number,
  db: DbOrTx,
): Promise<number[]> {
  const rows = await db
    .select({ id: socialAccounts.id })
    .from(socialAccounts)
    .where(and(tenantScope(ctx, socialAccounts.clientId), eq(socialAccounts.clientId, clientId)));
  return rows.map((row) => row.id);
}

async function dailyRowsBetween(
  accountIds: readonly number[],
  fromDay: string,
  toDay: string,
  db: DbOrTx,
): Promise<FullDailyRow[]> {
  if (accountIds.length === 0) {
    return [];
  }
  return db
    .select({
      date: metricsAccountDaily.date,
      followers: metricsAccountDaily.followers,
      reach: metricsAccountDaily.reach,
      impressions: metricsAccountDaily.impressions,
      profileViews: metricsAccountDaily.profileViews,
      websiteClicks: metricsAccountDaily.websiteClicks,
    })
    .from(metricsAccountDaily)
    .where(
      and(
        inArray(metricsAccountDaily.socialAccountId, [...accountIds]),
        gte(metricsAccountDaily.date, fromDay),
        lte(metricsAccountDaily.date, toDay),
      ),
    )
    .orderBy(asc(metricsAccountDaily.date), asc(metricsAccountDaily.socialAccountId));
}

/** A coleta mais recente de cada post (`latestMetric`, METRICAS-010). */
export async function latestMetricsOf(
  postIds: readonly number[],
  db: DbOrTx = getDb(),
): Promise<Map<number, LatestMetric>> {
  const map = new Map<number, LatestMetric>();
  if (postIds.length === 0) {
    return map;
  }
  const rows = await db
    .selectDistinctOn([metricsPost.postId], {
      postId: metricsPost.postId,
      reach: metricsPost.reach,
      likes: metricsPost.likes,
      comments: metricsPost.comments,
      saves: metricsPost.saves,
      shares: metricsPost.shares,
      engagementRate: metricsPost.engagementRate,
    })
    .from(metricsPost)
    .where(inArray(metricsPost.postId, [...postIds]))
    .orderBy(metricsPost.postId, desc(metricsPost.collectedAt), desc(metricsPost.id));
  for (const { postId, ...metric } of rows) {
    map.set(postId, metric);
  }
  return map;
}

/** Posts publicados do cliente com `published_at` entre `from` e `to`, do mais recente ao mais antigo. */
async function publishedPostsBetween(
  ctx: RequestContext,
  clientId: number,
  from: Date,
  to: Date,
  db: DbOrTx,
): Promise<PeriodPost[]> {
  const rows = await db
    .select({
      id: posts.id,
      ulid: posts.ulid,
      caption: posts.caption,
      type: posts.type,
      publishedAt: posts.publishedAt,
      permalink: posts.externalPermalink,
      accountId: socialAccounts.id,
      username: socialAccounts.username,
      displayName: socialAccounts.displayName,
    })
    .from(posts)
    // A conta desconectada (soft delete) não dá nome ao post, como a relação do Laravel.
    .leftJoin(
      socialAccounts,
      and(eq(socialAccounts.id, posts.socialAccountId), isNull(socialAccounts.deletedAt)),
    )
    .where(
      and(
        tenantScope(ctx, posts.clientId),
        eq(posts.clientId, clientId),
        eq(posts.status, PostStatus.Published),
        gte(posts.publishedAt, from),
        lte(posts.publishedAt, to),
        isNull(posts.deletedAt),
      ),
    )
    .orderBy(desc(posts.publishedAt), desc(posts.id));
  const metrics = await latestMetricsOf(
    rows.map((row) => row.id),
    db,
  );
  return rows.map((row) => ({
    ...row,
    publishedAt: row.publishedAt ?? from,
    metric: metrics.get(row.id) ?? null,
  }));
}

/** Último dia com seguidores até `edgeDay` (inclusive), somando as contas daquele dia; nulo sem nenhum. */
async function followersUpTo(
  accountIds: readonly number[],
  edgeDay: string,
  db: DbOrTx,
): Promise<number | null> {
  if (accountIds.length === 0) {
    return null;
  }
  const ids = [...accountIds];
  const [last] = await db
    .select({ day: max(metricsAccountDaily.date) })
    .from(metricsAccountDaily)
    .where(
      and(
        inArray(metricsAccountDaily.socialAccountId, ids),
        isNotNull(metricsAccountDaily.followers),
        lte(metricsAccountDaily.date, edgeDay),
      ),
    );
  if (last?.day === null || last?.day === undefined) {
    return null;
  }
  const [total] = await db
    .select({ value: sum(metricsAccountDaily.followers) })
    .from(metricsAccountDaily)
    .where(
      and(
        inArray(metricsAccountDaily.socialAccountId, ids),
        eq(metricsAccountDaily.date, last.day),
      ),
    );
  return Number(total?.value ?? 0);
}

function measured(list: readonly PeriodPost[]): PeriodPost[] {
  return list.filter((post) => post.metric !== null);
}

function engagementOf(list: readonly PeriodPost[]): number | null {
  return averageEngagement(measured(list).map((post) => post.metric?.engagementRate ?? null));
}

/** Primeira mídia (por `position`) dos posts: miniatura e texto alternativo (METRICAS-263). */
async function firstMediaOf(
  postIds: readonly number[],
  db: DbOrTx,
): Promise<Map<number, { thumbUrl: string | null; alt: string }>> {
  const map = new Map<number, { thumbUrl: string | null; alt: string }>();
  if (postIds.length === 0) {
    return map;
  }
  const rows = await db
    .select({ postId: postMedia.postId, altText: postMedia.altText, asset: mediaAssets })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(inArray(postMedia.postId, [...postIds]))
    .orderBy(asc(postMedia.postId), asc(postMedia.position), asc(postMedia.id));
  for (const row of rows) {
    if (map.has(row.postId)) {
      continue;
    }
    // Mídia excluída (soft delete) não carrega: fica só o quadrado cinza.
    const view = row.asset.deletedAt === null ? toMediaAssetView(row.asset) : null;
    map.set(row.postId, {
      thumbUrl: view?.thumbUrl ?? null,
      alt: row.altText ?? row.asset.filename,
    });
  }
  return map;
}

function monthComparison(
  months: readonly string[],
  rows: readonly FullDailyRow[],
  monthPosts: readonly PeriodPost[],
  timeZone: string,
): SummaryMonth[] {
  return months.map((month) => {
    const lines = rows.filter((row) => row.date.startsWith(month));
    // O mês do post é o do calendário do cliente (METRICAS-191, METRICAS-229).
    const inMonth = monthPosts.filter((post) => localMonthOf(post.publishedAt, timeZone) === month);
    const lastDay = lines
      .filter((row) => row.followers !== null)
      .map((row) => row.date)
      .sort()
      .at(-1);
    return {
      month,
      label: shortMonthLabel(month),
      posts: inMonth.length,
      reach: sumOrNull(lines.map((row) => row.reach)),
      followers:
        lastDay === undefined
          ? null
          : lines
              .filter((row) => row.date === lastDay)
              .reduce((total, row) => total + (row.followers ?? 0), 0),
      engagement: engagementOf(inMonth),
    };
  });
}

export interface SummaryOptions {
  /**
   * Fuso do cliente (padrão UTC): o "Mês a mês" são os 6 meses do calendário do cliente que
   * terminam no mês de `to`, com cada post no mês local da publicação (METRICAS-229, decisão do
   * mês, ARQUITETURA §28).
   */
  timeZone?: string;
  /**
   * Janela já pronta (dias e instantes) em vez de ampliar `from`/`to` para dias UTC inteiros: o
   * mês de calendário do cliente (`localMonthWindow`) do PDF e do `mes` do CSV. O período
   * anterior é a janela de mesma quantidade de dias antes dela, no mesmo fuso.
   */
  window?: UtcDayRange;
}

/**
 * O resumo do cliente entre `from` e `to` (qualquer instante; sem `options.window`, o período
 * vira dias UTC inteiros, como no Laravel). `ctx` é o de quem pede (o `tenantScope` das
 * consultas); a autorização do cliente vem antes, de quem chama.
 */
export async function computeMetricsSummary(
  ctx: RequestContext,
  clientId: number,
  from: Date,
  to: Date,
  db: DbOrTx = getDb(),
  options: SummaryOptions = {},
): Promise<MetricsSummary> {
  const timeZone = options.timeZone ?? 'UTC';
  const range: UtcDayRange = options.window ?? utcDayRange(from, to);
  const previous =
    options.window === undefined
      ? previousUtcDayRange(range)
      : previousDayWindow(options.window, timeZone);
  const months = lastSixMonths(`${localMonthOf(to, timeZone)}-01`);
  const firstMonth = months[0] ?? localMonthOf(to, timeZone);
  const lastMonth = months[months.length - 1] ?? firstMonth;
  const monthsFrom = `${firstMonth}-01`;
  const monthsTo = lastDayOfMonth(lastMonth);
  const monthsWindow = {
    from: localMonthWindow(firstMonth, timeZone).from,
    to: localMonthWindow(lastMonth, timeZone).to,
  };

  const accountIds = await clientAccountIds(ctx, clientId, db);
  const [daily, previousDaily, monthDaily, periodPosts, previousPosts, monthPosts] =
    await Promise.all([
      dailyRowsBetween(accountIds, range.fromDay, range.toDay, db),
      dailyRowsBetween(accountIds, previous.fromDay, previous.toDay, db),
      dailyRowsBetween(accountIds, monthsFrom, monthsTo, db),
      publishedPostsBetween(ctx, clientId, range.from, range.to, db),
      publishedPostsBetween(ctx, clientId, previous.from, previous.to, db),
      publishedPostsBetween(ctx, clientId, monthsWindow.from, monthsWindow.to, db),
    ]);

  const followersStart =
    followersAtEdge(daily, true) ?? (await followersUpTo(accountIds, range.fromDay, db));
  const followersEnd =
    followersAtEdge(daily, false) ?? (await followersUpTo(accountIds, range.toDay, db));

  const measuredPosts = measured(periodPosts);
  const top = sortTopPosts(
    measuredPosts.map((post) => ({
      post,
      engagementRate: post.metric?.engagementRate ?? null,
      reach: post.metric?.reach ?? null,
    })),
  ).map((entry) => entry.post);
  const media = await firstMediaOf(
    top.map((post) => post.id),
    db,
  );

  return {
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    fromDay: range.fromDay,
    toDay: range.toDay,
    followersStart,
    followersEnd,
    reach: sumOrNull(daily.map((row) => row.reach)),
    impressions: sumOrNull(daily.map((row) => row.impressions)),
    profileViews: sumOrNull(daily.map((row) => row.profileViews)),
    websiteClicks: sumOrNull(daily.map((row) => row.websiteClicks)),
    postsPublished: periodPosts.length,
    postsMeasured: measuredPosts.length,
    engagementRate: engagementOf(periodPosts),
    previousReach: sumOrNull(previousDaily.map((row) => row.reach)),
    previousEngagementRate: engagementOf(previousPosts),
    topPosts: top.map((post) => ({
      ulid: post.ulid,
      caption: post.caption,
      type: post.type,
      publishedAt: post.publishedAt.toISOString(),
      permalink: post.permalink,
      accountHandle: post.accountId === null ? null : accountHandle(post),
      thumbUrl: media.get(post.id)?.thumbUrl ?? null,
      thumbAlt: media.get(post.id)?.alt ?? null,
      reach: post.metric?.reach ?? null,
      likes: post.metric?.likes ?? null,
      comments: post.metric?.comments ?? null,
      saves: post.metric?.saves ?? null,
      shares: post.metric?.shares ?? null,
      engagementRate: post.metric?.engagementRate ?? null,
    })),
    daily: dailySeries(daily, range.fromDay, range.toDay),
    months: monthComparison(months, monthDaily, monthPosts, timeZone),
    hasAnyData: daily.length > 0 || measuredPosts.length > 0,
  };
}

/**
 * `hasCollectedAnything` do Laravel (METRICAS-046): existe linha diária de alguma conta do
 * cliente ou coleta de algum post dele. Nenhuma tela usa hoje, como lá.
 */
export async function hasCollectedAnything(
  ctx: RequestContext,
  clientId: number,
  db: DbOrTx = getDb(),
): Promise<boolean> {
  const accountIds = await clientAccountIds(ctx, clientId, db);
  if (accountIds.length > 0) {
    const [daily] = await db
      .select({ id: metricsAccountDaily.id })
      .from(metricsAccountDaily)
      .where(inArray(metricsAccountDaily.socialAccountId, accountIds))
      .limit(1);
    if (daily !== undefined) {
      return true;
    }
  }
  const [post] = await db
    .select({ id: metricsPost.id })
    .from(metricsPost)
    .innerJoin(posts, eq(posts.id, metricsPost.postId))
    .where(and(tenantScope(ctx, posts.clientId), eq(posts.clientId, clientId)))
    .limit(1);
  return post !== undefined;
}

// ---------------------------------------------------------------------------
// Cache de 5 min (METRICAS-065, METRICAS-218)

/** TTL do resumo no Redis (o `CACHE_SECONDS` do Laravel). */
export const METRICS_SUMMARY_CACHE_SECONDS = 300;

/** `{REDIS_PREFIX}:metrics-summary:{client_id}:{periodo}:{dia UTC do fim}`. */
export function metricsSummaryCacheKey(clientId: number, period: string, to: Date): string {
  return `${getEnv().REDIS_PREFIX}:metrics-summary:${clientId}:${period}:${to.toISOString().slice(0, 10)}`;
}

/**
 * Apaga o resumo guardado de todos os períodos do cliente (`metrics-summary:{client_id}:*`): a
 * exclusão definitiva (LGPD) o chama, porque o resumo leva a legenda dos melhores posts (revisão
 * E6, rodada 1, LGPD-RESTO-CACHE; ARQUITETURA §30). Devolve quantas chaves saíram; Redis fora lança.
 */
export async function forgetClientMetricsSummaries(clientId: number): Promise<number> {
  return deleteRedisKeys(
    `${escapeRedisGlob(getEnv().REDIS_PREFIX)}:metrics-summary:${Math.trunc(clientId)}:*`,
  );
}

/**
 * O resumo do cache (5 min) ou calculado e guardado. O cache não é invalidado por coleta nova,
 * como no Laravel (o painel pode mostrar números de até 5 min atrás). Com o Redis fora do ar,
 * calcula direto (aviso no log): o painel nunca deixa de abrir por causa do cache.
 */
export async function cachedMetricsSummary(
  key: string,
  compute: () => Promise<MetricsSummary>,
  logger: Logger,
): Promise<MetricsSummary> {
  const redis = getRedis();
  try {
    await whenRedisReady(redis, 500);
    const cached = await withTimeout(redis.get(key), 1_000);
    if (cached !== null) {
      return JSON.parse(cached) as MetricsSummary;
    }
  } catch (error) {
    logger.warn({ err: error }, 'Cache do resumo de métricas indisponível; calculando direto.');
    return compute();
  }
  const summary = await compute();
  try {
    await withTimeout(
      redis.set(key, JSON.stringify(summary), 'EX', METRICS_SUMMARY_CACHE_SECONDS),
      1_000,
    );
  } catch (error) {
    logger.warn({ err: error }, 'Não foi possível guardar o resumo de métricas no cache.');
  }
  return summary;
}
