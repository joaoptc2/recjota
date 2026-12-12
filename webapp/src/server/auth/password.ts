import 'server-only';
import { hash, parseOptions, verify } from '@node-rs/argon2';
import { hash as hashBcrypt, verify as verifyBcrypt } from '@node-rs/bcrypt';

/**
 * Hash de senha com argon2id (`@node-rs/argon2`).
 *
 * Parâmetros = recomendação mínima da OWASP para argon2id (m=19 MiB, t=2,
 * p=1), os mesmos padrões do pacote, usados também pelo seed e pelas
 * factories. Subir os parâmetros no futuro: `needsRehash` passa a devolver
 * `true` e o login regrava o hash (como o `rehash_on_login` do Laravel,
 * AUTH-305).
 *
 * **Hash bcrypt importado do Laravel** (`$2y$12$…`, passo D4a; ARQUITETURA §4.1): verificado
 * aqui, no ponto único, com `@node-rs/bcrypt`; no primeiro login certo o login o regrava em
 * argon2id (`needsRehash`). **Tempo igual nos três caminhos:** toda conferência gasta, em
 * paralelo, um argon2id e um bcrypt de custo 12 (`LEGACY_BCRYPT_COST`, o `BCRYPT_ROUNDS` do
 * Laravel) — um de verdade, o outro de mentira —, e o e-mail inexistente gasta os dois de
 * mentira (`burnPasswordCheck`). Sem isso, um bcrypt de custo 12 (≈ 180 ms) contra um argon2id
 * (≈ 10 ms) revelaria quem foi importado e ainda não entrou, e o e-mail inexistente (≈ 10 ms)
 * revelaria quem tem conta.
 */

/** `Algorithm.Argon2id` (const enum do pacote; isolatedModules não permite importá-lo). */
const ARGON2ID = 2;

export const PASSWORD_HASH_OPTIONS = Object.freeze({
  algorithm: ARGON2ID,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
});

/** Custo dos hashes bcrypt do Laravel (`BCRYPT_ROUNDS=12` em ../.env.example). */
export const LEGACY_BCRYPT_COST = 12;

const LEGACY_BCRYPT = /^\$2[abxy]\$\d{2}\$/;

export function hashPassword(plain: string): Promise<string> {
  return hash(plain, PASSWORD_HASH_OPTIONS);
}

/** `true` se `hashed` é um hash bcrypt (vindo do Laravel pela importação). */
export function isLegacyHash(hashed: string): boolean {
  return LEGACY_BCRYPT.test(hashed);
}

/**
 * Hash bcrypt bem formado: `$2a$`/`$2b$`/`$2x$`/`$2y$`, custo de 04 a 31 e os 53 caracteres do
 * base64 do bcrypt (sal de 22 + hash de 31), 60 no total — o que o `password_hash` do PHP grava.
 * Fora disso o verificador recusa na hora (o importador avisa).
 */
export function isWellFormedLegacyHash(hashed: string): boolean {
  const match = /^\$2[abxy]\$(\d{2})\$[./A-Za-z0-9]{53}$/.exec(hashed);
  return match !== null && Number(match[1]) >= 4 && Number(match[1]) <= 31;
}

/** Custo de um hash bcrypt (`$2y$12$…` → 12); `null` se não for bcrypt. */
export function legacyHashCost(hashed: string): number | null {
  const match = /^\$2[abxy]\$(\d{2})\$/.exec(hashed);
  return match ? Number(match[1]) : null;
}

let dummyArgon2: Promise<string> | undefined;
let dummyBcrypt: Promise<string> | undefined;

/** Um argon2id com os parâmetros atuais contra um hash de referência (nunca lança). */
async function burnArgon2(plain: string): Promise<void> {
  dummyArgon2 ??= hashPassword('recjota-senha-que-nao-existe');
  try {
    await verify(await dummyArgon2, plain);
  } catch {
    // O hash de referência é sempre válido; nada a fazer.
  }
}

