import 'server-only';
import { z } from 'zod';
import { getRedis, whenRedisReady } from '@/server/jobs/queues';
import { safeEqual, sha256Hex } from '@/server/lib/crypto';
import { getEnv } from '@/server/lib/env';
import { CloudProvider } from '@/shared/enums/cloud-provider';
import { OAUTH_STATE_LENGTH, OAUTH_STATE_TTL_MINUTES } from '@/shared/rules/integrations';

export { generateOAuthState } from '@/server/modules/instagram/oauth-state';

/**
 * Pedido de autorização de nuvem em andamento (a sessão `cloud_oauth` do Laravel, MIDIA-059,
 * MIDIA-060, MIDIA-265, MIDIA-354; ARQUITETURA, seção 26). Mesmo desenho do Instagram
 * (seção 24): `state` de 40 caracteres aleatórios; no Redis só o SHA-256 dele, na chave, com
 * usuário, **sessão**, cliente, **provedor** e validade de 15 min (TTL igual). O callback
 * **retira** o pedido (`GETDEL`, uso único e atômico) e confere o hash em tempo constante. Um
 * pedido por `state`, não um por sessão: abrir outra conexão (outra aba, outro provedor,
 * "Reconectar") não invalida a primeira (no Laravel a chave da sessão era sobrescrita,
 * MIDIA-354).
 */

const STATE_PATTERN = new RegExp(`^[A-Za-z0-9]{${OAUTH_STATE_LENGTH}}$`);

const pendingSchema = z.object({
  stateHash: z.string(),
  userId: z.number().int().positive(),
  sessionId: z.number().int().positive(),
  clientId: z.number().int().positive(),
  provider: z.enum(CloudProvider.values),
  expiresAt: z.number().int(),
});

export type PendingCloudAuthorization = z.infer<typeof pendingSchema>;

function stateKey(stateHash: string): string {
  return `${getEnv().REDIS_PREFIX}:oauth:cloud:${stateHash}`;
}

/** Guarda o pedido; lança `ServiceUnavailableError` (503) com o Redis fora. */
export async function storePendingCloudAuthorization(
  state: string,
  pending: Omit<PendingCloudAuthorization, 'stateHash' | 'expiresAt'>,
  now: Date,
): Promise<void> {
  const stateHash = sha256Hex(state);
  const record: PendingCloudAuthorization = {
    ...pending,
    stateHash,
    expiresAt: now.getTime() + OAUTH_STATE_TTL_MINUTES * 60_000,
  };
  const redis = getRedis();
  await whenRedisReady(redis);
  await redis.set(stateKey(stateHash), JSON.stringify(record), 'EX', OAUTH_STATE_TTL_MINUTES * 60);
}

/** Retira o pedido do `state` (uso único); `null` quando não existe, não confere ou não tem o formato. */
export async function takePendingCloudAuthorization(
  state: unknown,
): Promise<PendingCloudAuthorization | null> {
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
