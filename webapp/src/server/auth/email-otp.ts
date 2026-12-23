import 'server-only';
import { randomInt } from 'node:crypto';
import { deriveKey, hmacSign, hmacVerify } from '@/server/lib/crypto';
import { RateLimitedError } from '@/server/lib/errors';
import {
  RATE_LIMITS,
  type RateLimitReservation,
  rateLimitIp,
  reserveRateLimit,
} from './rate-limit';

/**
 * Código por e-mail (ESPEC-FASES-2-4, A.5; passo C2): o núcleo que as áreas usam para confirmar um
 * e-mail com um código de 6 números — aceite do orçamento, assinatura do contrato e assinatura pela
 * agência (Fase 3); depois o PIN por e-mail da galeria e a autorização de imagem. Cada área guarda
 * os desafios na sua tabela, com as colunas de `otpChallengeColumns()`.
 *
 * - O código nunca é gravado: só `otpHmac(ulidDoDesafio, código)` com uma chave derivada só para
 *   isso (`deriveKey('email-otp')`). Um SHA-256 puro de 6 dígitos se quebraria offline em
 *   milissegundos; com o HMAC, quem lê o banco sem a `APP_KEY` não tira o código.
 * - Vale 10 minutos, aceita 5 tentativas (a 5ª errada trava o desafio), é de uso único, e um código
 *   novo invalida os abertos do mesmo alvo. Reenvio só 60 s depois do último.
 * - A conferência é em tempo constante (`hmacVerify`).
 * - **O erro confirma a contagem**: `verifyOtp` devolve um valor (não lança), para a área gravar
 *   `attempts + 1` e confirmar a transação; a ação responde 422 com as tentativas restantes.
 * - O código vai só no corpo do e-mail `email-otp` (sensível: o job sai do Redis ao terminar), nunca
 *   no assunto nem no log; nos dados e nos objetos a chave é `otpCode` (o logger redige `otp`, e
 *   `code` só com 32 caracteres ou mais).
 */

/** Validade do código (10 minutos). */
export const OTP_TTL_MS = 10 * 60_000;
/** Tentativas por código: a 5ª errada trava. */
export const OTP_MAX_ATTEMPTS = 5;
/** Intervalo mínimo entre dois envios para o mesmo alvo (60 s). */
export const OTP_RESEND_INTERVAL_MS = 60_000;
/** Dígitos do código. */
export const OTP_LENGTH = 6;

const OTP_KEY_PURPOSE = 'email-otp';
const OTP_PATTERN = /^\d{6}$/;

/** Código novo de 6 dígitos, com zeros à esquerda ("004213"), de `randomInt` (CSPRNG). */
export function createOtpCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(OTP_LENGTH, '0');
}

/** O código tem a forma de um código (6 dígitos)? */
export function isOtpCodeShape(value: unknown): value is string {
  return typeof value === 'string' && OTP_PATTERN.test(value);
}

/** HMAC do código, amarrado ao ULID do desafio (o mesmo código noutro desafio dá outro HMAC). */
export function otpHmac(challengeUlid: string, code: string): string {
  return hmacSign(`${challengeUlid}:${code}`, deriveKey(OTP_KEY_PURPOSE));
}

/** Quando vence um código emitido em `now`. */
export function otpExpiresAt(now: Date): Date {
  return new Date(now.getTime() + OTP_TTL_MS);
}

/**
 * Segundos até poder pedir outro código para o mesmo alvo (0 = já pode). `lastSentAt` é o
 * `created_at` do desafio mais recente do alvo (ou `null`, sem nenhum).
 */
export function otpResendWaitSeconds(lastSentAt: Date | null, now: Date): number {
  if (lastSentAt === null) {
    return 0;
  }
  const remainingMs = lastSentAt.getTime() + OTP_RESEND_INTERVAL_MS - now.getTime();
  return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
}

