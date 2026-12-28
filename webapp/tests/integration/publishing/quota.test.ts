import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { NotificationType, publishingQuotas } from '@/server/db/schema';
import { getRedis } from '@/server/jobs/queues';
import { getEnv, resetEnvCache } from '@/server/lib/env';
import { dispatchDuePosts } from '@/server/modules/publishing/dispatcher';
import {
  runCheckContainerStatus,
  runCreateContainer,
  runPublishContainer,
} from '@/server/modules/publishing/engine';
import {
  checkQuota,
  consumeQuota,
  forgetQuotaCache,
  quotaCacheKey,
} from '@/server/modules/publishing/quota';
import { loadEngineAccount, publisherAccountOf } from '@/server/modules/publishing/records';
import { PostStatus, PostType } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { type FetchMock, mockFetch } from '../../helpers/http';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import {
  APP_SECRET,
  callsTo,
  engineHarness,
  GRAPH,
  type Harness,
  logsOf,
  mockCreateContainer,
  mockPermalink,
  mockPublish,
  mockQuota,
  mockStatus,
  notificationsOf,
  postRow,
  publishablePost,
  quotaPayload,
} from '../../helpers/publishing';

// tests/Feature/Publishing/PublishingQuotaTest.php (INSTAGRAM-312 a INSTAGRAM-316) e a cota do
// motor (INSTAGRAM-062 a INSTAGRAM-064, INSTAGRAM-108 a INSTAGRAM-116, INSTAGRAM-155,
// INSTAGRAM-220 a INSTAGRAM-223, INSTAGRAM-373, INSTAGRAM-374).

setupTemporaryStorage('rj-publish-quota-');
// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

const NOW = new Date('2026-12-10T12:00:00Z');
/** Próxima janela: início da janela + 24 h + 1 min. */
const NEXT_WINDOW = new Date('2026-12-11T12:01:00Z');

let http: FetchMock;
let harness: Harness;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  vi.stubEnv('IG_APP_SECRET', APP_SECRET);
  resetEnvCache();
  http = mockFetch();
  harness = engineHarness();
});

afterEach(async () => {
  await http.restore();
});

