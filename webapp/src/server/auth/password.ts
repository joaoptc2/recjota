import 'server-only';
import { hash, parseOptions, verify } from '@node-rs/argon2';

/**
 * Hash de senha com argon2id (`@node-rs/argon2`).
 *
 * Parâmetros = recomendação mínima da OWASP para argon2id (m=19 MiB, t=2,
 * p=1), os mesmos padrões do pacote, usados também pelo seed e pelas
 * factories. Subir os parâmetros no futuro: `needsRehash` passa a devolver
 * `true` e o login regrava o hash (como o `rehash_on_login` do Laravel,
 * AUTH-305).
 *
 * Hashes bcrypt (`$2y$...`) vindos da importação do Laravel são reconhecidos
 * mas não verificados (decisão em docs/ARQUITETURA.md, seção 4.1): o usuário
 * recebe a mensagem genérica de credencial errada e usa "Esqueci a senha".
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

const LEGACY_BCRYPT = /^\$2[abxy]\$\d{2}\$/;

export function hashPassword(plain: string): Promise<string> {
  return hash(plain, PASSWORD_HASH_OPTIONS);
}

/** `true` se `hashed` é um hash bcrypt do Laravel (não verificável aqui). */
export function isLegacyHash(hashed: string): boolean {
  return LEGACY_BCRYPT.test(hashed);
}

/**
 * Confere a senha. Nunca lança por hash malformado ou legado: devolve
 * `false` (o login responde com a mensagem genérica). Hash legado (bcrypt
 * do Laravel) ou malformado gasta o mesmo tempo de uma verificação real
 * (`burnPasswordCheck`): sem isso, depois da importação, o e-mail de cada
 * usuário com hash bcrypt responderia mais rápido que um e-mail inexistente.
 */
export async function verifyPassword(hashed: string, plain: string): Promise<boolean> {
  if (!hashed.startsWith('$argon2')) {
    await burnPasswordCheck(plain);
    return false;
  }
  try {
    return await verify(hashed, plain);
  } catch {
    await burnPasswordCheck(plain);
    return false;
  }
}

/** `true` quando o hash não é argon2id com os parâmetros atuais. */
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

let dummyHash: Promise<string> | undefined;

/**
 * Gasta o mesmo tempo de uma verificação real (argon2id com os parâmetros
 * atuais) quando não há hash verificável: e-mail inexistente (login), hash
 * legado ou malformado (`verifyPassword`). Assim o tempo de resposta não
 * revela quais e-mails têm conta. Chama o `verify` do argon2 direto, sem
 * passar por `verifyPassword`.
 */
export async function burnPasswordCheck(plain: string): Promise<void> {
  dummyHash ??= hashPassword('recjota-senha-que-nao-existe');
  try {
    await verify(await dummyHash, plain);
  } catch {
    // O hash de referência é sempre válido; nada a fazer.
  }
}
