import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { mediaAssets, socialAccounts } from '@/server/db/schema';
import { getRedis } from '@/server/jobs/queues';
import {
  cachedMetricsSummary,
  computeMetricsSummary,
  hasCollectedAnything,
  METRICS_SUMMARY_CACHE_SECONDS,
  type MetricsSummary,
  metricsSummaryCacheKey,
} from '@/server/modules/metrics/summary';
import { RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachMediaToPost,
  createAccountMetricDaily,
  createClient,
  createMediaAsset,
  createPost,
  createPostMetric,
  createSocialAccount,
  createUser,
} from '../../helpers/factories';
import { captureLogger } from '../../helpers/log-capture';

/**
 * Resumo do período (`MetricsSummary::forClient`, METRICAS-030 a METRICAS-046) contra o banco
 * real, com o relógio fixo em 22/09/2026 15:00 UTC (o `travelTo` do ReportsTest) — nada depende
 * da data do dia — e o cache de 5 min no Redis (METRICAS-065).
 */

const NOW = new Date('2026-09-22T15:00:00.000Z');
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);
const dayKey = (date: Date) => date.toISOString().slice(0, 10);
const startOfUtcDay = (date: Date) => new Date(`${dayKey(date)}T00:00:00.000Z`);

/** O cenário do ReportsTest: Padaria Central (São Paulo), uma conta e um gestor. */
async function scenario() {
  const client = await createClient({
    name: 'Padaria Central',
    timezone: 'America/Sao_Paulo',
    brandColors: { primary: '#B45309' },
  });
  const account = await createSocialAccount({ clientId: client.id, username: 'padaria_central' });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
  return { client, account, gestor, ctx: await contextFor(gestor) };
}

type Scenario = Awaited<ReturnType<typeof scenario>>;

/** `seedMetrics` do ReportsTest: 30 dias com dois buracos e três posts medidos (um sem alcance). */
async function seedMetrics(s: Scenario) {
  for (let i = 29; i >= 1; i -= 1) {
    if (i === 10 || i === 11) {
      continue; // dias sem coleta
    }
    await createAccountMetricDaily(s.account, {
      date: dayKey(daysAgo(i)),
      followers: 4000 + (30 - i) * 10,
      reach: 100 + i,
      impressions: null,
      profileViews: 5,
      websiteClicks: null,
    });
  }
  const post = (caption: string, days: number) =>
    createPost({
      clientId: s.client.id,
      socialAccountId: s.account.id,
      state: 'published',
      caption,
      publishedAt: daysAgo(days),
    });
  const best = await post('Post campeão do mês', 5);
  await createPostMetric(best, {
    collectedAt: startOfUtcDay(daysAgo(4)),
    reach: 1000,
    likes: 100,
    comments: 10,
    saves: 10,
    shares: 0,
    engagementRate: 12,
  });
  await createPostMetric(best, {
    collectedAt: startOfUtcDay(daysAgo(1)),
    reach: 1500,
    likes: 150,
    comments: 15,
    saves: 15,
    shares: 0,
    engagementRate: 12,
  });
  const middle = await post('Post mediano', 8);
  await createPostMetric(middle, {
    collectedAt: startOfUtcDay(daysAgo(1)),
    reach: 800,
    likes: 20,
    comments: 2,
    saves: 2,
    shares: 0,
    engagementRate: 3,
  });
  const noReach = await post('Post sem alcance', 2);
  await createPostMetric(noReach, {
    collectedAt: startOfUtcDay(daysAgo(1)),
    reach: null,
    likes: 5,
    comments: 0,
    saves: 0,
    shares: 0,
    engagementRate: null,
  });
  await post('Post ainda sem coleta', 1);
  return { best, middle, noReach };
}

