import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '@/server/auth/password';
import { inspectRateLimit, loginThrottleKey, RATE_LIMITS } from '@/server/auth/rate-limit';
import { hashSessionToken, validateSessionToken } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { sessions, users } from '@/server/db/schema';
import { ValidationError } from '@/server/lib/errors';
import { login } from '@/server/modules/users/actions/login';
import { RoleName } from '@/shared/enums';
import { TEST_META } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser, FACTORY_PASSWORD } from '../../helpers/factories';

async function loginError(input: Record<string, unknown>, meta = TEST_META) {
  try {
    await login(input, meta);
  } catch (error) {
    expect(error).toBeInstanceOf(ValidationError);
    return (error as ValidationError).fieldErrors;
  }
  throw new Error('O login deveria ter falhado.');
}

describe('login (casos de uso)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('usuário da agência entra, cai no painel e grava last_login_at e a sessão (só o hash)', async () => {
    const gestor = await createUser({ role: RoleName.Gestor, email: 'gestor@agencia.test' });
    expect(gestor.lastLoginAt).toBeNull();

    const result = await login(
      { email: '  Gestor@Agencia.TEST ', password: FACTORY_PASSWORD },
      TEST_META,
    );

    expect(result.redirectTo).toBe('/painel');
    expect(result.user.id).toBe(gestor.id);
    expect(result.user).not.toHaveProperty('password');
    const [row] = await getDb().select().from(users).where(eq(users.id, gestor.id));
    expect(row?.lastLoginAt).toBeInstanceOf(Date);

    const stored = await getDb().select().from(sessions).where(eq(sessions.userId, gestor.id));
    expect(stored).toHaveLength(1);
    expect(stored[0]?.tokenHash).toBe(hashSessionToken(result.token));
    expect(stored[0]?.tokenHash).not.toBe(result.token);
    expect(stored[0]?.ip).toBe(TEST_META.ip);
    expect((await validateSessionToken(result.token)).status).toBe('active');
  });

  it('usuário do cliente cai no portal', async () => {
    const client = await createClient();
    await createUser({
      role: RoleName.ClientAdmin,
      email: 'aprovador@cliente.test',
      clients: [client],
    });
    const result = await login(
      { email: 'aprovador@cliente.test', password: FACTORY_PASSWORD },
      TEST_META,
    );
    expect(result.redirectTo).toBe('/portal');
  });

  it('segue a URL pretendida só quando é um caminho do próprio site', async () => {
    await createUser({ role: RoleName.Gestor, email: 'g@agencia.test' });
    const ok = await login(
      { email: 'g@agencia.test', password: FACTORY_PASSWORD, returnTo: '/painel/posts?x=1' },
      TEST_META,
    );
    expect(ok.redirectTo).toBe('/painel/posts?x=1');
    const evil = await login(
      { email: 'g@agencia.test', password: FACTORY_PASSWORD, returnTo: '//evil.example/x' },
      TEST_META,
    );
    expect(evil.redirectTo).toBe('/painel');
  });

  it('senha errada, e-mail inexistente e usuário excluído têm a mesma mensagem genérica', async () => {
    await createUser({ role: RoleName.Gestor, email: 'ana@agencia.test' });
    await createUser({
      role: RoleName.Gestor,
      email: 'excluido@agencia.test',
      deletedAt: new Date(),
    });

    for (const email of ['ana@agencia.test', 'ninguem@agencia.test', 'excluido@agencia.test']) {
      const password = email === 'ana@agencia.test' ? 'senha-errada' : FACTORY_PASSWORD;
      expect(await loginError({ email, password })).toEqual({
        email: ['E-mail ou senha incorretos.'],
      });
    }
    expect(await getDb().select().from(sessions)).toHaveLength(0);
  });

  it('usuário desativado não entra e a tentativa não conta nem zera o limite', async () => {
    await createUser({ role: RoleName.Gestor, email: 'inativo@agencia.test', isActive: false });
    const key = loginThrottleKey('inativo@agencia.test', TEST_META.ip);

    await loginError({ email: 'inativo@agencia.test', password: 'errada' });
    expect((await inspectRateLimit(RATE_LIMITS.loginFailures, key)).attempts).toBe(1);

    expect(await loginError({ email: 'inativo@agencia.test', password: FACTORY_PASSWORD })).toEqual(
      {
        email: ['Sua conta está desativada. Fale com a agência para reativá-la.'],
      },
    );
    expect((await inspectRateLimit(RATE_LIMITS.loginFailures, key)).attempts).toBe(1);
    expect(await getDb().select().from(sessions)).toHaveLength(0);
  });

  it('5 falhas por minuto por e-mail+IP: a 6ª é barrada mesmo com a senha certa', async () => {
    await createUser({ role: RoleName.Gestor, email: 'alvo@agencia.test' });
    for (let i = 0; i < 5; i++) {
      // Maiúsculas diferentes somam no mesmo contador (AUTH-203).
      const email = i % 2 === 0 ? 'alvo@agencia.test' : 'ALVO@Agencia.test';
      await loginError({ email, password: `errada-${i}` });
    }
    const errors = await loginError({ email: 'alvo@agencia.test', password: FACTORY_PASSWORD });
    expect(errors.email?.[0]).toMatch(/^Muitas tentativas\. Tente novamente em \d+ segundos?\.$/);

    // Outro IP não é afetado.
    const other = await login(
      { email: 'alvo@agencia.test', password: FACTORY_PASSWORD },
      { ip: '198.51.100.7', userAgent: null },
    );
    expect(other.redirectTo).toBe('/painel');
  });

  it('validação roda antes do limite e não conta tentativa', async () => {
    const key = loginThrottleKey('x@agencia.test', TEST_META.ip);
    expect(await loginError({ email: 'x@agencia.test', password: '' })).toEqual({
      password: ['Informe sua senha.'],
    });
    expect(await loginError({ email: 'nao-e-email', password: 'x' })).toEqual({
      email: ['Informe um e-mail válido.'],
    });
    expect(await loginError({})).toMatchObject({
      email: ['Informe seu e-mail.'],
      password: ['Informe sua senha.'],
    });
    expect((await inspectRateLimit(RATE_LIMITS.loginFailures, key)).attempts).toBe(0);

    // Mesmo durante o bloqueio, o envio inválido recebe o erro de validação, não
    // "Muitas tentativas", e não conta (AUTH-303).
    for (let i = 0; i < 5; i++) {
      await loginError({ email: 'x@agencia.test', password: `errada-${i}` });
    }
    expect((await loginError({ email: 'x@agencia.test', password: 'outra' })).email?.[0]).toMatch(
      /^Muitas tentativas/,
    );
    expect(await loginError({ email: 'x@agencia.test', password: '' })).toEqual({
      password: ['Informe sua senha.'],
    });
    expect(await loginError({ email: 'x@', password: 'x' })).toEqual({
      email: ['Informe um e-mail válido.'],
    });
    expect((await inspectRateLimit(RATE_LIMITS.loginFailures, key)).attempts).toBe(5);
  });

  it('sucesso zera o contador de falhas', async () => {
    await createUser({ role: RoleName.Criador, email: 'c@agencia.test' });
    const key = loginThrottleKey('c@agencia.test', TEST_META.ip);
    await loginError({ email: 'c@agencia.test', password: 'errada' });
    await loginError({ email: 'c@agencia.test', password: 'errada' });
    expect((await inspectRateLimit(RATE_LIMITS.loginFailures, key)).attempts).toBe(2);
    await login({ email: 'c@agencia.test', password: FACTORY_PASSWORD }, TEST_META);
    expect((await inspectRateLimit(RATE_LIMITS.loginFailures, key)).attempts).toBe(0);
  });

  it('regrava o hash quando os parâmetros mudaram e recusa um hash bcrypt que não confere com a senha', async () => {
    const { hash } = await import('@node-rs/argon2');
    const weak = await hash(FACTORY_PASSWORD, { memoryCost: 8192, timeCost: 1 });
    const user = await createUser({
      role: RoleName.Gestor,
      email: 'r@agencia.test',
      password: weak,
    });
    await login({ email: 'r@agencia.test', password: FACTORY_PASSWORD }, TEST_META);
    const [row] = await getDb().select().from(users).where(eq(users.id, user.id));
    expect(row?.password).not.toBe(weak);
    expect(row?.password).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await verifyPassword(row?.password ?? '', FACTORY_PASSWORD)).toBe(true);

    await createUser({
      role: RoleName.Gestor,
      email: 'legado@agencia.test',
      password: '$2y$12$abcdefghijklmnopqrstuuJ8zZfQ1m8n1x8Yx3V0i3a5b6c7d8e9f0',
    });
    expect(await loginError({ email: 'legado@agencia.test', password: FACTORY_PASSWORD })).toEqual({
      email: ['E-mail ou senha incorretos.'],
    });
    expect(await hashPassword('x')).toMatch(/^\$argon2id\$/);
  });
});
