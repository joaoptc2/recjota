import 'server-only';
import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import { getRedis } from '@/server/jobs/queues';
import { sha256Hex } from '@/server/lib/crypto';
import { getEnv } from '@/server/lib/env';
import { RateLimitedError } from '@/server/lib/errors';

/**
 * Limite de tentativas no Redis com **janela deslizante**: cada tentativa é
 * um item de um sorted set (pontuação = instante em ms); só contam as dos
 * últimos `windowMs`. Diferente do `RateLimiter` do Laravel (janela fixa que
 * zera 60 s depois da primeira falha, AUTH-004): aqui a 5ª falha só sai da
 * conta 1 minuto depois dela mesma — decisão registrada em
 * docs/ARQUITETURA.md, seção 4.1.
 *
 * Chave no Redis: `<REDIS_PREFIX>:rl:<limite>:<sha256 da chave>` (o e-mail e
 * o IP não ficam em claro no Redis).
 */

export interface RateLimit {
  /** Nome curto, parte da chave no Redis. */
  name: string;
  max: number;
  windowMs: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * Limites da aplicação (AUTH-004, AUTH-094 a AUTH-096). Os tetos por IP
 * usam chave por rota + IP — no Laravel o `throttle` sem nome somava todas
 * as rotas no mesmo contador por IP (AUTH-095); aqui cada rota tem o seu.
 */
export const RATE_LIMITS = Object.freeze({
  /** Falhas de login por e-mail+IP: a 6ª tentativa é barrada, mesmo com a senha certa. */
  loginFailures: { name: 'login', max: 5, windowMs: MINUTE },
  /** Teto largo de requisições de login por IP. */
  loginRequests: { name: 'login-ip', max: 20, windowMs: MINUTE },
  forgotPassword: { name: 'forgot-password-ip', max: 5, windowMs: MINUTE },
  resetPassword: { name: 'reset-password-ip', max: 5, windowMs: MINUTE },
  acceptInvitation: { name: 'accept-invitation-ip', max: 5, windowMs: MINUTE },
  firstAccess: { name: 'first-access-ip', max: 5, windowMs: MINUTE },
  /** Link mágico de aprovação: 10 requisições por hora por IP. */
  magicLink: { name: 'magic-link-ip', max: 10, windowMs: HOUR },
} satisfies Record<string, RateLimit>);

export interface RateLimitState {
  /** Tentativas contadas na janela atual. */
  attempts: number;
  /** Quantas ainda cabem antes do bloqueio. */
  remaining: number;
  limited: boolean;
  /** Segundos até caber mais uma tentativa (0 se não está bloqueado). */
  retryAfterSeconds: number;
}

interface Options {
  now?: number;
  redis?: Redis;
}

export function rateLimitKey(limit: RateLimit, key: string): string {
  return `${getEnv().REDIS_PREFIX}:rl:${limit.name}:${sha256Hex(key)}`;
}

/** Chave do limite de login: e-mail em minúsculas, sem acentos, + IP (AUTH-203). */
export function loginThrottleKey(email: string, ip: string): string {
  const normalized = email.trim().toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  return `${normalized}|${ip}`;
}

// Descarta o que saiu da janela e devolve [quantidade, pontuação do item que
// precisa vencer para liberar uma vaga] (ou -1 se ainda há vaga).
const INSPECT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[1]) - tonumber(ARGV[2]))
local count = redis.call('ZCARD', KEYS[1])
local max = tonumber(ARGV[3])
if count >= max then
  local item = redis.call('ZRANGE', KEYS[1], count - max, count - max, 'WITHSCORES')
  return {count, item[2]}
end
return {count, '-1'}
`;

// Registra uma tentativa sem conferir o limite (falha de login).
const HIT = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[1]) - tonumber(ARGV[2]))
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[3])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return redis.call('ZCARD', KEYS[1])
`;

