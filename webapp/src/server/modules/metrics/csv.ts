import 'server-only';
import { and, asc, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy, reportPolicy } from '@/server/authz/policies';
import { assertCan, isAgency } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { metricsAccountDaily, posts, socialAccounts } from '@/server/db/schema';
import { ForbiddenError } from '@/server/lib/errors';
import { displayTimezone, findClientByUlid } from '@/server/modules/clients/queries';
import { slugify } from '@/server/modules/media/rules';
import { PostStatus } from '@/shared/enums';
import { formatDateTimeIn } from '@/shared/rules/datetime';
import {
  type CsvAccountRow,
  type CsvPostRow,
  csvFilename,
  csvRange,
  localMonthWindow,
  metricsCsv,
  parseCsvQuery,
  utcDayRange,
} from '@/shared/rules/metrics';
import { accountHandle } from '@/shared/rules/posts';
import { latestMetricsOf } from './summary';

/**
 * "Exportar CSV" (`Agency\ReportController::export` + `CsvExporter::forClient`, METRICAS-057 a
 * METRICAS-062, METRICAS-070, METRICAS-152; ARQUITETURA, seção 27). Só a agência exporta (o
 * middleware `agency` do Laravel; o CSV é dado técnico que o portal nunca vê): usuário do cliente
 * leva 403 aqui mesmo, antes de qualquer leitura, seja qual for a entrada que chamou. Depois
 * autoriza `view` do cliente e `viewAny` de Report, nessa ordem (cliente alheio → 403;
 * inexistente → 404); o período vem de `dias`/`mes` no fuso do cliente e vira dias UTC
 * inteiros. Duas seções: um dia por conta (todas as contas do cliente, inclusive desconectadas)
 * e os posts publicados no período com a coleta mais recente. Célula vazia = indisponível. Nada
 * de token ou dado técnico no arquivo.
 */

export interface MetricsCsvFile {
  filename: string;
  /** Texto do CSV, já com o BOM. */
  content: string;
}

export async function exportMetricsCsv(
  ctx: RequestContext,
  input: { clientUlid: string; query: { dias?: unknown; mes?: unknown } },
  deps: { now?: Date } = {},
): Promise<MetricsCsvFile> {
  if (!isAgency(ctx)) {
    throw new ForbiddenError();
  }
  const client = await findClientByUlid(input.clientUlid);
  assertCan(ctx, clientPolicy, 'view', client);
  assertCan(ctx, reportPolicy, 'viewAny');
  const timeZone = displayTimezone(client.timezone);
  const query = parseCsvQuery(input.query);
  // `mes`: o mês do calendário do cliente (dias 1 ao último e posts pelas bordas locais, o mesmo
  // critério do PDF; ARQUITETURA §28). `dias`: os dias UTC inteiros do intervalo, como no Laravel.
  const range = csvRange(query, deps.now ?? new Date(), timeZone);
  const days =
    query.month === null
      ? utcDayRange(range.from, range.to)
      : localMonthWindow(query.month, timeZone);
  const db = getDb();

  // Todas as contas do cliente, inclusive as desconectadas (`withoutGlobalScopes`): o "@usuário"
  // das linhas antigas continua aparecendo.
  const accounts = await db
    .select({
      id: socialAccounts.id,
      username: socialAccounts.username,
      displayName: socialAccounts.displayName,
    })
    .from(socialAccounts)
    .where(and(tenantScope(ctx, socialAccounts.clientId), eq(socialAccounts.clientId, client.id)));
  const handles = new Map(accounts.map((account) => [account.id, accountHandle(account)]));

  const dailyRows =
    accounts.length === 0
      ? []
      : await db
          .select({
            date: metricsAccountDaily.date,
            socialAccountId: metricsAccountDaily.socialAccountId,
            followers: metricsAccountDaily.followers,
            reach: metricsAccountDaily.reach,
            impressions: metricsAccountDaily.impressions,
            profileViews: metricsAccountDaily.profileViews,
            websiteClicks: metricsAccountDaily.websiteClicks,
          })
          .from(metricsAccountDaily)
          .where(
            and(
              inArray(
                metricsAccountDaily.socialAccountId,
                accounts.map((account) => account.id),
              ),
              gte(metricsAccountDaily.date, days.fromDay),
              lte(metricsAccountDaily.date, days.toDay),
            ),
          )
          .orderBy(asc(metricsAccountDaily.date), asc(metricsAccountDaily.socialAccountId));
  const accountRows: CsvAccountRow[] = dailyRows.map((row) => ({
    date: row.date,
    account: handles.get(row.socialAccountId) ?? 'conta removida',
    followers: row.followers,
    reach: row.reach,
    impressions: row.impressions,
    profileViews: row.profileViews,
    websiteClicks: row.websiteClicks,
  }));

  const postList = await db
    .select({
      id: posts.id,
      publishedAt: posts.publishedAt,
      type: posts.type,
      caption: posts.caption,
      permalink: posts.externalPermalink,
      accountId: socialAccounts.id,
      username: socialAccounts.username,
      displayName: socialAccounts.displayName,
    })
    .from(posts)
    // A conta desconectada não dá nome ao post (a relação do Laravel tira o soft delete).
    .leftJoin(
      socialAccounts,
      and(eq(socialAccounts.id, posts.socialAccountId), isNull(socialAccounts.deletedAt)),
    )
    .where(
      and(
        tenantScope(ctx, posts.clientId),
        eq(posts.clientId, client.id),
        eq(posts.status, PostStatus.Published),
        gte(posts.publishedAt, days.from),
        lte(posts.publishedAt, days.to),
        isNull(posts.deletedAt),
      ),
    )
    .orderBy(asc(posts.publishedAt), asc(posts.id));
  const metrics = await latestMetricsOf(
    postList.map((post) => post.id),
    db,
  );
  const postRows: CsvPostRow[] = postList.map((post) => {
    const metric = metrics.get(post.id);
    return {
      publishedAt: formatDateTimeIn(post.publishedAt, timeZone),
      account: post.accountId === null ? null : accountHandle(post),
      type: post.type,
      caption: post.caption,
      permalink: post.permalink,
      reach: metric?.reach ?? null,
      likes: metric?.likes ?? null,
      comments: metric?.comments ?? null,
      saves: metric?.saves ?? null,
      shares: metric?.shares ?? null,
      engagementRate: metric?.engagementRate ?? null,
    };
  });

  return {
    filename: csvFilename(slugify(client.name), days),
    content: metricsCsv(accountRows, postRows),
  };
}
