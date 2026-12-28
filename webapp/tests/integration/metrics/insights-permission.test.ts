import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { activityLog, metricsAccountDaily, metricsPost, socialAccounts } from '@/server/db/schema';
import { INSTAGRAM_ACTIONABLE_MESSAGES } from '@/server/integrations/instagram/errors';
import { getQueue, getRedis, QueueName } from '@/server/jobs/queues';
import { encryptSecret } from '@/server/lib/crypto';
import { resetEnvCache } from '@/server/lib/env';
import {
  dispatchPostMetrics,
  insightsPermissionKey,
  syncAccountMetrics,
  syncPostMetrics,
} from '@/server/modules/metrics/collection';
import { dispatchDuePosts } from '@/server/modules/publishing/dispatcher';
import { runCreateContainer } from '@/server/modules/publishing/engine';
import { ConnectionStatus, PostStatus } from '@/shared/enums';
import { INSIGHTS_PERMISSION_MISSING_LOG } from '@/shared/rules/integrations';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createPost, createSocialAccount } from '../../helpers/factories';
import { type FetchMock, mockFetch } from '../../helpers/http';
import { captureLogger } from '../../helpers/log-capture';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import {
  APP_SECRET,
  engineHarness,
  GRAPH,
  mockCreateContainer,
  mockQuota,
  postRow,
  publishablePost,
} from '../../helpers/publishing';

// Permissão de métricas (`instagram_business_manage_insights`) na coleta diária — divergência
// do Laravel registrada na ARQUITETURA §27: sem a permissão, a Meta responde o código 10 nos
// insights; ele nunca marca a conta como expirada nem para a publicação (no Laravel, toda conta
// conectada virava "precisa reconectar" na primeira coleta). O 190 continua marcando.

setupTemporaryStorage('rj-metrics-permission-');
// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

const NOW = new Date('2026-09-22T04:10:00Z');
const YESTERDAY = '2026-09-21';
const DAY = 86_400_000;
const IG_USER_ID = '17841405793187218';
const MEDIA_ID = '17895695668004550';
const TOKEN = 'IGAAtokenDaContaSemPermissaoDeMetricas0000';
const WITHOUT_INSIGHTS = [
  'instagram_business_basic',
  'instagram_business_content_publish',
  'instagram_business_manage_comments',
];

let http: FetchMock;
let log: ReturnType<typeof captureLogger>;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  vi.stubEnv('IG_APP_SECRET', APP_SECRET);
  resetEnvCache();
  http = mockFetch();
  log = captureLogger();
});

afterEach(async () => {
  await http.restore();
});

