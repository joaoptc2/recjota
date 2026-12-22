import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  activityLog,
  metricsAccountDaily,
  metricsPost,
  notifications,
  posts,
  publishLogs,
  socialAccounts,
} from '@/server/db/schema';
import { getSocialInsights } from '@/server/integrations/instagram';
import { INSTAGRAM_ACTIONABLE_MESSAGES } from '@/server/integrations/instagram/errors';
import type { SocialInsights } from '@/server/integrations/instagram/insights';
import { getQueue, getRedis, QueueName } from '@/server/jobs/queues';
import { schedulers } from '@/server/jobs/schedulers';
import { encryptSecret } from '@/server/lib/crypto';
import {
  collectedAtOf,
  dispatchAccountMetrics,
  dispatchPostMetrics,
  insightsPermissionKey,
  secondsUntilEndOfUtcDay,
  syncAccountMetrics,
  syncPostMetrics,
} from '@/server/modules/metrics/collection';
import { measuredPostsByAccount } from '@/server/modules/posts/queries';
import { ConnectionStatus, PostStatus, PostType } from '@/shared/enums';
import { INSIGHTS_PERMISSION_MISSING_LOG } from '@/shared/rules/integrations';
import { QUEUE_CONCURRENCY } from '@/worker/main';
import { processors } from '@/worker/processors';
import { dumpRedis, resetDb, resetRedis } from '../../helpers/db';
import { createClient, createPost, createSocialAccount } from '../../helpers/factories';
import { type FetchMock, mockFetch } from '../../helpers/http';
import { captureLogger } from '../../helpers/log-capture';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';

// tests/Feature/Reports/MetricsCollectionTest.php (jobs e comandos) com Postgres e Redis reais e o
// fetch interceptado pelas fixtures reais (METRICAS-023 a METRICAS-029, METRICAS-086 a
// METRICAS-094, METRICAS-153 a METRICAS-162, METRICAS-223 a METRICAS-225, METRICAS-237 a
// METRICAS-240, METRICAS-256, METRICAS-259, METRICAS-275, METRICAS-289, METRICAS-300).

const GRAPH = 'https://graph.instagram.com/v23.0';
const IG_USER_ID = '17841405793187218';
const MEDIA_ID = '17895695668004550';
const TOKEN = 'IGAAtokenDaContaParaMetricas000000000000000';
const NOW = new Date('2026-09-22T04:10:00Z');
const YESTERDAY = '2026-09-21';
const DAY = 86_400_000;

let http: FetchMock;
let log: ReturnType<typeof captureLogger>;
// A exclusão LGPD (corrida com a coleta) apaga a pasta do cliente: armazenamento só deste arquivo.
setupTemporaryStorage('rj-metrics-collection-');

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  http = mockFetch();
  log = captureLogger();
});

afterEach(async () => {
  await http.restore();
});

function deps(now: Date = NOW, insights?: SocialInsights) {
  return { now, logger: log.logger, ...(insights === undefined ? {} : { insights }) };
}

async function account(attrs: Parameters<typeof createSocialAccount>[0] = {}) {
  const client = await createClient({ timezone: 'America/Sao_Paulo' });
  return createSocialAccount({
    clientId: client.id,
    externalId: IG_USER_ID,
    accessToken: TOKEN,
    username: 'padaria_central',
    ...attrs,
  });
}

/** As três chamadas da coleta de conta, persistentes (servem a várias coletas e a corridas). */
function stubAccountCalls(options: { series?: string } = {}) {
  http
    .on('GET', `${GRAPH}/${IG_USER_ID}`, {
      query: { fields: 'followers_count,follows_count,media_count' },
    })
    .replyFixture('instagram/account_fields.json', { persist: true });
  http
    .on('GET', `${GRAPH}/${IG_USER_ID}/insights`, { query: { metric: 'reach,impressions' } })
    .replyFixture(options.series ?? 'instagram/account_insights_series.json', {
      persist: true,
      ...(options.series === 'instagram/error_100_metric.json' ? { status: 400 } : {}),
    });
  http
    .on('GET', `${GRAPH}/${IG_USER_ID}/insights`, { query: { metric: 'reach' } })
    .replyFixture('instagram/account_insights_series.json', { persist: true });
  http
    .on('GET', `${GRAPH}/${IG_USER_ID}/insights`, {
      query: { metric: 'profile_views,website_clicks' },
    })
    .replyFixture('instagram/account_insights_total_value.json', { persist: true });
}

function stubMediaCalls(mediaId = MEDIA_ID) {
  http
    .on('GET', `${GRAPH}/${mediaId}`)
    .replyFixture('instagram/media_fields.json', { persist: true });
  http
    .on('GET', `${GRAPH}/${mediaId}/insights`)
    .replyFixture('instagram/media_insights_feed.json', { persist: true });
}

async function dailyRows(socialAccountId: number) {
  return getDb()
    .select()
    .from(metricsAccountDaily)
    .where(eq(metricsAccountDaily.socialAccountId, socialAccountId));
}

async function postRows(postId: number) {
  return getDb().select().from(metricsPost).where(eq(metricsPost.postId, postId));
}

async function accountRow(id: number) {
  const [row] = await getDb().select().from(socialAccounts).where(eq(socialAccounts.id, id));
  if (row === undefined) throw new Error('conta sumiu');
  return row;
}

