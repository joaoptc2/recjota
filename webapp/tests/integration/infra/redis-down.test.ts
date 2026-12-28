import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as health } from '@/app/api/health/live/route';
import { consumeRateLimit, inspectRateLimit, RATE_LIMITS } from '@/server/auth/rate-limit';
import {
  closeQueues,
  enqueue,
  getQueue,
  getRedis,
  JobName,
  QueueName,
  whenRedisReady,
} from '@/server/jobs/queues';
import { getEnv, resetEnvCache } from '@/server/lib/env';
import { ServiceUnavailableError } from '@/server/lib/errors';
import { loginAction } from '@/server/modules/users/form-actions';
import { resetRedis } from '../../helpers/db';
import { resetFakeRequest } from '../../helpers/next';
import { startTcpProxy, type TcpProxy } from '../../helpers/tcp-proxy';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
// `connection()` só existe dentro de uma requisição do Next.
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  connection: async () => undefined,
}));

/** Porta fechada: o Redis "fora do ar" responde com ECONNREFUSED. */
const DOWN_REDIS_URL = 'redis://127.0.0.1:1';

async function timed<T>(promise: Promise<T>): Promise<{ elapsed: number; error: unknown }> {
  const start = Date.now();
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  return { elapsed: Date.now() - start, error };
}

describe('com o Redis fora do ar, as requisições respondem em vez de travar', () => {
  beforeEach(async () => {
    await closeQueues();
    vi.stubEnv('REDIS_URL', DOWN_REDIS_URL);
    resetEnvCache();
    resetFakeRequest();
  });

  afterEach(async () => {
    await closeQueues();
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  it('rate limit rejeita em menos de 3 s com 503 (falha fechada)', async () => {
    const { elapsed, error } = await timed(consumeRateLimit(RATE_LIMITS.loginRequests, 'ip'));
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect((error as ServiceUnavailableError).status).toBe(503);
    expect(elapsed).toBeLessThan(3_000);
  });

  it('enqueue rejeita em menos de 3 s com a fila criada com o Redis fora', async () => {
    const { elapsed, error } = await timed(
      enqueue(JobName.SyncPostMetrics, { postId: 1 }, { delay: 60_000 }),
    );
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(elapsed).toBeLessThan(3_000);
  });

  it('o login devolve a mensagem de serviço indisponível (503), sem ficar em "Enviando…"', async () => {
    const form = new FormData();
    form.set('email', 'x@agencia.test');
    form.set('password', 'qualquer');
    const start = Date.now();
    const result = await loginAction(form);
    expect(Date.now() - start).toBeLessThan(3_000);
    expect(result).toMatchObject({
      ok: false,
      status: 503,
      message:
        'Não foi possível concluir agora porque um serviço interno está fora do ar. Tente de novo em instantes.',
    });
  });

  it('o health responde 503 dizendo qual serviço caiu, sem detalhe de erro', async () => {
    const start = Date.now();
    const response = await health();
    expect(Date.now() - start).toBeLessThan(3_000);
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      status: 'degraded',
      checks: { database: 'ok', redis: 'indisponível' },
    });
  });
});

describe('health com tudo no ar', () => {
  afterEach(async () => {
    await closeQueues();
  });

  it('responde 200 {status: ok}, inclusive logo depois de abrir a conexão', async () => {
    const response = await health();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });
});

const SERVICE_UNAVAILABLE =
  'Não foi possível concluir agora porque um serviço interno está fora do ar. Tente de novo em instantes.';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Espera a conexão compartilhada perceber a queda (o `close` do socket é assíncrono). */
async function waitUntilRedisNoticesDrop(): Promise<void> {
  await vi.waitFor(() => expect(getRedis().status).not.toBe('ready'), {
    timeout: 5_000,
    interval: 10,
  });
}

/** Espera a conexão compartilhada voltar (reconexão com espera de até ~5 s). */
async function waitUntilRedisBack(): Promise<void> {
  await vi.waitFor(() => expect(getRedis().status).toBe('ready'), {
    timeout: 12_000,
    interval: 50,
  });
}

