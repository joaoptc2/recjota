import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as health } from '@/app/api/health/route';
import { consumeRateLimit, RATE_LIMITS } from '@/server/auth/rate-limit';
import { closeQueues, enqueue, getRedis, JobName } from '@/server/jobs/queues';
import { resetEnvCache } from '@/server/lib/env';
import { ServiceUnavailableError } from '@/server/lib/errors';
import { loginAction } from '@/server/modules/users/form-actions';
import { resetFakeRequest } from '../../helpers/next';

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

  it('responde 200 {status: ok}', async () => {
    expect(await getRedis().ping()).toBe('PONG');
    const response = await health();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });
});