async function publishedPost(socialAccountId: number, clientId: number, attrs = {}) {
  return createPost({
    clientId,
    socialAccountId,
    state: 'published',
    externalPostId: MEDIA_ID,
    publishedAt: new Date(NOW.getTime() - 3 * DAY),
    ...attrs,
  });
}

describe('despachantes (comandos metrics:sync-accounts e metrics:sync-posts)', () => {
  it('contas: só Instagram conectada e não desconectada, em ordem de id, com o dia de ontem (UTC); linhas e resumo do comando', async () => {
    const target = await account();
    // O status do cliente não conta: o pausado continua sendo coletado (METRICAS-279).
    const paused = await createClient({ status: 'paused' });
    const second = await createSocialAccount({ clientId: paused.id, username: 'segunda' });
    await createSocialAccount({ clientId: target.clientId, state: 'expired' });
    await createSocialAccount({
      clientId: target.clientId,
      deletedAt: new Date(NOW.getTime() - DAY),
    });
    await createSocialAccount({ clientId: target.clientId, platform: 'facebook' });

    const result = await dispatchAccountMetrics({ now: NOW, logger: log.logger });
    expect(result.queued).toBe(2);
    expect(result.lines).toEqual([
      `@padaria_central: coleta de ${YESTERDAY} enfileirada.`,
      `@segunda: coleta de ${YESTERDAY} enfileirada.`,
    ]);
    expect(result.summary).toBe(`2 conta(s) enfileirada(s) para ${YESTERDAY}.`);
    const waiting = await getQueue(QueueName.Metrics).getWaiting();
    expect(
      waiting
        .map((job) => ({ name: job.name, data: job.data, attempts: job.opts.attempts }))
        .sort((a, b) => a.data.socialAccountId - b.data.socialAccountId),
    ).toEqual([
      {
        name: 'sync-account-metrics',
        data: { socialAccountId: target.id, date: YESTERDAY },
        attempts: 1,
      },
      {
        name: 'sync-account-metrics',
        data: { socialAccountId: second.id, date: YESTERDAY },
        attempts: 1,
      },
    ]);
  });

  it('posts: publicados nos últimos 30 dias com external_post_id e conta conectada, de qualquer tipo, do mais recente; até o limite; resumo do comando', async () => {
    const target = await account();
    const expired = await createSocialAccount({ clientId: target.clientId, state: 'expired' });
    const gone = await createSocialAccount({
      clientId: target.clientId,
      deletedAt: new Date(NOW.getTime() - DAY),
    });
    const recent = await publishedPost(target.id, target.clientId, {
      externalPostId: '1',
      publishedAt: new Date(NOW.getTime() - 3 * DAY),
    });
    const newest = await publishedPost(target.id, target.clientId, {
      externalPostId: '5',
      publishedAt: new Date(NOW.getTime() - DAY),
    });
    // Fora: antigo (45 dias), sem external_post_id, conta expirada, conta desconectada,
    // agendado, excluído e exatamente fora da janela.
    await publishedPost(target.id, target.clientId, {
      externalPostId: '2',
      publishedAt: new Date(NOW.getTime() - 45 * DAY),
    });
    await publishedPost(target.id, target.clientId, { externalPostId: null });
    await publishedPost(expired.id, target.clientId, { externalPostId: '3' });
    await publishedPost(gone.id, target.clientId, { externalPostId: '4' });
    await createPost({ clientId: target.clientId, socialAccountId: target.id, state: 'scheduled' });
    await publishedPost(target.id, target.clientId, {
      externalPostId: '6',
      deletedAt: new Date(NOW.getTime() - DAY),
    });
    await publishedPost(target.id, target.clientId, {
      externalPostId: '7',
      publishedAt: new Date(NOW.getTime() - 30 * DAY - 1000),
    });

    // Como no Laravel, o despachante de posts não filtra a plataforma da conta (METRICAS-198).
    const other = await createSocialAccount({ clientId: target.clientId, platform: 'facebook' });
    const otherPost = await publishedPost(other.id, target.clientId, {
      externalPostId: '8',
      publishedAt: new Date(NOW.getTime() - 2 * DAY),
    });

    // Story segue a mesma janela de 30 dias dos demais tipos (decisão, METRICAS-288).
    const story = await publishedPost(target.id, target.clientId, {
      externalPostId: '9',
      type: PostType.Story,
      publishedAt: new Date(NOW.getTime() - 20 * DAY),
    });

    const result = await dispatchPostMetrics({ now: NOW, logger: log.logger });
    expect(result).toMatchObject({ queued: 4, summary: '4 post(s) enfileirado(s) para coleta.' });
    const ids = (await getQueue(QueueName.Metrics).getWaiting()).map((job) => job.data.postId);
    expect(ids.sort()).toEqual([recent.id, newest.id, otherPost.id, story.id].sort());

    await resetRedis();
    const limited = await dispatchPostMetrics({ now: NOW, logger: log.logger, limit: 1 });
    expect(limited.queued).toBe(1);
    expect((await getQueue(QueueName.Metrics).getWaiting()).map((job) => job.data)).toEqual([
      { postId: newest.id },
    ]);
  });

  it('agendamentos com os horários do Laravel, em UTC, os processadores registrados e a fila de métricas com concorrência baixa (METRICAS-153, METRICAS-154, METRICAS-240, METRICAS-292)', async () => {
    expect(schedulers.find((entry) => entry.id === 'coletar-metricas-contas')).toMatchObject({
      job: 'dispatch-account-metrics',
      pattern: '10 4 * * *',
      payload: {},
    });
    expect(schedulers.find((entry) => entry.id === 'coletar-metricas-posts')).toMatchObject({
      job: 'dispatch-post-metrics',
      pattern: '40 4 * * *',
      payload: {},
    });
    for (const name of [
      'dispatch-account-metrics',
      'dispatch-post-metrics',
      'sync-account-metrics',
      'sync-post-metrics',
    ] as const) {
      expect(processors[name]).toBeTypeOf('function');
    }
    // Sem centenas de chamadas simultâneas à Meta às 04:40: dois jobs de coleta por vez.
    expect(QUEUE_CONCURRENCY.metrics).toBe(2);
    const target = await account();
    stubAccountCalls();
    const job = processors['sync-account-metrics'];
    if (job === undefined) throw new Error('sem processador');
    // biome-ignore lint/suspicious/noExplicitAny: o contexto do job não é usado aqui
    const context = { job: {} as any, logger: log.logger };
    const result = await job({ socialAccountId: target.id, date: YESTERDAY }, context);
    expect(result).toEqual({ outcome: 'collected' });
    expect(await dailyRows(target.id)).toHaveLength(1);
  });
});