// Confere e registra numa operação atômica (tetos por requisição). Tentativa
// barrada não conta, como no `throttle` do Laravel.
const CONSUME = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[1]) - tonumber(ARGV[2]))
local count = redis.call('ZCARD', KEYS[1])
local max = tonumber(ARGV[3])
if count >= max then
  local item = redis.call('ZRANGE', KEYS[1], count - max, count - max, 'WITHSCORES')
  return {0, count, item[2]}
end
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return {1, count + 1, '-1'}
`;

function member(now: number): string {
  return `${now}-${randomBytes(6).toString('hex')}`;
}

function retryAfter(blockingScore: string, limit: RateLimit, now: number): number {
  const score = Number(blockingScore);
  if (!Number.isFinite(score) || score < 0) {
    return 0;
  }
  return Math.max(1, Math.ceil((score + limit.windowMs - now) / 1000));
}

function state(limit: RateLimit, attempts: number, blockingScore: string, now: number) {
  const retryAfterSeconds = retryAfter(blockingScore, limit, now);
  return {
    attempts,
    remaining: Math.max(0, limit.max - attempts),
    limited: retryAfterSeconds > 0,
    retryAfterSeconds,
  } satisfies RateLimitState;
}

/** Estado atual do limite, sem registrar tentativa. */
export async function inspectRateLimit(
  limit: RateLimit,
  key: string,
  options: Options = {},
): Promise<RateLimitState> {
  const now = options.now ?? Date.now();
  const redis = options.redis ?? getRedis();
  const [count, score] = (await redis.eval(
    INSPECT,
    1,
    rateLimitKey(limit, key),
    now,
    limit.windowMs,
    limit.max,
  )) as [number, string];
  return state(limit, Number(count), String(score), now);
}

/** Registra uma tentativa (ex.: falha de login) e devolve quantas há na janela. */
export async function hitRateLimit(
  limit: RateLimit,
  key: string,
  options: Options = {},
): Promise<number> {
  const now = options.now ?? Date.now();
  const redis = options.redis ?? getRedis();
  const count = await redis.eval(
    HIT,
    1,
    rateLimitKey(limit, key),
    now,
    limit.windowMs,
    member(now),
  );
  return Number(count);
}

/** Zera o limite (login bem-sucedido). */
export async function clearRateLimit(
  limit: RateLimit,
  key: string,
  options: Options = {},
): Promise<void> {
  await (options.redis ?? getRedis()).del(rateLimitKey(limit, key));
}

/** Confere e, se couber, registra a tentativa numa operação só. */
export async function consumeRateLimit(
  limit: RateLimit,
  key: string,
  options: Options = {},
): Promise<RateLimitState> {
  const now = options.now ?? Date.now();
  const redis = options.redis ?? getRedis();
  const [allowed, count, score] = (await redis.eval(
    CONSUME,
    1,
    rateLimitKey(limit, key),
    now,
    limit.windowMs,
    limit.max,
    member(now),
  )) as [number, number, string];
  if (Number(allowed) === 1) {
    return {
      attempts: Number(count),
      remaining: Math.max(0, limit.max - Number(count)),
      limited: false,
      retryAfterSeconds: 0,
    };
  }
  return state(limit, Number(count), String(score), now);
}

/**
 * Teto por requisição: registra a tentativa ou lança `RateLimitedError` (a
 * interface mostra a mensagem da página 429, AUTH-130).
 */
export async function throttle(
  limit: RateLimit,
  key: string,
  options: Options = {},
): Promise<void> {
  const result = await consumeRateLimit(limit, key, options);
  if (result.limited) {
    throw new RateLimitedError(result.retryAfterSeconds, TOO_MANY_REQUESTS_MESSAGE);
  }
}

/** Texto da página 429 do Laravel (AUTH-130), numa frase só. */
export const TOO_MANY_REQUESTS_MESSAGE =
  'Muitas tentativas em pouco tempo. O sistema limita tentativas seguidas para proteger a sua conta: aguarde um minuto e tente novamente.';