function deps(now: Date = NOW) {
  return { now, logger: log.logger };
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

async function accountRow(id: number) {
  const [row] = await getDb().select().from(socialAccounts).where(eq(socialAccounts.id, id));
  if (row === undefined) throw new Error('conta sumiu');
  return row;
}

/** A mídia responde aos campos e nega os insights com o 10 (permissão). */
function deniedMedia(mediaId = MEDIA_ID) {
  http.on('GET', `${GRAPH}/${mediaId}`).replyFixture('instagram/media_fields.json');
  http
    .on('GET', `${GRAPH}/${mediaId}/insights`)
    .replyFixture('instagram/error_10_permission.json', { status: 400 });
}

describe('permissões gravadas sem a de métricas', () => {
  it('coleta da conta e do post: não chama os insights (a conta só confere o token pelo snapshot), avisa no log sem token e nunca marca a conta', async () => {
    const target = await account({ scopes: WITHOUT_INSIGHTS });
    const post = await publishedPost(target.id, target.clientId);
    // O snapshot (só instagram_business_basic) é a única chamada: confere o token.
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}`, {
        query: { fields: 'followers_count,follows_count,media_count' },
      })
      .replyFixture('instagram/account_fields.json');

    expect(await syncAccountMetrics({ socialAccountId: target.id, date: YESTERDAY }, deps())).toBe(
      'skipped',
    );
    expect(await syncPostMetrics({ postId: post.id }, deps())).toBe('skipped');

    http.assertDone();
    const paths = http.calls().map((call) => new URL(call.fullUrl).pathname);
    expect(paths).toHaveLength(1);
    expect(paths.filter((path) => path.endsWith('/insights'))).toEqual([]);
    const after = await accountRow(target.id);
    expect(after.connectionStatus).toBe(ConnectionStatus.Connected);
    expect(after.lastError).toBeNull();
    expect(await getDb().select().from(metricsAccountDaily)).toEqual([]);
    expect(await getDb().select().from(metricsPost)).toEqual([]);
    expect(await getDb().select().from(activityLog)).toEqual([]);
    const warned = log.withMessage(INSIGHTS_PERMISSION_MISSING_LOG);
    expect(warned).toHaveLength(2);
    expect(warned[0]).toMatchObject({
      conta: '@padaria_central',
      client_id: target.clientId,
      dia: YESTERDAY,
      resultado: 'skipped',
      motivo: 'a conexão não concedeu a permissão de métricas',
    });
    expect(warned[1]).toMatchObject({ post_id: post.id, resultado: 'skipped' });
    expect(INSIGHTS_PERMISSION_MISSING_LOG).toContain('reconecte aceitando todas as permissões');
    expect(log.text()).not.toContain(TOKEN);
  });

  it('sem a permissão de métricas, o token revogado (190 no snapshot) e o token ausente ou ilegível (METRICAS-088) ainda marcam a conta pela coleta diária', async () => {
    // Token revogado: o snapshot responde 190.
    const revoked = await account({ scopes: WITHOUT_INSIGHTS });
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}`, {
        query: { fields: 'followers_count,follows_count,media_count' },
      })
      .replyFixture('instagram/error_190.json', { status: 400 });
    expect(await syncAccountMetrics({ socialAccountId: revoked.id, date: YESTERDAY }, deps())).toBe(
      'expired',
    );
    expect(await accountRow(revoked.id)).toMatchObject({
      connectionStatus: ConnectionStatus.Expired,
      lastError: INSTAGRAM_ACTIONABLE_MESSAGES.tokenInvalid,
    });
    http.assertDone();
    expect(
      http.calls().filter((call) => new URL(call.fullUrl).pathname.endsWith('/insights')),
    ).toEqual([]);

    // Token ausente e cifra ilegível: o 190 antes do HTTP.
    const callsBefore = http.calls().length;
    const noToken = await createSocialAccount({
      clientId: revoked.clientId,
      externalId: '17841400000000444',
      scopes: WITHOUT_INSIGHTS,
      accessToken: null,
    });
    expect(await syncAccountMetrics({ socialAccountId: noToken.id, date: YESTERDAY }, deps())).toBe(
      'expired',
    );
    const garbled = await createSocialAccount({
      clientId: revoked.clientId,
      externalId: '17841400000000555',
      scopes: WITHOUT_INSIGHTS,
    });
    await getDb()
      .update(socialAccounts)
      .set({ accessToken: 'cifra-ilegivel' })
      .where(eq(socialAccounts.id, garbled.id));
    expect(await syncAccountMetrics({ socialAccountId: garbled.id, date: YESTERDAY }, deps())).toBe(
      'expired',
    );
    expect(http.calls()).toHaveLength(callsBefore);
    for (const id of [noToken.id, garbled.id]) {
      expect(await accountRow(id)).toMatchObject({
        connectionStatus: ConnectionStatus.Expired,
        lastError: INSTAGRAM_ACTIONABLE_MESSAGES.tokenInvalid,
      });
    }
    expect(log.withMessage(INSIGHTS_PERMISSION_MISSING_LOG)).toEqual([]);
    expect(await getDb().select().from(metricsAccountDaily)).toEqual([]);
    expect(log.text()).not.toContain(TOKEN);
  });

  it('scopes nulo (permissões desconhecidas) tenta normalmente', async () => {
    const target = await account({ scopes: null });
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}`, {
        query: { fields: 'followers_count,follows_count,media_count' },
      })
      .replyFixture('instagram/account_fields.json');
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`, { query: { metric: 'reach,impressions' } })
      .replyFixture('instagram/account_insights_series.json');
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`, {
        query: { metric: 'profile_views,website_clicks' },
      })
      .replyFixture('instagram/account_insights_total_value.json');
    expect(await syncAccountMetrics({ socialAccountId: target.id, date: YESTERDAY }, deps())).toBe(
      'collected',
    );
    http.assertDone();
    expect(log.withMessage(INSIGHTS_PERMISSION_MISSING_LOG)).toEqual([]);
  });

  it('o despachante de posts deixa de fora a conta sem a permissão (não toma as vagas do limite) e mantém a de scopes nulo', async () => {
    const without = await account({ scopes: WITHOUT_INSIGHTS });
    const unknown = await createSocialAccount({ clientId: without.clientId, scopes: null });
    const granted = await createSocialAccount({ clientId: without.clientId });
    // Os posts da conta sem a permissão são os mais recentes: com limite 2, tomariam as vagas.
    await publishedPost(without.id, without.clientId, {
      publishedAt: new Date(NOW.getTime() - 1 * 3_600_000),
    });
    await publishedPost(without.id, without.clientId, {
      publishedAt: new Date(NOW.getTime() - 2 * 3_600_000),
    });
    const fromUnknown = await publishedPost(unknown.id, without.clientId, {
      publishedAt: new Date(NOW.getTime() - 3 * 3_600_000),
    });
    const fromGranted = await publishedPost(granted.id, without.clientId, {
      publishedAt: new Date(NOW.getTime() - 4 * 3_600_000),
    });
    const result = await dispatchPostMetrics({ now: NOW, logger: log.logger, limit: 2 });
    expect(result.queued).toBe(2);
    const ids = (await getQueue(QueueName.Metrics).getWaiting()).map((job) => job.data.postId);
    expect(ids.sort()).toEqual([fromUnknown.id, fromGranted.id].sort());
  });
});

describe('código 10 (permissão de métricas negada pela Meta)', () => {
  it('10 nos insights da conta: a conta continua conectada e a publicação segue (o post agendado dela é despachado e o container criado)', async () => {
    const setup = await publishablePost({ now: NOW, status: 'scheduled' });
    const external = setup.account.externalId;
    http.on('GET', `${GRAPH}/${external}`).replyFixture('instagram/account_fields.json');
    http
      .on('GET', `${GRAPH}/${external}/insights`)
      .replyFixture('instagram/error_10_permission.json', { status: 400 });

    expect(
      await syncAccountMetrics({ socialAccountId: setup.account.id, date: YESTERDAY }, deps()),
    ).toBe('unavailable');
    const after = await accountRow(setup.account.id);
    expect(after.connectionStatus).toBe(ConnectionStatus.Connected);
    expect(after.lastError).toBeNull();
    expect(log.withMessage(INSIGHTS_PERMISSION_MISSING_LOG)).toHaveLength(1);
    http.assertDone();

    // A publicação não foi afetada: o despachante pega o post e o container é criado.
    const harness = engineHarness();
    const engineDeps = harness.deps(NOW);
    const dispatched = await dispatchDuePosts({
      now: NOW,
      logger: engineDeps.logger,
      enqueue: engineDeps.enqueue,
    });
    expect(dispatched.summary).toBe('1 despachado(s), 0 pulado(s).');
    expect(harness.enqueued).toEqual([
      { name: 'create-container', payload: { postId: setup.post.id, version: 1 } },
    ]);
    mockQuota(http, external);
    mockCreateContainer(http, external);
    const created = await runCreateContainer({ postId: setup.post.id, version: 1 }, engineDeps);
    expect(created.outcome).toBe('container_created');
    const post = await postRow(setup.post.id);
    expect(post.status).toBe(PostStatus.Publishing);
    expect(post.lastError).toBeNull();
  });

  it('10 na mídia com a confirmação da conta também negando: não marca a conta; a negação fica guardada (os outros posts do dia saem sem chamar) e não vale para um token novo nem no dia seguinte', async () => {
    const target = await account();
    const first = await publishedPost(target.id, target.clientId);
    const second = await publishedPost(target.id, target.clientId, { externalPostId: '999' });
    deniedMedia();
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`, { query: { metric: 'reach' } })
      .replyFixture('instagram/error_10_permission.json', { status: 400 });

    expect(await syncPostMetrics({ postId: first.id }, deps())).toBe('unavailable');
    http.assertDone();
    const after = await accountRow(target.id);
    expect(after.connectionStatus).toBe(ConnectionStatus.Connected);
    expect(after.lastError).toBeNull();
    expect(await getDb().select().from(activityLog)).toEqual([]);
    expect(log.withMessage(INSIGHTS_PERMISSION_MISSING_LOG)[0]).toMatchObject({
      post_id: first.id,
      conta: '@padaria_central',
      resultado: 'unavailable',
      permissao_da_conta: 'negada',
    });
    const memory = await getRedis().get(insightsPermissionKey(target.id, NOW));
    expect(memory).toMatch(/^negada:[0-9a-f]{16}$/);
    expect(memory).not.toContain(TOKEN);

    // O outro post da conta no mesmo dia: nenhuma chamada (a conta já negou com este token).
    const callsBefore = http.calls().length;
    expect(await syncPostMetrics({ postId: second.id }, deps())).toBe('skipped');
    expect(http.calls()).toHaveLength(callsBefore);
    expect(log.withMessage(INSIGHTS_PERMISSION_MISSING_LOG).at(-1)).toMatchObject({
      post_id: second.id,
      resultado: 'skipped',
    });

    // Reconectada no mesmo dia (outro token, talvez já com a permissão): a negação antiga não vale.
    await getDb()
      .update(socialAccounts)
      .set({ accessToken: encryptSecret('IGAAtokenNovoDepoisDeReconectar000000') })
      .where(eq(socialAccounts.id, target.id));
    deniedMedia('999');
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`, { query: { metric: 'reach' } })
      .replyFixture('instagram/account_insights_series.json');
    expect(await syncPostMetrics({ postId: second.id }, deps())).toBe('failed');
    http.assertDone();
    expect(await getRedis().get(insightsPermissionKey(target.id, NOW))).toBe('1');

    // No dia seguinte, a memória é outra: tenta de novo.
    const tomorrow = new Date(NOW.getTime() + DAY);
    deniedMedia();
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`, { query: { metric: 'reach' } })
      .replyFixture('instagram/error_10_permission.json', { status: 400 });
    expect(await syncPostMetrics({ postId: first.id }, deps(tomorrow))).toBe('unavailable');
    http.assertDone();
    expect((await accountRow(target.id)).connectionStatus).toBe(ConnectionStatus.Connected);
  });

  it('a negação dos insights da conta (04:10) vale para os posts dela no mesmo dia: saem sem chamar', async () => {
    const target = await account();
    const post = await publishedPost(target.id, target.clientId);
    http.on('GET', `${GRAPH}/${IG_USER_ID}`).replyFixture('instagram/account_fields.json');
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`)
      .replyFixture('instagram/error_10_permission.json', { status: 400 });
    expect(await syncAccountMetrics({ socialAccountId: target.id, date: YESTERDAY }, deps())).toBe(
      'unavailable',
    );
    const callsBefore = http.calls().length;
    expect(await syncPostMetrics({ postId: post.id }, deps())).toBe('skipped');
    expect(http.calls()).toHaveLength(callsBefore);
    expect((await accountRow(target.id)).connectionStatus).toBe(ConnectionStatus.Connected);
  });
});

describe('código 190 (token inválido) continua marcando a conta', () => {
  it('190 nos insights da conta, na mídia e na confirmação marcam a conta expirada com a mensagem de reconectar', async () => {
    // Insights da conta.
    const a = await account();
    http.on('GET', `${GRAPH}/${IG_USER_ID}`).replyFixture('instagram/account_fields.json');
    http
      .on('GET', `${GRAPH}/${IG_USER_ID}/insights`)
      .replyFixture('instagram/error_190.json', { status: 400 });
    expect(await syncAccountMetrics({ socialAccountId: a.id, date: YESTERDAY }, deps())).toBe(
      'expired',
    );
    expect(await accountRow(a.id)).toMatchObject({
      connectionStatus: ConnectionStatus.Expired,
      lastError: INSTAGRAM_ACTIONABLE_MESSAGES.tokenInvalid,
    });
    http.assertDone();

    // Mídia.
    const b = await account({ externalId: '17841400000000222' });
    const postB = await publishedPost(b.id, b.clientId, { externalPostId: '222' });
    http.on('GET', `${GRAPH}/222`).replyFixture('instagram/error_190.json', { status: 400 });
    expect(await syncPostMetrics({ postId: postB.id }, deps())).toBe('expired');
    expect((await accountRow(b.id)).connectionStatus).toBe(ConnectionStatus.Expired);
    http.assertDone();

    // Confirmação do 10 da mídia.
    const c = await account({ externalId: '17841400000000333' });
    const postC = await publishedPost(c.id, c.clientId, { externalPostId: '333' });
    deniedMedia('333');
    http
      .on('GET', `${GRAPH}/17841400000000333/insights`, { query: { metric: 'reach' } })
      .replyFixture('instagram/error_190.json', { status: 400 });
    expect(await syncPostMetrics({ postId: postC.id }, deps())).toBe('expired');
    expect(await accountRow(c.id)).toMatchObject({
      connectionStatus: ConnectionStatus.Expired,
      lastError: INSTAGRAM_ACTIONABLE_MESSAGES.tokenInvalid,
    });
    http.assertDone();
    expect(log.withMessage(INSIGHTS_PERMISSION_MISSING_LOG)).toEqual([]);
  });
});