describe('cota esgotada', () => {
  it('aprovado com a cota esgotada é reagendado para a próxima janela sem chamar /media, com aviso só aos gestores, uma vez (INSTAGRAM-312, INSTAGRAM-063, INSTAGRAM-108, INSTAGRAM-110, INSTAGRAM-155)', async () => {
    const setup = await publishablePost({ now: NOW });
    mockQuota(http, setup.account.externalId, quotaPayload(50));
    const result = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(result.outcome).toBe('rescheduled:quota');
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Scheduled);
    expect(row.scheduledAt?.toISOString()).toBe(NEXT_WINDOW.toISOString());
    expect(row.nextAttemptAt).toBeNull();
    expect(row.lockedAt).toBeNull();
    expect(row.publishAttempts).toBe(0);
    expect(row.lastErrorIsPermanent).toBe(false);
    expect(row.lastError).toBe(
      `A conta @${setup.account.username} atingiu o limite de 50 publicações em 24h do Instagram. O post foi reagendado automaticamente para 11/12/2026 09:01.`,
    );
    const logs = await logsOf(setup.post.id);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      stage: 'quota',
      succeeded: false,
      attempt: 1,
      response: { quota_usage: 50, quota_total: 50 },
    });
    expect(logs[0]?.error).toBe(row.lastError);
    // Espelho: janela aberta agora, esgotada.
    const windows = await getDb().select().from(publishingQuotas);
    expect(windows).toHaveLength(1);
    expect(windows[0]).toMatchObject({ usedCount: 50, quotaTotal: 50 });
    expect(windows[0]?.windowStart.toISOString()).toBe(NOW.toISOString());
    // Aviso "Post adiado por limite" aos gestores, sem o autor.
    const notices = await notificationsOf(NotificationType.PostRescheduledByQuota);
    expect(notices.map((n) => n.notifiableId)).toEqual([setup.gestor.id]);
    expect(mailsTo(setup.author.email)).toHaveLength(0);
    expect(mailsTo(setup.gestor.email)[0]?.subject).toBe(
      'Post adiado por limite do Instagram — Café Aurora',
    );
    expect(harness.log.withMessage('Publicação adiada por cota')[0]).toMatchObject({
      level: 'warn',
      post_id: setup.post.id,
      conta: `@${setup.account.username}`,
      novo_horario: NEXT_WINDOW.toISOString(),
    });
    // O despachante não pega de novo antes da janela: o aviso sai uma vez.
    const again = await dispatchDuePosts({
      now: new Date(NOW.getTime() + 60_000),
      logger: harness.log.logger,
      enqueue: async () => undefined,
    });
    expect(again.dispatched).toBe(0);
    expect(await notificationsOf(NotificationType.PostRescheduledByQuota)).toHaveLength(1);
    http.assertDone();
  });

  it('retomado em publicando com a cota esgotada vira falhou com a próxima tentativa na janela; falhou em retry volta para agendado (INSTAGRAM-313, INSTAGRAM-221, INSTAGRAM-222, INSTAGRAM-109)', async () => {
    const resumed = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: { lockedAt: new Date(NOW.getTime() - 20 * 60_000), publishAttempts: 1 },
    });
    mockQuota(http, resumed.account.externalId, quotaPayload(25, 25));
    await runCreateContainer({ postId: resumed.post.id, version: 1 }, harness.deps(NOW));
    const resumedRow = await postRow(resumed.post.id);
    expect(resumedRow.status).toBe(PostStatus.Failed);
    expect(resumedRow.lastErrorIsPermanent).toBe(false);
    expect(resumedRow.nextAttemptAt?.toISOString()).toBe(NEXT_WINDOW.toISOString());
    expect(resumedRow.scheduledAt?.toISOString()).toBe(NEXT_WINDOW.toISOString());
    expect(resumedRow.publishAttempts).toBe(1);
    expect(resumedRow.lastError).toContain('atingiu o limite de 25 publicações');

    const retrying = await publishablePost({
      now: NOW,
      status: 'failed',
      clientName: 'Padaria Sol',
      post: {
        publishAttempts: 2,
        lastError: 'erro anterior',
        lastErrorIsPermanent: false,
        nextAttemptAt: new Date(NOW.getTime() - 1000),
      },
    });
    mockQuota(http, retrying.account.externalId, quotaPayload(50));
    await runCreateContainer({ postId: retrying.post.id, version: 1 }, harness.deps(NOW));
    const retryRow = await postRow(retrying.post.id);
    expect(retryRow.status).toBe(PostStatus.Scheduled);
    expect(retryRow.nextAttemptAt).toBeNull();
    expect(retryRow.publishAttempts).toBe(2);
    expect(retryRow.scheduledAt?.toISOString()).toBe(NEXT_WINDOW.toISOString());
    http.assertDone();
  });

  it('janela esgotada aberta antes é reaproveitada: o post vai para o início dela + 24 h + 1 min (INSTAGRAM-112, INSTAGRAM-113, INSTAGRAM-114)', async () => {
    const setup = await publishablePost({ now: NOW });
    const opened = new Date('2026-12-10T08:30:00Z');
    await getDb().insert(publishingQuotas).values({
      socialAccountId: setup.account.id,
      windowStart: opened,
      usedCount: 50,
      quotaTotal: 50,
      checkedAt: opened,
    });
    mockQuota(http, setup.account.externalId, quotaPayload(50));
    await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const row = await postRow(setup.post.id);
    expect(row.scheduledAt?.toISOString()).toBe('2026-12-11T08:31:00.000Z');
    const windows = await getDb().select().from(publishingQuotas);
    expect(windows).toHaveLength(1);
    expect(windows[0]?.checkedAt?.toISOString()).toBe(NOW.toISOString());
  });

  it('cota esgotada no meio de um carrossel em lotes: os filhos já criados são descartados no reagendamento (INSTAGRAM-373)', async () => {
    const setup = await publishablePost({
      now: NOW,
      type: PostType.Carousel,
      kinds: Array.from({ length: 6 }, () => 'image' as const),
    });
    const external = setup.account.externalId;
    mockQuota(http, external);
    for (let index = 1; index <= 4; index += 1) {
      mockCreateContainer(http, external, `filho${index}`);
    }
    expect(
      (await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW))).outcome,
    ).toBe('carousel_batch');
    // Outra publicação gastou a cota entre os lotes (cache vencido).
    await forgetQuotaCache(setup.account.id, harness.log.logger);
    mockQuota(http, external, quotaPayload(50));
    expect(
      (await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW))).outcome,
    ).toBe('rescheduled:quota');
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Failed);
    expect(row.publishMeta).toBeNull();
    expect(row.externalContainerId).toBeNull();
    expect(row.nextAttemptAt?.toISOString()).toBe(NEXT_WINDOW.toISOString());
    http.assertDone();
  });
});

