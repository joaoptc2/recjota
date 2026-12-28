import 'server-only';
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { getRedis, whenRedisReady } from '@/server/jobs/queues';
import { safeEqual, sha256Hex } from '@/server/lib/crypto';
import { getEnv } from '@/server/lib/env';
import { OAUTH_STATE_LENGTH, OAUTH_STATE_TTL_MINUTES } from '@/shared/rules/integrations';

/**
 * Pedido de autorização do Instagram em andamento (a sessão `instagram_oauth` do Laravel,
 * INSTAGRAM-029, INSTAGRAM-030, INSTAGRAM-380; ARQUITETURA, seção 24).
 *
 * O `state` tem 40 caracteres alfanuméricos aleatórios (`Str::random(40)`). No Redis fica só o
 * SHA-256 dele, na chave, com o pedido: usuário, **sessão** (a linha em `sessions`), cliente,
 * conta a reconectar e validade de 15 minutos (o TTL da chave é o mesmo). O callback **retira**
 * o pedido (`GETDEL`, atômico): vale uma única tentativa, mesmo que falhe adiante, e dois
 * callbacks com o mesmo `state` ao mesmo tempo não passam os dois. Guardar por `state` (e não
 * um pedido por sessão) deixa duas autorizações em abas diferentes concluírem cada uma a sua.
 */

const STATE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const STATE_PATTERN = new RegExp(`^[A-Za-z0-9]{${OAUTH_STATE_LENGTH}}$`);

const pendingSchema = z.object({
  stateHash: z.string(),
  userId: z.number().int().positive(),
  sessionId: z.number().int().positive(),
  clientId: z.number().int().positive(),
  socialAccountId: z.number().int().positive().nullable(),
  expiresAt: z.number().int(),
});

export type PendingAuthorization = z.infer<typeof pendingSchema>;

export function generateOAuthState(): string {
  let state = '';
  for (let index = 0; index < OAUTH_STATE_LENGTH; index += 1) {
    state += STATE_ALPHABET[randomInt(STATE_ALPHABET.length)];
  }
  return state;
}

function stateKey(stateHash: string): string {
  return `${getEnv().REDIS_PREFIX}:oauth:instagram:${stateHash}`;
}

/** Guarda o pedido; lança `ServiceUnavailableError` (503) com o Redis fora. */
export async function storePendingAuthorization(
  state: string,
  pending: Omit<PendingAuthorization, 'stateHash' | 'expiresAt'>,
  now: Date,
): Promise<void> {
  const stateHash = sha256Hex(state);
  const record: PendingAuthorization = {
    ...pending,
    stateHash,
    expiresAt: now.getTime() + OAUTH_STATE_TTL_MINUTES * 60_000,
  };
  const redis = getRedis();
  await whenRedisReady(redis);
  await redis.set(stateKey(stateHash), JSON.stringify(record), 'EX', OAUTH_STATE_TTL_MINUTES * 60);
}

/**
 * Retira o pedido do `state` recebido (uso único). `null` quando o `state` não tem o formato,
 * não existe (expirado, já usado, inventado) ou o registro não confere. A conferência final
 * do hash é em tempo constante.
 */
export async function takePendingAuthorization(
  state: unknown,
): Promise<PendingAuthorization | null> {
  if (typeof state !== 'string' || !STATE_PATTERN.test(state)) {
    return null;
  }
  const stateHash = sha256Hex(state);
  const redis = getRedis();
  await whenRedisReady(redis);
  const raw = await redis.getdel(stateKey(stateHash));
  if (raw === null) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = pendingSchema.safeParse(parsed);
  if (!result.success || !safeEqual(result.data.stateHash, stateHash)) {
    return null;
  }
  return result.data;
}