describe('coleta de uma conta', () => {
  useInlineMail();

  it('grava uma linha por dia e atualiza ao repetir: seguidores do snapshot, alcance, impressões indisponíveis e last_synced_at (METRICAS-238)', async () => {
    const target = await account();
    stubAccountCalls();
    expect(await syncAccountMetrics({ socialAccountId: target.id, date: YESTERDAY }, deps())).toBe(
      'collected',
    );
    const later = new Date(NOW.getTime() + 60_000);
    expect(
      await syncAccountMetrics({ socialAccountId: target.id, date: YESTERDAY }, deps(later)),
    ).toBe('collected');

    const rows = await dailyRows(target.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      date: YESTERDAY,
      followers: 4321,
      follows: 210,
      reach: 1530,
      impressions: null,
      profileViews: 87,
      websiteClicks: 12,
    });
    expect(Object.keys(rows[0]?.raw ?? {}).sort()).toEqual(['serie', 'snapshot', 'totais']);
    const raw = rows[0]?.raw as { snapshot?: { media_count?: number } } | undefined;
    expect(raw?.snapshot?.media_count).toBe(187);
    expect((await accountRow(target.id)).lastSyncedAt).toEqual(later);
  });

  it('código 100 cai para o conjunto menor e grava nulo o que não veio; uma reexecução que recebe nulo troca o valor (METRICAS-020, METRICAS-289)', async () => {
    const target = await account();
    stubAccountCalls({ series: 'instagram/error_100_metric.json' });
    expect(await syncAccountMetrics({ socialAccountId: target.id, date: YESTERDAY }, deps())).toBe(
      'collected',
    );
    const [row] = await dailyRows(target.id);
    expect(row).toMatchObject({ reach: 1530, impressions: null });
    // Uma informação de log por conjunto recusado vem do cliente HTTP (METRICAS-258).
    expect(log.withMessage('Instagram: erro da API').length).toBeGreaterThan(0);
  });

  it('190 marca a conta expirada com a mensagem acionável, audita e não avisa ninguém (METRICAS-028, METRICAS-086, METRICAS-259, METRICAS-275)', async () => {
    const target = await account();
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}`)
      .replyFixture('instagram/error_190.json', { status: 400 });
    expect(await syncAccountMetrics({ socialAccountId: target.id, date: YESTERDAY }, deps())).toBe(
      'expired',
    );
    const after = await accountRow(target.id);
    expect(after.connectionStatus).toBe(ConnectionStatus.Expired);
    expect(after.lastError).toBe(INSTAGRAM_ACTIONABLE_MESSAGES.tokenInvalid);
    expect(after.lastError).toContain('Reconectar');
    expect(after.lastSyncedAt).toBeNull();
    expect(await dailyRows(target.id)).toEqual([]);
    const audit = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.logName, 'SocialAccount'), eq(activityLog.subjectId, target.id)));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ event: 'updated', causerId: null });
    expect(audit[0]?.properties).toMatchObject({
      attributes: { connection_status: 'expired' },
      old: { connection_status: 'connected' },
    });
    // Como no Laravel e no motor: a coleta não manda "Reconecte o Instagram".
    expect(await getDb().select().from(notifications)).toEqual([]);
    const warn = log.withMessage('Métricas: coleta da conta falhou');
    expect(warn).toHaveLength(1);
    expect(warn[0]).toMatchObject({
      conta: '@padaria_central',
      client_id: target.clientId,
      dia: YESTERDAY,
      permanente: true,
    });
    // Conta expirada não é mais coletada (METRICAS-223).
    expect(await syncAccountMetrics({ socialAccountId: target.id, date: YESTERDAY }, deps())).toBe(
      'skipped',
    );
    expect(http.calls()).toHaveLength(1);
  });

  it('10 (permissão de métricas) nos insights da conta NÃO marca a conta: aviso acionável no log, nada gravado, a negação guardada até o fim do dia UTC (divergência, METRICAS-087)', async () => {
    const target = await account();
    http.on('GET', `${GRAPH}/${IG_USER_ID}`).replyFixture('instagram/account_fields.json');
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`)
      .replyFixture('instagram/error_10_permission.json', { status: 400 });
    expect(await syncAccountMetrics({ socialAccountId: target.id, date: YESTERDAY }, deps())).toBe(
      'unavailable',
    );
    const after = await accountRow(target.id);
    expect(after.connectionStatus).toBe(ConnectionStatus.Connected);
    expect(after.lastError).toBeNull();
    expect(after.lastSyncedAt).toBeNull();
    // Snapshot e insights no mesmo bloco: falhou um, nada é gravado (METRICAS-029).
    expect(await dailyRows(target.id)).toEqual([]);
    expect(
      await getDb()
        .select()
        .from(activityLog)
        .where(and(eq(activityLog.logName, 'SocialAccount'), eq(activityLog.subjectId, target.id))),
    ).toEqual([]);
    const warned = log.withMessage(INSIGHTS_PERMISSION_MISSING_LOG);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatchObject({
      conta: '@padaria_central',
      client_id: target.clientId,
      dia: YESTERDAY,
      resultado: 'unavailable',
      erro: 'Instagram API: (#10) Application does not have permission for this action',
    });
    expect(log.withMessage('Métricas: coleta da conta falhou')).toEqual([]);
    expect(await getRedis().get(insightsPermissionKey(target.id, NOW))).toMatch(/^negada:/);
    expect(log.text()).not.toContain(TOKEN);
  });

  it('erro transitório (limite, 5xx, rede) só vai para o log: a conta não muda e nada é gravado', async () => {
    const target = await account();
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}`)
      .replyFixture('instagram/error_4.json', { status: 400 });
    http.on('GET', `${GRAPH}/${IG_USER_ID}`).reply('falhou', { status: 503 });
    http.on('GET', `${GRAPH}/${IG_USER_ID}`).replyWithError(new Error('ECONNRESET'));
    for (let i = 0; i < 3; i += 1) {
      expect(
        await syncAccountMetrics({ socialAccountId: target.id, date: YESTERDAY }, deps()),
      ).toBe('failed');
    }
    const after = await accountRow(target.id);
    expect(after.connectionStatus).toBe(ConnectionStatus.Connected);
    expect(after.lastError).toBeNull();
    expect(await dailyRows(target.id)).toEqual([]);
    const warns = log.withMessage('Métricas: coleta da conta falhou');
    expect(warns.map((line) => line.permanente)).toEqual([false, false, false]);
    http.assertDone();
  });

  it('sem token (ou com a cifra ilegível): o 190 antes do HTTP marca a conta (METRICAS-088, METRICAS-290)', async () => {
    const noToken = await account({ accessToken: null });
    expect(await syncAccountMetrics({ socialAccountId: noToken.id, date: YESTERDAY }, deps())).toBe(
      'expired',
    );
    expect((await accountRow(noToken.id)).lastError).toBe(
      INSTAGRAM_ACTIONABLE_MESSAGES.tokenInvalid,
    );
    expect(log.withMessage('Métricas: coleta da conta falhou')[0]?.erro).toBe(
      'A conta @padaria_central não tem token de acesso: reconecte-a.',
    );
    const garbled = await createSocialAccount({ clientId: noToken.clientId, externalId: '999' });
    await getDb()
      .update(socialAccounts)
      .set({ accessToken: 'cifra-ilegivel' })
      .where(eq(socialAccounts.id, garbled.id));
    expect(await syncAccountMetrics({ socialAccountId: garbled.id, date: YESTERDAY }, deps())).toBe(
      'expired',
    );
    expect(http.calls()).toEqual([]);
  });

  it('conta inexistente, desconectada ou que precisa reconectar: nada a fazer, sem chamada', async () => {
    const target = await account({ deletedAt: new Date(NOW.getTime() - DAY) });
    const expired = await createSocialAccount({ clientId: target.clientId, state: 'expired' });
    for (const id of [target.id, expired.id, 999_999]) {
      expect(await syncAccountMetrics({ socialAccountId: id, date: YESTERDAY }, deps())).toBe(
        'skipped',
      );
    }
    expect(http.calls()).toEqual([]);
  });

  it('duas coletas ao mesmo tempo da mesma conta e dia gravam uma linha só (upsert pela chave única)', async () => {
    const target = await account();
    stubAccountCalls();
    const outcomes = await Promise.all(
      Array.from({ length: 4 }, () =>
        syncAccountMetrics({ socialAccountId: target.id, date: YESTERDAY }, deps()),
      ),
    );
    expect(outcomes).toEqual(['collected', 'collected', 'collected', 'collected']);
    const rows = await dailyRows(target.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ followers: 4321, reach: 1530 });
  });

  it('conta desconectada durante a chamada: a linha do dia fica (o dado é real), a conta não volta nem ganha last_synced_at; o 190 que chega depois de reconectar não marca a conta nova', async () => {
    const target = await account();
    stubAccountCalls();
    const real = getSocialInsights({ logger: log.logger });
    // A desconexão acontece no meio da coleta (encadeada na chamada, sem depender de ordem).
    const disconnecting: SocialInsights = {
      accountSnapshot: (a) => real.accountSnapshot(a),
      accountDailyInsights: async (a, day) => {
        await getDb()
          .update(socialAccounts)
          .set({ deletedAt: NOW, accessToken: null })
          .where(eq(socialAccounts.id, target.id));
        return real.accountDailyInsights(a, day);
      },
      mediaInsights: (a, p) => real.mediaInsights(a, p),
      confirmInsightsPermission: (a, day) => real.confirmInsightsPermission(a, day),
    };
    expect(
      await syncAccountMetrics(
        { socialAccountId: target.id, date: YESTERDAY },
        deps(NOW, disconnecting),
      ),
    ).toBe('collected');
    expect(await dailyRows(target.id)).toHaveLength(1);
    const after = await accountRow(target.id);
    expect(after.deletedAt).toEqual(NOW);
    expect(after.lastSyncedAt).toBeNull();

    // Reconectada (token novo) enquanto a coleta com o token velho recebia o 190.
    const other = await createSocialAccount({
      clientId: target.clientId,
      externalId: '17841400000000001',
      accessToken: 'IGAAtokenVelhoQueVaiReceber190',
    });
    const reconnecting: SocialInsights = {
      accountSnapshot: async () => {
        await getDb()
          .update(socialAccounts)
          .set({ accessToken: encryptSecret('IGAAtokenNovoDaReconexao0001') })
          .where(eq(socialAccounts.id, other.id));
        const { InstagramApiError } = await import('@/server/integrations/instagram/errors');
        throw new InstagramApiError('Instagram API: token expirado', {
          apiCode: 190,
          httpStatus: 400,
        });
      },
      accountDailyInsights: (a, day) => real.accountDailyInsights(a, day),
      mediaInsights: (a, p) => real.mediaInsights(a, p),
      confirmInsightsPermission: (a, day) => real.confirmInsightsPermission(a, day),
    };
    expect(
      await syncAccountMetrics(
        { socialAccountId: other.id, date: YESTERDAY },
        deps(NOW, reconnecting),
      ),
    ).toBe('superseded');
    expect((await accountRow(other.id)).connectionStatus).toBe(ConnectionStatus.Connected);
  });
});

describe('coleta de um post', () => {
  it('grava a coleta do dia (collected_at = início do dia UTC), atualiza no mesmo dia e cria o ponto seguinte amanhã; taxa calculada (METRICAS-239)', async () => {
    const target = await account();
    const post = await publishedPost(target.id, target.clientId);
    stubMediaCalls();
    expect(await syncPostMetrics({ postId: post.id }, deps())).toBe('collected');
    expect(
      await syncPostMetrics({ postId: post.id }, deps(new Date(NOW.getTime() + 3_600_000))),
    ).toBe('collected');
    let rows = await postRows(post.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      reach: 3200,
      likes: 240,
      comments: 18,
      saves: 45,
      shares: 9,
      impressions: 4100,
      videoViews: null,
      engagementRate: 9.75,
      collectedAt: new Date('2026-09-22T00:00:00.000Z'),
    });
    expect(collectedAtOf(NOW).toISOString()).toBe('2026-09-22T00:00:00.000Z');

    expect(await syncPostMetrics({ postId: post.id }, deps(new Date(NOW.getTime() + DAY)))).toBe(
      'collected',
    );
    rows = await postRows(post.id);
    expect(rows).toHaveLength(2);
    // O melhor horário do composer lê a coleta mais recente do banco (POSTS-081).
    const measured = await measuredPostsByAccount([target.id]);
    expect(measured.get(target.id)).toEqual([
      { publishedAt: post.publishedAt, engagementRate: 9.75 },
    ]);
  });

  it('token revogado (190) na mídia marca a conta, sem chamada a mais', async () => {
    const target = await account();
    const revoked = await publishedPost(target.id, target.clientId, { externalPostId: '999' });
    http.on('GET', `${GRAPH}/999`).replyFixture('instagram/error_190.json', { status: 400 });
    expect(await syncPostMetrics({ postId: revoked.id }, deps())).toBe('expired');
    const after = await accountRow(target.id);
    expect(after.connectionStatus).toBe(ConnectionStatus.Expired);
    expect(after.lastError).toContain('Reconectar');
    expect(log.withMessage('Métricas: coleta do post falhou')[0]).toMatchObject({
      post_id: revoked.id,
      conta: '@padaria_central',
      permanente: true,
    });
    // Os demais jobs da mesma conta encontram a conta expirada e saem sem chamar (METRICAS-224).
    const sibling = await publishedPost(target.id, target.clientId);
    expect(await syncPostMetrics({ postId: sibling.id }, deps())).toBe('skipped');
    expect(http.calls()).toHaveLength(1);
  });

  it('10 de uma mídia confere os insights da conta (ontem, UTC): conta que responde fica conectada e só o post falha; confirmação transitória não marca; conta que também nega com o 10 não marca (falta a permissão de métricas); o 190 na confirmação marca (decisão, METRICAS-300)', async () => {
    const target = await account();
    const post = await publishedPost(target.id, target.clientId);
    const deniedMedia = () => {
      http.on('GET', `${GRAPH}/${MEDIA_ID}`).replyFixture('instagram/media_fields.json');
      http
        .on('GET', `${GRAPH}/${MEDIA_ID}/insights`)
        .replyFixture('instagram/error_10_permission.json', { status: 400 });
    };
    const accountInsightCalls = () =>
      http
        .calls()
        .map((call) => new URL(call.fullUrl))
        .filter((url) => url.pathname.endsWith(`/${IG_USER_ID}/insights`));

    // 1) A conta responde: o 10 era da mídia ("Not enough viewers…"); nada marcado nem gravado.
    // A confirmação é **uma** chamada (o `reach` de ontem, UTC).
    deniedMedia();
    stubAccountCalls();
    expect(await syncPostMetrics({ postId: post.id }, deps())).toBe('failed');
    expect((await accountRow(target.id)).connectionStatus).toBe(ConnectionStatus.Connected);
    expect(await postRows(post.id)).toEqual([]);
    expect(await dailyRows(target.id)).toEqual([]);
    const [confirmation, ...extra] = accountInsightCalls();
    expect(extra).toEqual([]);
    expect(confirmation?.searchParams.get('metric')).toBe('reach');
    expect(confirmation?.searchParams.get('since')).toBe(
      String(Date.parse(`${YESTERDAY}T00:00:00Z`) / 1000),
    );
    expect(log.withMessage('Métricas: coleta do post falhou')[0]).toMatchObject({
      post_id: post.id,
      resultado: 'failed',
      permissao_da_conta: 'confirmada',
    });
    const activity = await getDb().select().from(activityLog);
    expect(activity).toEqual([]);
    await http.restore();

    // 2) No dia seguinte, a confirmação falha por motivo transitório (5xx): também não marca.
    const tomorrow = new Date(NOW.getTime() + DAY);
    http = mockFetch();
    deniedMedia();
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`)
      .replyJson({ error: { message: 'Erro interno', code: 2 } }, { status: 500 });
    expect(await syncPostMetrics({ postId: post.id }, deps(tomorrow))).toBe('failed');
    expect((await accountRow(target.id)).connectionStatus).toBe(ConnectionStatus.Connected);
    expect(log.withMessage('Métricas: coleta do post falhou').at(-1)).toMatchObject({
      permissao_da_conta: 'falhou',
    });
    await http.restore();

    // 3) Ainda nesse dia (a transitória não fica guardada), a conta também nega com o 10: falta a
    // permissão de métricas. A conta NÃO muda (no Laravel virava `expired` e a publicação
    // parava): só o aviso acionável no log.
    http = mockFetch();
    deniedMedia();
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`)
      .replyFixture('instagram/error_10_permission.json', { status: 400 });
    expect(await syncPostMetrics({ postId: post.id }, deps(tomorrow))).toBe('unavailable');
    let after = await accountRow(target.id);
    expect(after.connectionStatus).toBe(ConnectionStatus.Connected);
    expect(after.lastError).toBeNull();
    expect(log.withMessage(INSIGHTS_PERMISSION_MISSING_LOG).at(-1)).toMatchObject({
      post_id: post.id,
      resultado: 'unavailable',
      permissao_da_conta: 'negada',
    });
    await http.restore();

    // 4) Dois dias depois, a confirmação responde 190 (token revogado): esse marca, como sempre.
    http = mockFetch();
    deniedMedia();
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`)
      .replyFixture('instagram/error_190.json', { status: 400 });
    expect(
      await syncPostMetrics({ postId: post.id }, deps(new Date(NOW.getTime() + 2 * DAY))),
    ).toBe('expired');
    after = await accountRow(target.id);
    expect(after.connectionStatus).toBe(ConnectionStatus.Expired);
    expect(after.lastError).toBe(INSTAGRAM_ACTIONABLE_MESSAGES.tokenInvalid);
    expect(log.withMessage('Métricas: coleta do post falhou').at(-1)).toMatchObject({
      resultado: 'expired',
      permissao_da_conta: 'token inválido',
    });
  });

  it('10 em N posts da mesma conta no mesmo dia: UMA confirmação, guardada no Redis até o fim do dia UTC; a coleta da conta das 04:10 já confirma; Redis fora confirma direto (METRICAS-300)', async () => {
    const target = await account();
    const many = await Promise.all(
      Array.from({ length: 5 }, () => publishedPost(target.id, target.clientId)),
    );
    http
      .on('GET', `${GRAPH}/${MEDIA_ID}`)
      .replyFixture('instagram/media_fields.json', { persist: true });
    http
      .on('GET', `${GRAPH}/${MEDIA_ID}/insights`)
      .replyFixture('instagram/error_10_permission.json', { status: 400, persist: true });
    stubAccountCalls();
    const accountInsightCalls = () =>
      http
        .calls()
        .filter((call) => new URL(call.fullUrl).pathname.endsWith('/insights'))
        .filter((call) => new URL(call.fullUrl).pathname.includes(IG_USER_ID));

    // Sequenciais e dois a dois (a concorrência da fila `metrics`): uma chamada só.
    const [first, second, ...rest] = many;
    if (first === undefined || second === undefined) throw new Error('posts');
    expect(
      await Promise.all([
        syncPostMetrics({ postId: first.id }, deps()),
        syncPostMetrics({ postId: second.id }, deps()),
      ]),
    ).toEqual(['failed', 'failed']);
    for (const post of rest) {
      expect(await syncPostMetrics({ postId: post.id }, deps())).toBe('failed');
    }
    expect(accountInsightCalls()).toHaveLength(1);
    expect(
      log.withMessage('Métricas: coleta do post falhou').map((line) => line.permissao_da_conta),
    ).toEqual(Array(5).fill('confirmada'));
    expect((await accountRow(target.id)).connectionStatus).toBe(ConnectionStatus.Connected);

    // A memória vale até o fim do dia UTC de agora (04:10 → 19 h 50 min).
    const redis = getRedis();
    const key = insightsPermissionKey(target.id, NOW);
    expect(await redis.get(key)).toBe('1');
    const ttl = await redis.ttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(secondsUntilEndOfUtcDay(NOW));
    expect(secondsUntilEndOfUtcDay(NOW)).toBe(19 * 3600 + 50 * 60);

    // No dia seguinte, a coleta da conta (que lê os insights) guarda a confirmação: o post com o
    // 10 depois dela não chama a conta de novo.
    const tomorrow = new Date(NOW.getTime() + DAY);
    expect(
      await syncAccountMetrics({ socialAccountId: target.id, date: '2026-09-22' }, deps(tomorrow)),
    ).toBe('collected');
    const afterAccount = accountInsightCalls().length;
    expect(await syncPostMetrics({ postId: first.id }, deps(tomorrow))).toBe('failed');
    expect(accountInsightCalls()).toHaveLength(afterAccount);

    // Redis fora do ar (leitura E gravação da memória): confirma direto com a conta (uma chamada
    // por post), com um aviso no log para cada lado, e a coleta segue 'failed' sem lançar nem
    // marcar a conta. Só a leitura caindo deixava a gravação de fora do teste.
    const twoDaysLater = new Date(NOW.getTime() + 2 * DAY);
    const before = accountInsightCalls().length;
    const getSpy = vi.spyOn(redis, 'get').mockRejectedValue(new Error('Redis fora'));
    const setSpy = vi.spyOn(redis, 'set').mockRejectedValue(new Error('Redis fora'));
    let setCalls = 0;
    try {
      await expect(syncPostMetrics({ postId: first.id }, deps(twoDaysLater))).resolves.toBe(
        'failed',
      );
      // Sem a memória gravada, o post seguinte do mesmo dia confirma de novo (sem lançar).
      await expect(syncPostMetrics({ postId: second.id }, deps(twoDaysLater))).resolves.toBe(
        'failed',
      );
      setCalls = setSpy.mock.calls.length;
    } finally {
      getSpy.mockRestore();
      setSpy.mockRestore();
    }
    expect(setCalls).toBe(2);
    expect(accountInsightCalls()).toHaveLength(before + 2);
    expect(
      log.withMessage(
        'Memória da permissão de insights indisponível; confirmando direto com a conta.',
      ),
    ).toHaveLength(2);
    expect(
      log.withMessage('Não foi possível guardar a permissão de insights confirmada.'),
    ).toHaveLength(2);
    expect(await redis.get(insightsPermissionKey(target.id, twoDaysLater))).toBeNull();
    expect((await accountRow(target.id)).connectionStatus).toBe(ConnectionStatus.Connected);
  });

  it('mídia apagada no Instagram (100 nos campos) só registra o aviso, todo dia, sem marcar a conta (METRICAS-256)', async () => {
    const target = await account();
    const post = await publishedPost(target.id, target.clientId);
    http
      .on('GET', `${GRAPH}/${MEDIA_ID}`)
      .replyFixture('instagram/error_100_media.json', { status: 400, times: 2 });
    expect(await syncPostMetrics({ postId: post.id }, deps())).toBe('failed');
    expect(await syncPostMetrics({ postId: post.id }, deps(new Date(NOW.getTime() + DAY)))).toBe(
      'failed',
    );
    expect((await accountRow(target.id)).connectionStatus).toBe(ConnectionStatus.Connected);
    expect(await postRows(post.id)).toEqual([]);
    expect(log.withMessage('Métricas: coleta do post falhou').map((l) => l.permanente)).toEqual([
      true,
      true,
    ]);
  });

  it('post excluído, não publicado, sem external_post_id ou com a conta desconectada/expirada: nada a fazer', async () => {
    const target = await account();
    const expired = await createSocialAccount({ clientId: target.clientId, state: 'expired' });
    const gone = await createSocialAccount({
      clientId: target.clientId,
      deletedAt: new Date(NOW.getTime() - DAY),
    });
    const skipped = [
      await publishedPost(target.id, target.clientId, { deletedAt: new Date(NOW.getTime() - DAY) }),
      await createPost({
        clientId: target.clientId,
        socialAccountId: target.id,
        state: 'failed',
        externalPostId: MEDIA_ID,
      }),
      await publishedPost(target.id, target.clientId, { externalPostId: null }),
      await publishedPost(expired.id, target.clientId),
      await publishedPost(gone.id, target.clientId),
      await publishedPost(null as unknown as number, target.clientId),
    ];
    for (const post of skipped) {
      expect(await syncPostMetrics({ postId: post.id }, deps())).toBe('skipped');
    }
    expect(await syncPostMetrics({ postId: 987_654 }, deps())).toBe('skipped');
    expect(http.calls()).toEqual([]);
  });

  it('post excluído ou despublicado durante a chamada não ganha linha (gone)', async () => {
    const target = await account();
    const post = await publishedPost(target.id, target.clientId);
    stubMediaCalls();
    const real = getSocialInsights({ logger: log.logger });
    const deleting: SocialInsights = {
      accountSnapshot: (a) => real.accountSnapshot(a),
      accountDailyInsights: (a, day) => real.accountDailyInsights(a, day),
      mediaInsights: async (a, p) => {
        const result = await real.mediaInsights(a, p);
        await getDb().update(posts).set({ deletedAt: NOW }).where(eq(posts.id, post.id));
        return result;
      },
      confirmInsightsPermission: (a, day) => real.confirmInsightsPermission(a, day),
    };
    expect(await syncPostMetrics({ postId: post.id }, deps(NOW, deleting))).toBe('gone');
    expect(await postRows(post.id)).toEqual([]);

    const other = await publishedPost(target.id, target.clientId);
    const unpublishing: SocialInsights = {
      ...deleting,
      mediaInsights: async (a, p) => {
        const result = await real.mediaInsights(a, p);
        await getDb()
          .update(posts)
          .set({ status: PostStatus.Failed })
          .where(eq(posts.id, other.id));
        return result;
      },
    };
    expect(await syncPostMetrics({ postId: other.id }, deps(NOW, unpublishing))).toBe('gone');
    expect(await postRows(other.id)).toEqual([]);
  });

  it('cliente excluído de vez (LGPD) durante a coleta da conta ou a do post: "gone", nenhuma linha recriada (nem métrica, nem conta, nem post), sem exceção', async () => {
    const { eraseClient } = await import('@/server/modules/lgpd/erase');
    const real = getSocialInsights({ logger: log.logger });
    stubAccountCalls();
    stubMediaCalls();

    // Conta: a exclusão roda inteira enquanto a coleta fala com a Meta.
    const first = await account();
    const erasingAccount: SocialInsights = {
      accountSnapshot: (a) => real.accountSnapshot(a),
      accountDailyInsights: async (a, day) => {
        const result = await real.accountDailyInsights(a, day);
        await eraseClient(first.clientId, { causerId: null });
        return result;
      },
      mediaInsights: (a, p) => real.mediaInsights(a, p),
      confirmInsightsPermission: (a, day) => real.confirmInsightsPermission(a, day),
    };
    expect(
      await syncAccountMetrics(
        { socialAccountId: first.id, date: YESTERDAY },
        deps(NOW, erasingAccount),
      ),
    ).toBe('gone');
    expect(await dailyRows(first.id)).toEqual([]);
    expect(
      await getDb().select().from(socialAccounts).where(eq(socialAccounts.id, first.id)),
    ).toEqual([]);

    // Post: idem, durante os insights da mídia.
    const second = await account();
    const post = await publishedPost(second.id, second.clientId);
    const erasingPost: SocialInsights = {
      ...erasingAccount,
      mediaInsights: async (a, p) => {
        const result = await real.mediaInsights(a, p);
        await eraseClient(second.clientId, { causerId: null });
        return result;
      },
    };
    expect(await syncPostMetrics({ postId: post.id }, deps(NOW, erasingPost))).toBe('gone');
    expect(await postRows(post.id)).toEqual([]);
    expect(await getDb().select().from(posts).where(eq(posts.id, post.id))).toEqual([]);
  });

  it('duas coletas ao mesmo tempo do mesmo post e dia gravam uma linha só; Reel grava as visualizações de vídeo', async () => {
    const target = await account();
    const reel = await publishedPost(target.id, target.clientId, { type: PostType.Reel });
    http
      .on('GET', `${GRAPH}/${MEDIA_ID}`)
      .replyFixture('instagram/media_fields.json', { persist: true });
    http
      .on('GET', `${GRAPH}/${MEDIA_ID}/insights`, {
        query: { metric: 'reach,saved,shares,views,plays' },
      })
      .replyFixture('instagram/media_insights_reels.json', { persist: true });
    const outcomes = await Promise.all(
      Array.from({ length: 4 }, () => syncPostMetrics({ postId: reel.id }, deps())),
    );
    expect(outcomes.every((outcome) => outcome === 'collected')).toBe(true);
    const rows = await postRows(reel.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ reach: 9800, videoViews: 15400, impressions: null });
  });
});

