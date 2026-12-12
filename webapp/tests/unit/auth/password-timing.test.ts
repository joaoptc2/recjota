import { readFileSync } from 'node:fs';
import { verify } from '@node-rs/argon2';
import { hash as bcryptHash, verify as bcryptVerify } from '@node-rs/bcrypt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  burnPasswordCheck,
  hashPassword,
  isLegacyHash,
  isWellFormedLegacyHash,
  legacyHashCost,
  needsRehash,
  verifyPassword,
} from '@/server/auth/password';

// Espiona o `verify` do argon2 e do bcrypt (as chamadas de mentira ficam dentro do módulo
// password.ts, então um spy no próprio módulo não as veria).
vi.mock('@node-rs/argon2', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@node-rs/argon2')>();
  return { ...actual, verify: vi.fn(actual.verify) };
});
vi.mock('@node-rs/bcrypt', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@node-rs/bcrypt')>();
  return { ...actual, verify: vi.fn(actual.verify) };
});

/** O hash que o `Hash::make` do Laravel gerou (tests/fixtures/laravel/crypto.json). */
const crypto = JSON.parse(
  readFileSync(new URL('../../fixtures/laravel/crypto.json', import.meta.url), 'utf8'),
) as { bcrypt: { plaintext: string; hash: string } };
const LARAVEL_HASH = crypto.bcrypt.hash;
const LARAVEL_PASSWORD = crypto.bcrypt.plaintext;
const CURRENT_PARAMS = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/;
const BCRYPT_12 = /^\$2[aby]\$12\$/;
/** O hash de referência inteiro (60 caracteres), não um prefixo qualquer de custo 12. */
const BCRYPT_12_FULL = /^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/;