/** Um bcrypt de custo 12 contra o hash de referência (nunca lança). */
async function burnBcrypt(plain: string): Promise<void> {
  dummyBcrypt ??= hashBcrypt('recjota-senha-que-nao-existe', { cost: LEGACY_BCRYPT_COST });
  try {
    await verifyBcrypt(plain, await dummyBcrypt);
  } catch {
    // Referência sempre aceita pelo verificador; nada a fazer.
  }
}

/**
 * Verificação bcrypt que nunca lança e gasta pelo menos um bcrypt de custo 12:
 * - hash malformado (`isWellFormedLegacyHash`: o verificador recusa antes de calcular, com
 *   `false` ou lançando): gasta o bcrypt de mentira e devolve `false` — como o e-mail inexistente;
 * - custo menor que 12 (ex.: `$2y$10$`, `$2y$04$`): o de verdade e o de mentira em paralelo, e o
 *   tempo é o do de custo 12. Custo maior não tem como encurtar (o importador avisa).
 */
async function verifyLegacy(hashed: string, plain: string): Promise<boolean> {
  if (!isWellFormedLegacyHash(hashed)) {
    // O verificador devolve `false` (ou lança) sem calcular nada.
    await burnBcrypt(plain);
    return false;
  }
  const cost = legacyHashCost(hashed) ?? 0;
  const real = (async () => {
    try {
      return await verifyBcrypt(plain, hashed);
    } catch {
      await burnBcrypt(plain);
      return false;
    }
  })();
  if (cost >= LEGACY_BCRYPT_COST) {
    return real;
  }
  const [valid] = await Promise.all([real, burnBcrypt(plain)]);
  return valid;
}

/**
 * Confere a senha. Nunca lança por hash malformado: devolve `false` (o login responde com a
 * mensagem genérica). Os três caminhos — argon2id, bcrypt do Laravel e hash malformado (argon2 ou
 * bcrypt, que gasta como o e-mail inexistente) — fazem o mesmo trabalho: um argon2id e um bcrypt
 * de custo 12, em paralelo, um deles (ou os dois) de mentira.
 */
export async function verifyPassword(hashed: string, plain: string): Promise<boolean> {
  if (isLegacyHash(hashed)) {
    const [, valid] = await Promise.all([burnArgon2(plain), verifyLegacy(hashed, plain)]);
    return valid;
  }
  if (!hashed.startsWith('$argon2')) {
    await burnPasswordCheck(plain);
    return false;
  }
  let valid: boolean;
  try {
    [valid] = await Promise.all([verify(hashed, plain), burnBcrypt(plain)]);
  } catch {
    // O verify recusou o hash malformado (antes de gastar): gasta como o e-mail inexistente.
    await burnPasswordCheck(plain);
    return false;
  }
  return valid;
}

/** `true` quando o hash não é argon2id com os parâmetros atuais (bcrypt do Laravel inclusive). */
export function needsRehash(hashed: string): boolean {
  if (!hashed.startsWith('$argon2id$')) {
    return true;
  }
  try {
    const options = parseOptions(hashed);
    return (
      options.memoryCost !== PASSWORD_HASH_OPTIONS.memoryCost ||
      options.timeCost !== PASSWORD_HASH_OPTIONS.timeCost ||
      options.parallelism !== PASSWORD_HASH_OPTIONS.parallelism ||
      options.outputLen !== PASSWORD_HASH_OPTIONS.outputLen
    );
  } catch {
    return true;
  }
}

/**
 * Gasta o mesmo tempo de uma verificação real quando não há hash verificável: e-mail
 * inexistente (login), hash malformado (`verifyPassword`). Os mesmos dois cálculos dos outros
 * caminhos (argon2id com os parâmetros atuais e bcrypt de custo 12), em paralelo, ambos contra
 * hashes de referência. Assim o tempo de resposta não revela quais e-mails têm conta nem quais
 * ainda têm a senha do Laravel.
 */
export async function burnPasswordCheck(plain: string): Promise<void> {
  await Promise.all([burnArgon2(plain), burnBcrypt(plain)]);
}
