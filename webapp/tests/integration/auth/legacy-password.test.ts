import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPassword, verifyPassword } from '@/server/auth/password';
import { getDb } from '@/server/db/client';
import { users } from '@/server/db/schema';
import { ValidationError } from '@/server/lib/errors';
import { login } from '@/server/modules/users/actions/login';
import { RoleName } from '@/shared/enums';
import { TEST_META } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';

/**
 * Senha importada do Laravel (hash bcrypt `$2y$12$` do `Hash::make`, fixture gerada pelo PHP):
 * entra com a senha antiga e o hash é regravado em argon2id no primeiro login certo, sem
 * desfazer uma redefinição de senha que chegue no meio (ARQUITETURA §4.1).
 */

const crypto = JSON.parse(
  readFileSync(new URL('../../fixtures/laravel/crypto.json', import.meta.url), 'utf8'),
) as { bcrypt: { plaintext: string; hash: string } };
const LARAVEL_HASH = crypto.bcrypt.hash;
const OLD_PASSWORD = crypto.bcrypt.plaintext;
const ARGON2ID = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/;

// Um gancho que roda dentro do `hashPassword` da regravação (entre a conferência da senha e o
// UPDATE do login), para encaixar a redefinição ali sem depender de tempo.
const hook: { beforeRehash: null | (() => Promise<void>) } = { beforeRehash: null };
vi.mock('@/server/auth/password', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/auth/password')>();
  return {
    ...actual,
    hashPassword: vi.fn(async (plain: string) => {
      const run = hook.beforeRehash;
      if (run !== null) {
        hook.beforeRehash = null;
        await run();
      }
      return actual.hashPassword(plain);
    }),
  };
});

async function storedHash(id: number): Promise<string> {
  const [row] = await getDb()
    .select({ password: users.password })
    .from(users)
    .where(eq(users.id, id));
  return row?.password ?? '';
}

describe('login com o hash bcrypt importado do Laravel', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    hook.beforeRehash = null;
  });

  it('entra com a senha antiga e o hash vira argon2id; a senha errada continua recusada', async () => {
    const user = await createUser({
      role: RoleName.Gestor,
      email: 'importada@agencia.test',
      password: LARAVEL_HASH,
    });
    await expect(
      login({ email: 'importada@agencia.test', password: 'senha-errada-123' }, TEST_META),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(await storedHash(user.id)).toBe(LARAVEL_HASH);

    const result = await login(
      { email: 'importada@agencia.test', password: OLD_PASSWORD },
      TEST_META,
    );
    expect(result.user.id).toBe(user.id);
    expect(result.redirectTo).toBe('/painel');
    const rehashed = await storedHash(user.id);
    expect(rehashed).toMatch(ARGON2ID);
    expect(await verifyPassword(rehashed, OLD_PASSWORD)).toBe(true);
    // Depois da regravação, a mesma senha continua entrando (agora pelo argon2id).
    await login({ email: 'importada@agencia.test', password: OLD_PASSWORD }, TEST_META);
  });

  it('redefinição de senha entre a conferência e a regravação não é desfeita pelo login (corrida)', async () => {
    const user = await createUser({
      role: RoleName.Gestor,
      email: 'corrida@agencia.test',
      password: LARAVEL_HASH,
    });
    const newHash = await hashPassword('senha-nova-depois-da-troca');
    hook.beforeRehash = async () => {
      await getDb().update(users).set({ password: newHash }).where(eq(users.id, user.id));
    };
    await login({ email: 'corrida@agencia.test', password: OLD_PASSWORD }, TEST_META);
    expect(hook.beforeRehash).toBeNull();
    // A senha nova vale e a antiga não volta (sem a condição, o login gravaria o argon2id da antiga).
    expect(await storedHash(user.id)).toBe(newHash);
    await expect(
      login({ email: 'corrida@agencia.test', password: OLD_PASSWORD }, TEST_META),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('dois logins certos ao mesmo tempo: os dois entram e o hash termina argon2id da mesma senha', async () => {
    const user = await createUser({
      role: RoleName.Gestor,
      email: 'dois@agencia.test',
      password: LARAVEL_HASH,
    });
    const results = await Promise.all([
      login({ email: 'dois@agencia.test', password: OLD_PASSWORD }, TEST_META),
      login(
        { email: 'dois@agencia.test', password: OLD_PASSWORD },
        { ...TEST_META, ip: '10.9.9.9' },
      ),
    ]);
    expect(results.map((result) => result.user.id)).toEqual([user.id, user.id]);
    const final = await storedHash(user.id);
    expect(final).toMatch(ARGON2ID);
    expect(await verifyPassword(final, OLD_PASSWORD)).toBe(true);
  });
});
