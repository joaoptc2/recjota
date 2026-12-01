import 'server-only';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { decodeAppKey, getEnv } from './env';

/**
 * Criptografia da aplicação, toda derivada da APP_KEY (32 bytes).
 *
 * - Segredos em repouso (tokens de API): AES-256-GCM com chave derivada por
 *   HKDF para o propósito "encrypt".
 * - Assinaturas (URLs assinadas, cookies): HMAC-SHA256 com chave derivada para
 *   o propósito "hmac".
 * Trocar a APP_KEY invalida segredos cifrados e assinaturas existentes.
 */

const CIPHER = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const FORMAT_VERSION = 'v1';

export type KeyPurpose = 'encrypt' | 'hmac' | (string & {});

const derivedKeys = new Map<string, Buffer>();
let derivedFrom: string | undefined;

/** Chave de 32 bytes derivada da APP_KEY para um propósito (HKDF-SHA256). */
export function deriveKey(purpose: KeyPurpose, appKey: string = getEnv().APP_KEY): Buffer {
  if (derivedFrom !== appKey) {
    derivedKeys.clear();
    derivedFrom = appKey;
  }
  let key = derivedKeys.get(purpose);
  if (key === undefined) {
    key = Buffer.from(
      hkdfSync('sha256', decodeAppKey(appKey), Buffer.alloc(0), `recjota:${purpose}`, 32),
    );
    derivedKeys.set(purpose, key);
  }
  return key;
}

export class DecryptionError extends Error {
  constructor(message = 'Não foi possível decifrar o valor: chave diferente ou dado corrompido.') {
    super(message);
    this.name = 'DecryptionError';
  }
}

/**
 * Cifra um texto com AES-256-GCM. Saída: `v1.<iv>.<cifra>.<tag>` em base64url.
 * Cada chamada usa IV aleatório, então o mesmo texto gera saídas diferentes.
 */
export function encryptSecret(plaintext: string, key: Buffer = deriveKey('encrypt')): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER, key, iv, { authTagLength: TAG_BYTES });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [FORMAT_VERSION, iv, encrypted, tag]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
    .join('.');
}

/** Decifra o que `encryptSecret` produziu. Lança `DecryptionError` se adulterado ou chave errada. */
export function decryptSecret(payload: string, key: Buffer = deriveKey('encrypt')): string {
  const parts = payload.split('.');
  if (parts.length !== 4 || parts[0] !== FORMAT_VERSION) {
    throw new DecryptionError('Formato de segredo cifrado desconhecido.');
  }
  const [, ivPart = '', dataPart = '', tagPart = ''] = parts;
  const iv = Buffer.from(ivPart, 'base64url');
  const data = Buffer.from(dataPart, 'base64url');
  const tag = Buffer.from(tagPart, 'base64url');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new DecryptionError('Formato de segredo cifrado inválido.');
  }
  try {
    const decipher = createDecipheriv(CIPHER, key, iv, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch (error) {
    const failure = new DecryptionError();
    failure.cause = error;
    throw failure;
  }
}

/** SHA-256 em hexadecimal (64 caracteres). Usado para guardar tokens só em hash. */
export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

/** Token aleatório seguro para URL (base64url, sem padding). 32 bytes → 43 caracteres. */
export function randomToken(bytes = 32): string {
  if (!Number.isInteger(bytes) || bytes < 16) {
    throw new RangeError('randomToken precisa de pelo menos 16 bytes.');
  }
  return randomBytes(bytes).toString('base64url');
}

export type SignatureEncoding = 'hex' | 'base64url';

/**
 * HMAC-SHA256 de `data`. Sem `key`, usa a chave derivada da APP_KEY.
 * Para webhooks (ex.: X-Hub-Signature-256 do Instagram) passe o segredo do app.
 */
export function hmacSign(
  data: string | Buffer,
  key: string | Buffer = deriveKey('hmac'),
  encoding: SignatureEncoding = 'hex',
): string {
  return createHmac('sha256', key).update(data).digest(encoding);
}

/** Verifica um HMAC em tempo constante. Assinatura malformada devolve `false`. */
export function hmacVerify(
  data: string | Buffer,
  signature: string,
  key: string | Buffer = deriveKey('hmac'),
  encoding: SignatureEncoding = 'hex',
): boolean {
  const expected = Buffer.from(hmacSign(data, key, encoding), encoding);
  const given = Buffer.from(signature, encoding);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Compara duas strings em tempo constante (ex.: token de verificação de webhook). */
export function safeEqual(a: string, b: string): boolean {
  const left = createHash('sha256').update(a).digest();
  const right = createHash('sha256').update(b).digest();
  return timingSafeEqual(left, right) && a.length === b.length;
}