/** Espera do reenvio no formato da tela ("0:45"). */
export function formatOtpWait(seconds: number): string {
  const total = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** O que `verifyOtp` precisa do desafio (as colunas de `otpChallengeColumns()` mais o ULID). */
export interface OtpChallengeState {
  ulid: string;
  codeHmac: string | null;
  expiresAt: Date;
  attempts: number;
  maxAttempts: number;
  lockedAt: Date | null;
  invalidatedAt: Date | null;
  verifiedAt: Date | null;
  consumedAt: Date | null;
}

/**
 * Resultado da conferência. Em `wrong`, `attempts` é o novo total a gravar e `locked` diz se esta
 * tentativa travou o desafio (a 5ª errada): a área grava `attempts` (e `locked_at`) e confirma a
 * transação. `expired` cobre também o código substituído por um novo (`superseded`) — para quem
 * digita, os dois pedem "Enviar outro código".
 */
export type OtpVerification =
  | { kind: 'ok' }
  | { kind: 'wrong'; attempts: number; remaining: number; locked: boolean }
  | { kind: 'expired'; superseded: boolean }
  | { kind: 'locked' }
  | { kind: 'consumed' };

/**
 * Confere o código digitado contra o desafio, nesta ordem: já usado → travado → substituído ou
 * vencido (`now >= expires_at`) → certo ou errado. Nada aqui grava: a área aplica o resultado na
 * mesma transação em que travou o desafio (`FOR UPDATE`). Código fora do formato conta como errado.
 */
export function verifyOtp(row: OtpChallengeState, code: string, now: Date): OtpVerification {
  if (row.consumedAt !== null || row.verifiedAt !== null) {
    return { kind: 'consumed' };
  }
  if (row.lockedAt !== null || row.attempts >= row.maxAttempts) {
    return { kind: 'locked' };
  }
  if (row.invalidatedAt !== null || row.codeHmac === null) {
    return { kind: 'expired', superseded: true };
  }
  if (now.getTime() >= row.expiresAt.getTime()) {
    return { kind: 'expired', superseded: false };
  }
  const matches =
    isOtpCodeShape(code) &&
    hmacVerify(`${row.ulid}:${code}`, row.codeHmac, deriveKey(OTP_KEY_PURPOSE));
  if (matches) {
    return { kind: 'ok' };
  }
  const attempts = row.attempts + 1;
  const remaining = Math.max(0, row.maxAttempts - attempts);
  return { kind: 'wrong', attempts, remaining, locked: remaining === 0 };
}

// ---------------------------------------------------------------------------
// Limites compartilhados do envio e da conferência (A.5)

export interface OtpSendLimitKeys {
  /** O alvo do código: o link, o signatário ou o desafio do portal (`otpSendLink`). */
  target: string;
  /** O e-mail que recebe (`otpSendEmail`, em minúsculas). */
  email: string;
  /** O IP de quem pede (`otpSendIp`, /64 no IPv6). */
  ip: string;
}

/** As vagas reservadas de um envio de código: `release()` devolve todas (validação que falhou). */
export interface OtpSendReservation {
  release(): Promise<void>;
}

/**
 * Reserva as três vagas do envio de código — por alvo (3 a cada 15 min), por e-mail (6 por hora) e
 * por IP (10 por hora) — antes de qualquer trabalho. Uma recusada devolve as já reservadas e lança
 * `RateLimitedError` com a maior espera; Redis fora lança `ServiceUnavailableError` (503, falha
 * fechada). Quem chama devolve as vagas (`release`) quando a validação da entrada falha: o erro de
 * digitação não gasta o limite.
 */
export async function reserveOtpSendLimits(
  keys: OtpSendLimitKeys,
  message?: (retryAfterSeconds: number) => string,
): Promise<OtpSendReservation> {
  const plan: Array<[(typeof RATE_LIMITS)[keyof typeof RATE_LIMITS], string]> = [
    [RATE_LIMITS.otpSendLink, keys.target],
    [RATE_LIMITS.otpSendEmail, keys.email.trim().toLowerCase()],
    [RATE_LIMITS.otpSendIp, rateLimitIp(keys.ip)],
  ];
  const reserved: RateLimitReservation[] = [];
  const releaseAll = async () => {
    await Promise.all(reserved.map((reservation) => reservation.release()));
  };
  for (const [limit, key] of plan) {
    let reservation: RateLimitReservation;
    try {
      reservation = await reserveRateLimit(limit, key);
    } catch (error) {
      await releaseAll().catch(() => undefined);
      throw error;
    }
    if (reservation.limited) {
      await releaseAll().catch(() => undefined);
      throw new RateLimitedError(
        reservation.retryAfterSeconds,
        message?.(reservation.retryAfterSeconds),
      );
    }
    reserved.push(reservation);
  }
  return { release: releaseAll };
}

/**
 * Reserva a vaga da conferência por IP (20 a cada 15 min). A conferência errada conta (é o que o
 * limite segura); quem chama devolve a vaga só quando a entrada nem chegou a ser conferida.
 */
export async function reserveOtpVerifyLimit(
  ip: string,
  message?: (retryAfterSeconds: number) => string,
): Promise<RateLimitReservation> {
  const reservation = await reserveRateLimit(RATE_LIMITS.otpVerifyIp, rateLimitIp(ip));
  if (reservation.limited) {
    throw new RateLimitedError(
      reservation.retryAfterSeconds,
      message?.(reservation.retryAfterSeconds),
    );
  }
  return reservation;
}
