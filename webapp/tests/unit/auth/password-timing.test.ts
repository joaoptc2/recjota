import { verify } from '@node-rs/argon2';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { burnPasswordCheck, hashPassword, verifyPassword } from '@/server/auth/password';

// Espiona o `verify` do argon2 (a chamada de burnPasswordCheck fica dentro do
// módulo password.ts, então um spy no próprio módulo não a veria).
vi.mock('@node-rs/argon2', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@node-rs/argon2')>();
  return { ...actual, verify: vi.fn(actual.verify) };
});

const LEGACY = '$2y$12$abcdefghijklmnopqrstuuJ8zZfQ1m8n1x8Yx3V0i3a5b6c7d8e9f0';
const CURRENT_PARAMS = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/;

async function elapsed(fn: () => Promise<unknown>): Promise<number> {
  const start = performance.now();
  await fn();
  return performance.now() - start;
}

describe('tempo constante na verificação de senha', () => {
  beforeEach(() => {
    vi.mocked(verify).mockClear();
  });

  it('hash bcrypt legado: devolve false depois de uma verificação argon2id real', async () => {
    expect(await verifyPassword(LEGACY, 'x')).toBe(false);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenCalledWith(expect.stringMatching(CURRENT_PARAMS), 'x');
  });

  it('hash argon2 malformado: a falha do verify também gasta uma verificação válida', async () => {
    expect(await verifyPassword('$argon2id$lixo', 'x')).toBe(false);
    expect(verify).toHaveBeenCalledWith('$argon2id$lixo', 'x');
    expect(verify).toHaveBeenLastCalledWith(expect.stringMatching(CURRENT_PARAMS), 'x');
  });

  it('qualquer texto que não é hash (vazio, lixo) também gasta a verificação', async () => {
    expect(await verifyPassword('', 'x')).toBe(false);
    expect(await verifyPassword('texto-qualquer', 'x')).toBe(false);
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('burnPasswordCheck usa o argon2 direto e nunca lança', async () => {
    await expect(burnPasswordCheck('qualquer')).resolves.toBeUndefined();
    expect(verify).toHaveBeenCalledWith(expect.stringMatching(CURRENT_PARAMS), 'qualquer');
  });

  it('hash legado leva pelo menos metade do tempo de uma verificação real', async () => {
    const real = await hashPassword('senha-real-1');
    // Aquece (o hash de referência é gerado na primeira chamada).
    await verifyPassword(LEGACY, 'x');
    await verifyPassword(real, 'x');
    const realTimes: number[] = [];
    const legacyTimes: number[] = [];
    for (let i = 0; i < 5; i++) {
      realTimes.push(await elapsed(() => verifyPassword(real, 'senha-errada')));
      legacyTimes.push(await elapsed(() => verifyPassword(LEGACY, 'senha-errada')));
    }
    const median = (values: number[]) => [...values].sort((a, b) => a - b)[2] ?? 0;
    expect(median(legacyTimes)).toBeGreaterThanOrEqual(median(realTimes) * 0.5);
  });
});