describe('Redis que cai depois de a conexão ficar pronta (proxy TCP) e volta', () => {
  let proxy: TcpProxy;

  beforeEach(async () => {
    await resetRedis();
    resetFakeRequest();
    proxy = await startTcpProxy(getEnv().REDIS_URL);
    vi.stubEnv('REDIS_URL', proxy.url);
    resetEnvCache();
    // Conexão pronta e fila inicializada antes da queda.
    await consumeRateLimit(RATE_LIMITS.loginRequests, 'aquecimento');
    await enqueue(JobName.SyncPostMetrics, { postId: 1 }, { jobId: 'antes', delay: 60_000 });
  });

  afterEach(async () => {
    await proxy.restore();
    await closeQueues();
    await proxy.close();
    vi.unstubAllEnvs();
    resetEnvCache();
    await resetRedis();
  });

  it('na queda, rate limit, enqueue e login respondem 503 em menos de 3 s; health degradado', async () => {
    await proxy.cut();
    await waitUntilRedisNoticesDrop();
    for (const call of [
      (): Promise<unknown> => consumeRateLimit(RATE_LIMITS.loginRequests, 'na-queda'),
      (): Promise<unknown> =>
        enqueue(JobName.SyncPostMetrics, { postId: 2 }, { jobId: 'na-queda', delay: 60_000 }),
    ]) {
      const { elapsed, error } = await timed(call());
      expect(error).toBeInstanceOf(ServiceUnavailableError);
      expect(elapsed).toBeLessThan(3_000);
    }
    const form = new FormData();
    form.set('email', 'x@agencia.test');
    form.set('password', 'qualquer');
    const start = Date.now();
    expect(await loginAction(form)).toMatchObject({
      ok: false,
      status: 503,
      message: SERVICE_UNAVAILABLE,
    });
    expect(Date.now() - start).toBeLessThan(3_000);
    const response = await health();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ checks: { redis: 'indisponível' } });

    // Sem fila offline: um comando direto é recusado na hora, não guardado.
    const direct = await timed(getRedis().ping());
    expect(direct.error).toBeInstanceOf(Error);
    expect(direct.elapsed).toBeLessThan(500);

    // Quando o Redis volta, tudo funciona de novo, e o que recebeu 503 não rodou.
    await proxy.restore();
    await waitUntilRedisBack();
    expect(await getQueue(QueueName.Metrics).getJob('na-queda')).toBeUndefined();
    expect((await inspectRateLimit(RATE_LIMITS.loginRequests, 'na-queda')).attempts).toBe(0);
    await enqueue(JobName.SyncPostMetrics, { postId: 3 }, { jobId: 'depois', delay: 60_000 });
    expect(await getQueue(QueueName.Metrics).getJob('depois')).toBeDefined();
    expect((await consumeRateLimit(RATE_LIMITS.loginRequests, 'depois')).attempts).toBe(1);
    expect((await health()).status).toBe(200);
  });

  it('comando já escrito e sem resposta (Redis travado e depois reconectado) não roda depois do 503', async () => {
    proxy.stall();
    const enqueued = await timed(
      enqueue(JobName.SyncPostMetrics, { postId: 4 }, { jobId: 'travado', delay: 60_000 }),
    );
    const consumed = await timed(consumeRateLimit(RATE_LIMITS.loginRequests, 'travado'));
    for (const { elapsed, error } of [enqueued, consumed]) {
      expect(error).toBeInstanceOf(ServiceUnavailableError);
      expect(elapsed).toBeLessThan(3_000);
    }
    // A conexão cai e volta: o ioredis reenviaria o que ficou sem resposta.
    await proxy.cut();
    await waitUntilRedisNoticesDrop();
    await proxy.restore();
    await waitUntilRedisBack();
    await sleep(200);
    expect(await getQueue(QueueName.Metrics).getJob('travado')).toBeUndefined();
    expect((await inspectRateLimit(RATE_LIMITS.loginRequests, 'travado')).attempts).toBe(0);
  });
});

describe('whenRedisReady', () => {
  afterEach(async () => {
    await closeQueues();
    vi.unstubAllEnvs();
    resetEnvCache();
  });

  it('espera a conexão inicial sem mandar comando e desiste em 2 s com 503', async () => {
    const redis = getRedis();
    await whenRedisReady(redis);
    expect(redis.status).toBe('ready');

    await closeQueues();
    vi.stubEnv('REDIS_URL', DOWN_REDIS_URL);
    resetEnvCache();
    const { elapsed, error } = await timed(whenRedisReady(getRedis()));
    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect(elapsed).toBeGreaterThanOrEqual(1_900);
    expect(elapsed).toBeLessThan(3_000);
  });
});