async function elapsed(fn: () => Promise<unknown>): Promise<number> {
  const start = performance.now();
  await fn();
  return performance.now() - start;
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[2] ?? 0;

describe('senha: hash bcrypt do Laravel e tempo igual nos três caminhos', () => {
  beforeEach(() => {
    vi.mocked(verify).mockClear();
    vi.mocked(bcryptVerify).mockClear();
  });

  it('o hash gerado pelo Hash::make do PHP confere com a senha certa e recusa a errada', async () => {
    expect(LARAVEL_HASH).toMatch(/^\$2y\$12\$/);
    expect(isLegacyHash(LARAVEL_HASH)).toBe(true);
    expect(legacyHashCost(LARAVEL_HASH)).toBe(12);
    expect(await verifyPassword(LARAVEL_HASH, LARAVEL_PASSWORD)).toBe(true);
    expect(await verifyPassword(LARAVEL_HASH, `${LARAVEL_PASSWORD}x`)).toBe(false);
    // O login regrava o bcrypt em argon2id (needsRehash).
    expect(needsRehash(LARAVEL_HASH)).toBe(true);
  });

  it('hash bcrypt: um bcrypt de verdade e um argon2id de mentira (o mesmo trabalho dos outros caminhos)', async () => {
    await verifyPassword(LARAVEL_HASH, 'x');
    expect(bcryptVerify).toHaveBeenCalledWith('x', LARAVEL_HASH);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(verify).toHaveBeenCalledWith(expect.stringMatching(CURRENT_PARAMS), 'x');
  });

  it('hash argon2id: o argon2id de verdade e um bcrypt de custo 12 de mentira', async () => {
    const real = await hashPassword('senha-real-1');
    await verifyPassword(real, 'senha-real-1');
    expect(verify).toHaveBeenCalledWith(real, 'senha-real-1');
    expect(bcryptVerify).toHaveBeenCalledTimes(1);
    expect(bcryptVerify).toHaveBeenCalledWith('senha-real-1', expect.stringMatching(BCRYPT_12));
  });

  it('hash argon2 malformado: a falha do verify gasta como o e-mail inexistente (os dois de mentira)', async () => {
    expect(await verifyPassword('$argon2id$lixo', 'x')).toBe(false);
    expect(verify).toHaveBeenCalledWith('$argon2id$lixo', 'x');
    expect(verify).toHaveBeenLastCalledWith(expect.stringMatching(CURRENT_PARAMS), 'x');
    expect(bcryptVerify).toHaveBeenLastCalledWith('x', expect.stringMatching(BCRYPT_12));
  });

  it('bcrypt malformado ou texto qualquer: devolve false sem lançar', async () => {
    expect(await verifyPassword('$2y$12$curto', 'x')).toBe(false);
    expect(await verifyPassword('', 'x')).toBe(false);
    expect(await verifyPassword('texto-qualquer', 'x')).toBe(false);
  });

  it('bcrypt malformado: a recusa do verificador (antes de calcular) gasta o bcrypt de custo 12 de mentira, como o e-mail inexistente', async () => {
    expect(await verifyPassword('$2y$12$curto', 'x')).toBe(false);
    expect(bcryptVerify).toHaveBeenCalledTimes(1);
    expect(bcryptVerify).not.toHaveBeenCalledWith('x', '$2y$12$curto');
    expect(bcryptVerify).toHaveBeenLastCalledWith('x', expect.stringMatching(BCRYPT_12_FULL));
    expect(verify).toHaveBeenCalledWith(expect.stringMatching(CURRENT_PARAMS), 'x');
  });

  it('bcrypt de custo menor que 12 (ex.: $2y$04$): o de verdade e um de custo 12 de mentira, em paralelo', async () => {
    const low = await bcryptHash('senha-baixa', { cost: 4 });
    expect(await verifyPassword(low, 'senha-baixa')).toBe(true);
    expect(bcryptVerify).toHaveBeenCalledWith('senha-baixa', low);
    expect(bcryptVerify).toHaveBeenCalledWith('senha-baixa', expect.stringMatching(BCRYPT_12));
  });

  it('formato do hash do Laravel: só o $2?$NN$ + 53 caracteres do base64 do bcrypt é bem formado', async () => {
    expect(isWellFormedLegacyHash(LARAVEL_HASH)).toBe(true);
    expect(isWellFormedLegacyHash('$2y$12$curto')).toBe(false);
    expect(isWellFormedLegacyHash(`${LARAVEL_HASH}x`)).toBe(false);
    expect(isWellFormedLegacyHash(`${LARAVEL_HASH.slice(0, -1)}!`)).toBe(false);
    expect(isWellFormedLegacyHash(`$2y$03$${LARAVEL_HASH.slice(7)}`)).toBe(false);
    expect(isWellFormedLegacyHash(`$2b$10$${LARAVEL_HASH.slice(7)}`)).toBe(true);
  });

  it('burnPasswordCheck (e-mail inexistente) gasta um argon2id e um bcrypt de custo 12 e nunca lança', async () => {
    await expect(burnPasswordCheck('qualquer')).resolves.toBeUndefined();
    expect(verify).toHaveBeenCalledWith(expect.stringMatching(CURRENT_PARAMS), 'qualquer');
    expect(bcryptVerify).toHaveBeenCalledWith('qualquer', expect.stringMatching(BCRYPT_12));
  });

  it('e-mail inexistente, hash bcrypt, hash argon2id, bcrypt malformado e bcrypt de custo baixo levam tempos parecidos', async () => {
    const real = await hashPassword('senha-real-1');
    const low = await bcryptHash('senha-baixa', { cost: 4 });
    const malformed = '$2y$12$curto';
    // Aquece (os hashes de referência são gerados na primeira chamada).
    await burnPasswordCheck('x');
    await verifyPassword(LARAVEL_HASH, 'x');
    await verifyPassword(real, 'x');
    const samples: Record<string, number[]> = {
      missing: [],
      legacy: [],
      current: [],
      malformed: [],
      low: [],
    };
    for (let i = 0; i < 5; i++) {
      samples.missing?.push(await elapsed(() => burnPasswordCheck('senha-errada')));
      samples.legacy?.push(await elapsed(() => verifyPassword(LARAVEL_HASH, 'senha-errada')));
      samples.current?.push(await elapsed(() => verifyPassword(real, 'senha-errada')));
      samples.malformed?.push(await elapsed(() => verifyPassword(malformed, 'senha-errada')));
      samples.low?.push(await elapsed(() => verifyPassword(low, 'senha-errada')));
    }
    const medians = Object.fromEntries(
      Object.entries(samples).map(([name, values]) => [name, median(values)]),
    );
    // Sem o bcrypt de mentira, o argon2id (~10 ms), o bcrypt malformado (recusado na hora) e o
    // de custo 4 responderiam em uma fração do bcrypt de custo 12 (~180 ms).
    const reference = medians.legacy ?? 0;
    for (const [name, value] of Object.entries(medians)) {
      expect(Math.min(value, reference) / Math.max(value, reference), name).toBeGreaterThanOrEqual(
        0.6,
      );
    }
  }, 30_000);
});