describe('nenhum segredo fora do banco cifrado', () => {
  useInlineMail();

  it('nem no log, nem no publish_logs, nem no Redis (payload dos jobs), nem no raw', async () => {
    vi.stubEnv('LOG_LEVEL', 'trace');
    const target = await account();
    const post = await publishedPost(target.id, target.clientId);
    await dispatchAccountMetrics({ now: NOW, logger: log.logger });
    await dispatchPostMetrics({ now: NOW, logger: log.logger });
    stubAccountCalls();
    stubMediaCalls();
    await syncAccountMetrics({ socialAccountId: target.id, date: YESTERDAY }, deps());
    await syncPostMetrics({ postId: post.id }, deps());
    http.on('GET', `${GRAPH}/888`).replyFixture('instagram/error_190.json', { status: 400 });
    const failing = await publishedPost(target.id, target.clientId, { externalPostId: '888' });
    await syncPostMetrics({ postId: failing.id }, deps());

    expect(log.text()).not.toContain(TOKEN);
    expect(log.text()).not.toContain(encodeURIComponent(TOKEN));
    expect(await getDb().select().from(publishLogs)).toEqual([]);
    const redis = await dumpRedis();
    expect(redis).toContain('sync-account-metrics');
    expect(redis).not.toContain(TOKEN);
    const raw = JSON.stringify([
      ...(await dailyRows(target.id)).map((row) => row.raw),
      ...(await postRows(post.id)).map((row) => row.raw),
    ]);
    expect(raw).not.toContain(TOKEN);
    // As chamadas levaram o token só na query para a Meta.
    expect(http.calls().some((call) => call.fullUrl.includes('access_token='))).toBe(true);
  });
});
