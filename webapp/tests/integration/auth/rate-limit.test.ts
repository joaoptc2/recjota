import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearRateLimit,
  consumeRateLimit,
  hitRateLimit,
  inspectRateLimit,
  RATE_LIMITS,
  type RateLimit,
  rateLimitKey,
  throttle,
} from '@/server/auth/rate-limit';
import { getRedis } from '@/server/jobs/queues';
import { RateLimitedError } from '@/server/lib/errors';
import { resetRedis, testDatabaseName } from '../../helpers/db';

const LIMIT: RateLimit = { name: 'teste', max: 3, windowMs: 60_000 };
const T0 = 1_800_000_000_000;

describe('limite de tentativas (Redis, janela deslizante)', () => {
  beforeEach(async () => {
    await resetRedis();
  });

  it('chave com o prefixo do ambiente e sem o valor em claro', async () => {
    const key = rateLimitKey(LIMIT, 'ana@x.test|1.2.3.4');
    expect(key.startsWith(`${testDatabaseName()}:rl:teste:`)).toBe(true);
    expect(key).not.toContain('ana@x.test');
    await hitRateLimit(LIMIT, 'ana@x.test|1.2.3.4', { now: T0 });
    expect(await getRedis().exists(key)).toBe(1);
    expect(await getRedis().pttl(key)).toBeGreaterThan(0);
  });

  it('bloqueia ao atingir o máximo e informa quando libera', async () => {
    for (let i = 0; i < 3; i++) {
      await hitRateLimit(LIMIT, 'k', { now: T0 + i * 10_000 });
    }
    const state = await inspectRateLimit(LIMIT, 'k', { now: T0 + 25_000 });
    expect(state).toEqual({ attempts: 3, remaining: 0, limited: true, retryAfterSeconds: 35 });
  });

  it('a janela desliza: cada tentativa sai da conta 1 minuto depois dela mesma', async () => {
    await hitRateLimit(LIMIT, 'k', { now: T0 });
    await hitRateLimit(LIMIT, 'k', { now: T0 + 20_000 });
    await hitRateLimit(LIMIT, 'k', { now: T0 + 40_000 });
    expect((await inspectRateLimit(LIMIT, 'k', { now: T0 + 59_000 })).limited).toBe(true);
    // A primeira venceu: há uma vaga, mas as outras duas continuam contando.
    const after = await inspectRateLimit(LIMIT, 'k', { now: T0 + 60_001 });
    expect(after).toMatchObject({ attempts: 2, remaining: 1, limited: false });
    await hitRateLimit(LIMIT, 'k', { now: T0 + 61_000 });
    const again = await inspectRateLimit(LIMIT, 'k', { now: T0 + 62_000 });
    expect(again.limited).toBe(true);
    expect(again.retryAfterSeconds).toBe(18);
  });

  it('chaves diferentes não se misturam e clear zera', async () => {
    await hitRateLimit(LIMIT, 'a', { now: T0 });
    await hitRateLimit(LIMIT, 'a', { now: T0 });
    expect((await inspectRateLimit(LIMIT, 'b', { now: T0 })).attempts).toBe(0);
    await clearRateLimit(LIMIT, 'a');
    expect((await inspectRateLimit(LIMIT, 'a', { now: T0 })).attempts).toBe(0);
  });

  it('consume confere e registra junto; tentativa barrada não conta', async () => {
    for (let i = 0; i < 3; i++) {
      expect((await consumeRateLimit(LIMIT, 'ip', { now: T0 })).limited).toBe(false);
    }
    const blocked = await consumeRateLimit(LIMIT, 'ip', { now: T0 + 1000 });
    expect(blocked).toMatchObject({ limited: true, attempts: 3, retryAfterSeconds: 59 });
    expect((await inspectRateLimit(LIMIT, 'ip', { now: T0 + 1000 })).attempts).toBe(3);
  });

  it('throttle lança RateLimitedError (429) com os segundos de espera', async () => {
    const limit = RATE_LIMITS.magicLink;
    expect(limit).toEqual({ name: 'magic-link-ip', max: 10, windowMs: 3_600_000 });
    for (let i = 0; i < 10; i++) {
      await throttle(limit, '9.9.9.9', { now: T0 });
    }
    const error = await throttle(limit, '9.9.9.9', { now: T0 + 60_000 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitedError);
    expect((error as RateLimitedError).status).toBe(429);
    expect((error as RateLimitedError).retryAfterSeconds).toBe(3540);
  });
});