describe('leitura, cache e consumo', () => {
  it('a leitura da cota fica 5 minutos no cache do Redis com o prefixo do ambiente (INSTAGRAM-314, INSTAGRAM-111, INSTAGRAM-116)', async () => {
    const setup = await publishablePost({ now: NOW });
    mockQuota(http, setup.account.externalId);
    const account = await loadEngineAccount(getDb(), setup.account.id);
    if (account === null) throw new Error('conta sumiu');
    const deps = { publisher: harness.deps(NOW).publisher, now: NOW, logger: harness.log.logger };
    const input = { socialAccountId: account.id, account: publisherAccountOf(account) };
    const first = await checkQuota(getDb(), input, deps);
    const second = await checkQuota(getDb(), input, deps);
    expect(first).toEqual({ quotaUsage: 3, quotaTotal: 50, quotaDurationSeconds: 86_400 });
    expect(second).toEqual(first);
    expect(
      callsTo(http, 'GET', `/${setup.account.externalId}/content_publishing_limit`),
    ).toHaveLength(1);
    const key = quotaCacheKey(account.id);
    expect(key).toBe(`${getEnv().REDIS_PREFIX}:publishing-limit:${account.id}`);
    const ttl = await getRedis().ttl(key);
    expect(ttl).toBeGreaterThan(290);
    expect(ttl).toBeLessThanOrEqual(300);
    expect(JSON.parse((await getRedis().get(key)) ?? '{}')).toEqual({
      quota_usage: 3,
      quota_total: 50,
      quota_duration: 86_400,
    });
    // Campos ausentes: uso 0, total 50 e 24 h (INSTAGRAM-116).
    await forgetQuotaCache(account.id, harness.log.logger);
    mockQuota(http, setup.account.externalId, { data: [{}] });
    expect(await checkQuota(getDb(), input, deps)).toEqual({
      quotaUsage: 0,
      quotaTotal: 50,
      quotaDurationSeconds: 86_400,
    });
  });

  it('publicar apaga o cache e sobe o espelho local; cota livre grava o log de sucesso antes de entrar em publicando (INSTAGRAM-315, INSTAGRAM-115, INSTAGRAM-064, INSTAGRAM-223)', async () => {
    const setup = await publishablePost({ now: NOW, post: { publishAttempts: 4 } });
    const external = setup.account.externalId;
    mockQuota(http, external);
    mockCreateContainer(http, external);
    await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const logs = await logsOf(setup.post.id);
    // Rodada nova: o log da cota leva a tentativa do contador antigo + 1; o do container, 1.
    expect(logs.map((log) => [log.stage, log.attempt])).toEqual([
      ['quota', 5],
      ['container', 1],
    ]);
    expect(logs[0]?.response).toEqual({ quota_usage: 3, quota_total: 50 });
    expect(await getRedis().exists(quotaCacheKey(setup.account.id))).toBe(1);

    mockStatus(http, '17889455560051444', 'container_status_finished');
    await runCheckContainerStatus({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    mockPublish(http, external);
    mockPermalink(http);
    await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    expect(await getRedis().exists(quotaCacheKey(setup.account.id))).toBe(0);
    const [window] = await getDb()
      .select()
      .from(publishingQuotas)
      .where(eq(publishingQuotas.socialAccountId, setup.account.id));
    expect(window?.usedCount).toBe(4);
    http.assertDone();
  });

  it('o consumo procura a janela com 24 h fixas, mesmo com outra duração na API (INSTAGRAM-354)', async () => {
    const setup = await publishablePost({ now: NOW });
    mockQuota(http, setup.account.externalId, quotaPayload(3, 50, 3600));
    const account = await loadEngineAccount(getDb(), setup.account.id);
    if (account === null) throw new Error('conta sumiu');
    await checkQuota(
      getDb(),
      { socialAccountId: account.id, account: publisherAccountOf(account) },
      { publisher: harness.deps(NOW).publisher, now: NOW, logger: harness.log.logger },
    );
    // Duas horas depois a janela de 1 h da API já venceu, mas o consumo ainda a acha.
    await consumeQuota(getDb(), account.id, new Date(NOW.getTime() + 2 * 3_600_000));
    const [window] = await getDb().select().from(publishingQuotas);
    expect(window?.usedCount).toBe(4);
  });

  it('erro da API na consulta de cota passa pelo tratador e gasta tentativa (INSTAGRAM-316, INSTAGRAM-220, INSTAGRAM-062)', async () => {
    const setup = await publishablePost({ now: NOW });
    http
      .on('GET', `${GRAPH}/${setup.account.externalId}/content_publishing_limit`)
      .replyJson({ error: { message: 'Service unavailable', code: 2 } }, { status: 503 });
    const result = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(result.outcome).toBe('failed:quota');
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Failed);
    expect(row.publishAttempts).toBe(1);
    expect(row.lastErrorIsPermanent).toBe(false);
    expect(row.nextAttemptAt?.toISOString()).toBe('2026-12-10T12:01:00.000Z');
    const logs = await logsOf(setup.post.id);
    expect(logs[0]).toMatchObject({
      stage: 'quota',
      succeeded: false,
      request: { fields: 'quota_usage,config', access_token: 'IGAA…0000' },
    });
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    http.assertDone();
  });
});
