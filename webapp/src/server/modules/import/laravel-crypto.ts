import 'server-only';
import { createDecipheriv, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Decifra o que o cast `encrypted` do Laravel gravou (`Crypt::encryptString`, o
 * `Illuminate\Encryption\Encrypter` com `cipher` AES-256-CBC de `config/app.php`): base64 de um
 * JSON `{iv, value, mac, tag}`, com `value` = base64 da cifra AES-256-CBC (PKCS#7) e `mac` =
 * HMAC-SHA256 em hex de `iv . value` (os dois em base64, como texto) com a chave. O MAC é
 * conferido antes de decifrar, em tempo constante (`hash_equals` no PHP, `timingSafeEqual`
 * aqui), com a chave atual e depois as anteriores (`APP_PREVIOUS_KEYS`), na ordem do
 * `getAllKeys()` do Encrypter. O cast `encrypted` não serializa (`encryptString`); o
 * `encrypted:array` grava o JSON do array como texto.
 *
 * Nenhuma mensagem leva a chave, o payload ou o texto decifrado.
 */

export type LaravelDecryptFailure = 'payload' | 'mac' | 'decrypt';

export class LaravelDecryptError extends Error {
  constructor(readonly reason: LaravelDecryptFailure) {
    super(
      reason === 'mac'
        ? 'O MAC do valor cifrado não confere com a LARAVEL_APP_KEY (nem com as chaves anteriores).'
        : reason === 'payload'
          ? 'O valor cifrado não está no formato do Laravel (base64 de {iv, value, mac}).'
          : 'O valor cifrado não pôde ser decifrado com a LARAVEL_APP_KEY.',
    );
    this.name = 'LaravelDecryptError';
  }
}

export class LaravelKeyError extends Error {
  constructor(which: string) {
    super(
      `${which} inválida: use o valor do .env do Laravel ("base64:" seguido de 32 bytes em base64, ou 32 caracteres).`,
    );
    this.name = 'LaravelKeyError';
  }
}

const KEY_BYTES = 32;
const IV_BYTES = 16;

/** Chave do `.env` do Laravel (`base64:…` como o `key:generate` grava, ou 32 caracteres crus). */
export function parseLaravelKey(value: string, which = 'LARAVEL_APP_KEY'): Buffer {
  const trimmed = value.trim();
  const key = trimmed.startsWith('base64:')
    ? Buffer.from(trimmed.slice('base64:'.length), 'base64')
    : Buffer.from(trimmed, 'utf8');
  if (key.length !== KEY_BYTES) {
    throw new LaravelKeyError(which);
  }
  return key;
}

/** A chave atual e as anteriores (`APP_PREVIOUS_KEYS`, separadas por vírgula), na ordem do Laravel. */
export function parseLaravelKeys(appKey: string, previousKeys = ''): Buffer[] {
  const previous = previousKeys
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '')
    .map((item, index) => parseLaravelKey(item, `LARAVEL_PREVIOUS_KEYS (posição ${index + 1})`));
  return [parseLaravelKey(appKey), ...previous];
}

interface Payload {
  iv: string;
  value: string;
  mac: string;
  tag?: string;
}

function parsePayload(payload: string): Payload {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
  } catch {
    throw new LaravelDecryptError('payload');
  }
  const record = decoded as Record<string, unknown> | null;
  if (
    record === null ||
    typeof record !== 'object' ||
    typeof record.iv !== 'string' ||
    typeof record.value !== 'string' ||
    typeof record.mac !== 'string' ||
    (record.tag !== undefined && record.tag !== null && typeof record.tag !== 'string')
  ) {
    throw new LaravelDecryptError('payload');
  }
  // AES-256-CBC não usa tag: o Laravel grava "" (e recusa tag não vazia num cipher sem AEAD).
  if (typeof record.tag === 'string' && record.tag !== '') {
    throw new LaravelDecryptError('payload');
  }
  if (Buffer.from(record.iv, 'base64').length !== IV_BYTES) {
    throw new LaravelDecryptError('payload');
  }
  return record as unknown as Payload;
}

/** O MAC como o `hash_hmac('sha256', …)` do PHP o grava: 64 dígitos hex minúsculos, nada mais. */
const MAC_HEX = /^[0-9a-f]{64}$/;

function macMatches(payload: Payload, key: Buffer): boolean {
  // O `hash_equals` do Laravel compara o texto: maiúsculas ou sobra depois dos 64 dígitos não
  // conferem. O `Buffer.from(…, 'hex')` aceitaria as duas coisas (e pararia no primeiro
  // caractere que não é hex), então o formato é conferido antes.
  if (!MAC_HEX.test(payload.mac)) {
    return false;
  }
  const expected = createHmac('sha256', key)
    .update(payload.iv + payload.value)
    .digest();
  // A comparação é em tempo constante.
  return timingSafeEqual(Buffer.from(payload.mac, 'hex'), expected);
}

/**
 * O texto decifrado parece uma serialização do PHP (`s:17:"…";`, `i:1;`, `a:2:{…}`, `O:8:"…"`,
 * `b:1;`, `d:1.5;`, `N;`)? O cast `encrypted` usa `encryptString` (sem serializar); um valor
 * gravado com `Crypt::encrypt()` volta serializado, e o Laravel o usava assim mesmo (o
 * importador avisa e grava como está).
 */
export function looksPhpSerialized(text: string): boolean {
  return /^(?:N;$|[sibadO]:[0-9.eE+-]*[:;])/.test(text);
}

/**
 * `Crypt::decryptString`: confere o MAC com cada chave (atual, depois as anteriores) e decifra
 * com a primeira que confere. Lança `LaravelDecryptError` (`mac` quando nenhuma chave confere).
 */
export function decryptLaravelString(payload: string, keys: readonly Buffer[]): string {
  const parsed = parsePayload(payload);
  const iv = Buffer.from(parsed.iv, 'base64');
  for (const key of keys) {
    if (!macMatches(parsed, key)) {
      continue;
    }
    try {
      const decipher = createDecipheriv('aes-256-cbc', key, iv);
      return Buffer.concat([
        decipher.update(Buffer.from(parsed.value, 'base64')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new LaravelDecryptError('decrypt');
    }
  }
  throw new LaravelDecryptError('mac');
}
