import { beforeEach, describe, expect, it, vi } from 'vitest';
import { burnPasswordCheck, verifyPassword } from '@/server/auth/password';
import { inspectRateLimit, loginThrottleKey, RATE_LIMITS } from '@/server/auth/rate-limit';
import { ValidationError } from '@/server/lib/errors';
import { login } from '@/server/modules/users/actions/login';
import { RoleName } from '@/shared/enums';
import { TEST_META } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';

// Conta as conferências de senha que o login faz (o módulo real por baixo).
vi.mock('@/server/auth/password', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/auth/password')>();
  return {
    ...actual,
    verifyPassword: vi.fn(actual.verifyPassword),
    burnPasswordCheck: vi.fn(actual.burnPasswordCheck),
  };
});

describe('limite de falhas do login sob requisições simultâneas', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    vi.mocked(verifyPassword).mockClear();
    vi.mocked(burnPasswordCheck).mockClear();
  });

  it('20 tentativas em paralelo conferem a senha no máximo 5 vezes', async () => {
    await createUser({ role: RoleName.Gestor, email: 'alvo@agencia.test' });
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        login({ email: 'alvo@agencia.test', password: `errada-${i}` }, TEST_META),
      ),
    );
    expect(results.every((result) => result.status === 'rejected')).toBe(true);
    const messages = results.map((result) =>
      result.status === 'rejected' && result.reason instanceof ValidationError
        ? (result.reason.fieldErrors.email?.[0] ?? '')
        : '',
    );
    expect(messages.filter((m) => m === 'E-mail ou senha incorretos.')).toHaveLength(5);
    expect(messages.filter((m) => m.startsWith('Muitas tentativas.'))).toHaveLength(15);
    expect(vi.mocked(verifyPassword).mock.calls.length).toBeLessThanOrEqual(5);
    const key = loginThrottleKey('alvo@agencia.test', TEST_META.ip);
    expect((await inspectRateLimit(RATE_LIMITS.loginFailures, key)).attempts).toBe(5);
  });

  it('e-mail inexistente também: no máximo 5 verificações falsas', async () => {
    await Promise.allSettled(
      Array.from({ length: 12 }, () =>
        login({ email: 'ninguem@agencia.test', password: 'x' }, TEST_META),
      ),
    );
    expect(vi.mocked(burnPasswordCheck).mock.calls.length).toBeLessThanOrEqual(5);
  });

  it('IPv6 do mesmo /64 soma no mesmo contador', async () => {
    await createUser({ role: RoleName.Gestor, email: 'v6@agencia.test' });
    for (let i = 1; i <= 5; i++) {
      await login(
        { email: 'v6@agencia.test', password: 'errada' },
        { ip: `2001:db8:1:2::${i}`, userAgent: null },
      ).catch(() => undefined);
    }
    const error = await login(
      { email: 'v6@agencia.test', password: 'errada' },
      { ip: '2001:db8:1:2:abcd::99', userAgent: null },
    ).catch((e: unknown) => e);
    expect((error as ValidationError).fieldErrors.email?.[0]).toMatch(/^Muitas tentativas\./);
  });
});
