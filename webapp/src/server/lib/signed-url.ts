import 'server-only';
import type { z } from 'zod';
import { deriveKey, hmacSign, hmacVerify } from './crypto';
import { getEnv } from './env';

/**
 * Tokens assinados com expiração (HMAC-SHA256 com chave derivada da APP_KEY).
 * Formato: `<corpo>.<assinatura>`, ambos base64url — seguro para URL.
 * O corpo carrega o propósito (ex.: 'media'), o vencimento e o payload; um
 * token de um propósito não vale para outro.
 *
 * Uso típico: `/m/<token>` para a Meta baixar a mídia sem login.
 */

export type SignExpiry = { expiresInSeconds: number } | { expiresAt: Date };

export type SignOptions = SignExpiry & {
  /** Para que serve o token (ex.: 'media'). Conferido na verificação. */
  purpose: string;
  now?: Date;
};

export type VerifyFailure =
  | 'malformed'
  | 'invalid_signature'
  | 'wrong_purpose'
  | 'expired'
  | 'invalid_payload';

export type VerifyResult<T> =
  | { ok: true; payload: T; expiresAt: Date }
  | { ok: false; reason: VerifyFailure };

export interface VerifyOptions<T> {
  purpose: string;
  now?: Date;
  /** Valida o formato do payload; falha vira `invalid_payload`. */
  schema?: z.ZodType<T>;
}

interface SignedBody {
  p: string;
  e: number;
  d: unknown;
}

function signingKey(): Buffer {
  return deriveKey('signed-url');
}

function expiryUnixSeconds(options: SignOptions): number {
  const now = options.now ?? new Date();
  if ('expiresAt' in options) {
    return Math.floor(options.expiresAt.getTime() / 1000);
  }
  if (!Number.isFinite(options.expiresInSeconds) || options.expiresInSeconds <= 0) {
    throw new RangeError('expiresInSeconds precisa ser um número positivo.');
  }
  return Math.floor(now.getTime() / 1000) + Math.floor(options.expiresInSeconds);
}

/** Assina `payload` (serializável em JSON) com propósito e vencimento. */
export function signPayload(payload: unknown, options: SignOptions): string {
  if (options.purpose.trim() === '') {
    throw new Error('Informe o propósito do token assinado.');
  }
  const body: SignedBody = { p: options.purpose, e: expiryUnixSeconds(options), d: payload };
  const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  return `${encoded}.${hmacSign(encoded, signingKey(), 'base64url')}`;
}

/** Verifica assinatura, propósito, vencimento e (opcionalmente) o formato do payload. */
export function verifySignedPayload<T = unknown>(
  token: string,
  options: VerifyOptions<T>,
): VerifyResult<T> {
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: 'malformed' };
  }
  const [encoded, signature] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(encoded) || !/^[A-Za-z0-9_-]+$/.test(signature)) {
    return { ok: false, reason: 'malformed' };
  }
  if (!hmacVerify(encoded, signature, signingKey(), 'base64url')) {
    return { ok: false, reason: 'invalid_signature' };
  }

  let body: SignedBody;
  try {
    body = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SignedBody;
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (typeof body !== 'object' || body === null || typeof body.e !== 'number') {
    return { ok: false, reason: 'malformed' };
  }
  if (body.p !== options.purpose) {
    return { ok: false, reason: 'wrong_purpose' };
  }
  const now = options.now ?? new Date();
  if (Math.floor(now.getTime() / 1000) >= body.e) {
    return { ok: false, reason: 'expired' };
  }

  let payload = body.d as T;
  if (options.schema) {
    const parsed = options.schema.safeParse(body.d);
    if (!parsed.success) {
      return { ok: false, reason: 'invalid_payload' };
    }
    payload = parsed.data;
  }
  return { ok: true, payload, expiresAt: new Date(body.e * 1000) };
}

/** URL absoluta `APP_URL + pathPrefix + '/' + token`. Ex.: signedUrl('/m', { ulid }, {...}). */
export function signedUrl(pathPrefix: string, payload: unknown, options: SignOptions): string {
  const base = getEnv().APP_URL;
  const prefix = `/${pathPrefix.replace(/^\/+|\/+$/g, '')}`;
  return `${base}${prefix === '/' ? '' : prefix}/${signPayload(payload, options)}`;
}