describe('resumo do período (MetricsSummary)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('agrega, soma só o que existe e ordena os melhores posts (ReportsTest::test_resumo_agrega_soma_so_o_que_existe_e_ordena_os_melhores_posts)', async () => {
    const s = await scenario();
    await seedMetrics(s);
    // Post antigo coletado dentro do período: não entra nos publicados, nos medidos, na média nem
    // nos melhores posts (METRICAS-227).
    const old = await createPost({
      clientId: s.client.id,
      socialAccountId: s.account.id,
      state: 'published',
      caption: 'Post antigo',
      publishedAt: daysAgo(60),
    });
    await createPostMetric(old, {
      collectedAt: startOfUtcDay(daysAgo(1)),
      reach: 5000,
      likes: 2500,
      comments: 0,
      saves: 0,
      shares: 0,
      engagementRate: 50,
    });

    const summary = await computeMetricsSummary(s.ctx, s.client.id, daysAgo(29), NOW);
    expect(summary.hasAnyData).toBe(true);
    expect(summary.fromDay).toBe('2026-08-24');
    expect(summary.toDay).toBe('2026-09-22');
    expect(summary.from).toBe('2026-08-24T00:00:00.000Z');
    expect(summary.to).toBe('2026-09-22T23:59:59.999Z');
    expect(summary.followersStart).toBe(4010);
    expect(summary.followersEnd).toBe(4290);
    // Nenhum dia informou impressões: indisponível, não zero.
    expect(summary.impressions).toBeNull();
    expect(summary.websiteClicks).toBeNull();
    expect(summary.profileViews).toBe(5 * 27);
    expect(summary.reach).toBe(
      Array.from({ length: 29 }, (_, k) => k + 1)
        .filter((i) => i !== 10 && i !== 11)
        .reduce((total, i) => total + 100 + i, 0),
    );
    expect(summary.postsPublished).toBe(4);
    expect(summary.postsMeasured).toBe(3);
    // Média só entre os posts com taxa: (12 + 3) / 2.
    expect(summary.engagementRate).toBe(7.5);
    expect(summary.topPosts.map((post) => post.caption)).toEqual([
      'Post campeão do mês',
      'Post mediano',
      'Post sem alcance',
    ]);
    // A coleta mais recente.
    expect(summary.topPosts[0]).toMatchObject({ reach: 1500, likes: 150, engagementRate: 12 });
    expect(summary.topPosts[0]?.accountHandle).toBe('@padaria_central');
    expect(summary.daily).toHaveLength(30);
    expect(summary.daily.find((point) => point.date === dayKey(daysAgo(10)))).toEqual({
      date: '2026-09-12',
      reach: null,
      followers: null,
    });
    expect(summary.daily.at(-1)).toEqual({ date: '2026-09-22', reach: null, followers: null });
    expect(summary.months.map((month) => month.month)).toEqual([
      '2026-04',
      '2026-05',
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
    ]);
    expect(summary.months[5]).toMatchObject({
      label: 'Set/2026',
      posts: 4,
      followers: 4290,
      engagement: 7.5,
    });
    expect(summary.months[4]).toMatchObject({ label: 'Ago/2026', posts: 0, followers: 4080 });
    expect(summary.months[0]).toEqual({
      month: '2026-04',
      label: 'Abr/2026',
      posts: 0,
      reach: null,
      followers: null,
      engagement: null,
    });
    // Sem coleta no período anterior: sem base de comparação.
    expect(summary.previousReach).toBeNull();
    expect(summary.previousEngagementRate).toBeNull();

    const empty = await computeMetricsSummary(
      s.ctx,
      s.client.id,
      new Date('2024-09-22T15:00:00Z'),
      new Date('2024-09-28T15:00:00Z'),
    );
    expect(empty.hasAnyData).toBe(false);
    expect(empty.followersEnd).toBeNull();
    expect(empty.followersStart).toBeNull();
    expect(empty.topPosts).toEqual([]);
    expect(empty.daily).toHaveLength(7);
    expect(await hasCollectedAnything(s.ctx, s.client.id)).toBe(true);
  });

  it('conta desconectada (soft delete) entra na soma; seguidores sem dado no período vêm do último dia conhecido (METRICAS-031, METRICAS-035)', async () => {
    const s = await scenario();
    const old = await createSocialAccount({
      clientId: s.client.id,
      username: 'conta_antiga',
      deletedAt: daysAgo(3),
    });
    await createAccountMetricDaily(s.account, {
      date: '2026-09-20',
      followers: 1000,
      reach: 10,
      impressions: 0,
    });
    await createAccountMetricDaily(old, {
      date: '2026-09-20',
      followers: 500,
      reach: null,
      impressions: 7,
    });
    await createAccountMetricDaily(old, { date: '2026-08-01', followers: 300, reach: 1 });

    const week = await computeMetricsSummary(s.ctx, s.client.id, daysAgo(6), NOW);
    expect(week.followersStart).toBe(1500);
    expect(week.followersEnd).toBe(1500);
    expect(week.reach).toBe(10);
    // Zero de verdade é zero: 0 + 7.
    expect(week.impressions).toBe(7);
    expect(week.daily.find((point) => point.date === '2026-09-20')).toEqual({
      date: '2026-09-20',
      reach: 10,
      followers: 1500,
    });

    // Período sem nenhuma linha de seguidores: o último dia conhecido até cada ponta.
    const gap = await computeMetricsSummary(
      s.ctx,
      s.client.id,
      new Date('2026-08-10T12:00:00Z'),
      new Date('2026-08-20T12:00:00Z'),
    );
    expect(gap.followersStart).toBe(300);
    expect(gap.followersEnd).toBe(300);
    expect(gap.hasAnyData).toBe(false);
  });

  it('período anterior de mesma duração em dias UTC: alcance somado e média das taxas dos posts publicados nele, bordas incluídas e o dia de fora ignorado (METRICAS-038, METRICAS-044, METRICAS-045, METRICAS-261)', async () => {
    const s = await scenario();
    // "30 dias" em São Paulo: 24/08 03:00 a 23/09 02:59:59 UTC → dias UTC 24/08 a 23/09 (31);
    // o anterior: 24/07 a 23/08 (31 dias).
    const from = new Date('2026-08-24T03:00:00.000Z');
    const to = new Date('2026-09-23T02:59:59.999Z');
    for (const [date, reach] of [
      ['2026-08-24', 2000],
      ['2026-09-10', 3600],
      ['2026-07-24', 1000],
      ['2026-08-23', 3750],
      ['2026-07-23', 99_999],
    ] as const) {
      await createAccountMetricDaily(s.account, { date, followers: 100, reach });
    }
    const published = async (at: string, engagementRate: number | null) => {
      const post = await createPost({
        clientId: s.client.id,
        socialAccountId: s.account.id,
        state: 'published',
        publishedAt: new Date(at),
      });
      await createPostMetric(post, {
        collectedAt: startOfUtcDay(daysAgo(1)),
        reach: 100,
        engagementRate,
      });
    };
    await published('2026-09-01T12:00:00Z', 5);
    await published('2026-09-15T12:00:00Z', 2.88);
    await published('2026-07-24T00:00:00Z', 2.5);
    await published('2026-08-23T23:59:59Z', null);
    await published('2026-07-23T23:59:59Z', 50);

    const summary = await computeMetricsSummary(s.ctx, s.client.id, from, to);
    expect(summary.reach).toBe(5600);
    expect(summary.previousReach).toBe(4750);
    expect(summary.engagementRate).toBe(3.94);
    // Só a taxa que existe entra na média do anterior (o post sem taxa e o de 23/07 ficam fora).
    expect(summary.previousEngagementRate).toBe(2.5);

    // Anterior sem nenhum dia nem post medido: nulos ("sem base de comparação"), nunca zero.
    const empty = await computeMetricsSummary(
      s.ctx,
      s.client.id,
      new Date('2026-07-01T00:00:00Z'),
      new Date('2026-07-10T23:59:59.999Z'),
    );
    expect(empty.previousReach).toBeNull();
    expect(empty.previousEngagementRate).toBeNull();
  });

  it('melhores posts: miniatura da primeira mídia por posição, texto alternativo ou nome do arquivo, mídia excluída sem miniatura e conta desconectada sem "@" (METRICAS-263, METRICAS-264)', async () => {
    const s = await scenario();
    const first = await createMediaAsset({ clientId: s.client.id, filename: 'capa.jpg' });
    const second = await createMediaAsset({ clientId: s.client.id, filename: 'segunda.jpg' });
    const withMedia = await createPost({
      clientId: s.client.id,
      socialAccountId: s.account.id,
      state: 'published',
      caption: 'Com mídia',
      publishedAt: daysAgo(2),
    });
    await attachMediaToPost(withMedia, second, { position: 1, altText: 'Pão na vitrine' });
    await attachMediaToPost(withMedia, first, { position: 0 });
    await createPostMetric(withMedia, { reach: 900, engagementRate: 9 });

    const gone = await createMediaAsset({ clientId: s.client.id, filename: 'apagada.jpg' });
    const disconnected = await createSocialAccount({ clientId: s.client.id, username: 'saiu' });
    const deletedMedia = await createPost({
      clientId: s.client.id,
      socialAccountId: disconnected.id,
      state: 'published',
      caption: 'Mídia excluída',
      publishedAt: daysAgo(3),
    });
    await attachMediaToPost(deletedMedia, gone, { position: 0, altText: 'Texto alternativo' });
    await createPostMetric(deletedMedia, { reach: 100, engagementRate: 1 });
    await getDb().update(mediaAssets).set({ deletedAt: NOW }).where(eq(mediaAssets.id, gone.id));
    await getDb()
      .update(socialAccounts)
      .set({ deletedAt: NOW })
      .where(eq(socialAccounts.id, disconnected.id));

    const summary = await computeMetricsSummary(s.ctx, s.client.id, daysAgo(6), NOW);
    expect(summary.topPosts.map((post) => post.caption)).toEqual(['Com mídia', 'Mídia excluída']);
    expect(summary.topPosts[0]).toMatchObject({
      thumbUrl: `/api/midia/${first.ulid}/miniatura`,
      thumbAlt: 'capa.jpg',
      accountHandle: '@padaria_central',
    });
    expect(summary.topPosts[1]).toMatchObject({
      thumbUrl: null,
      thumbAlt: 'Texto alternativo',
      accountHandle: null,
    });
  });

  it('isolamento: o resumo só enxerga o cliente pelo escopo de quem pede', async () => {
    const s = await scenario();
    await seedMetrics(s);
    const stranger = await contextFor(
      await createUser({ role: RoleName.Gestor, clients: [await createClient()] }),
    );
    const leaked = await computeMetricsSummary(stranger, s.client.id, daysAgo(29), NOW);
    expect(leaked.hasAnyData).toBe(false);
    expect(leaked.postsPublished).toBe(0);
    expect(leaked.followersEnd).toBeNull();
    expect(await hasCollectedAnything(stranger, s.client.id)).toBe(false);
  });

  it('cache de 5 min no Redis com a chave do Laravel: a segunda leitura não recalcula; coleta nova só aparece depois do TTL (METRICAS-065)', async () => {
    const s = await scenario();
    await seedMetrics(s);
    const key = metricsSummaryCacheKey(s.client.id, '30', NOW);
    expect(key).toMatch(new RegExp(`:metrics-summary:${s.client.id}:30:2026-09-22$`));
    const { logger } = captureLogger();
    let computed = 0;
    const compute = async (): Promise<MetricsSummary> => {
      computed += 1;
      return computeMetricsSummary(s.ctx, s.client.id, daysAgo(29), NOW);
    };

    const first = await cachedMetricsSummary(key, compute, logger);
    await createAccountMetricDaily(s.account, { date: '2026-09-22', followers: 9999 });
    const second = await cachedMetricsSummary(key, compute, logger);
    expect(computed).toBe(1);
    expect(second).toEqual(first);
    expect(second.followersEnd).toBe(4290);
    const ttl = await getRedis().ttl(key);
    expect(ttl).toBeGreaterThan(METRICS_SUMMARY_CACHE_SECONDS - 5);
    expect(ttl).toBeLessThanOrEqual(METRICS_SUMMARY_CACHE_SECONDS);

    await getRedis().del(key);
    const third = await cachedMetricsSummary(key, compute, logger);
    expect(computed).toBe(2);
    expect(third.followersEnd).toBe(9999);
  });
});
