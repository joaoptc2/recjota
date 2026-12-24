import 'server-only';
import type { Redis } from 'ioredis';
import { getRedis, whenRedisReady } from '@/server/jobs/queues';
import { sha256Hex } from '@/server/lib/crypto';
import { getEnv } from '@/server/lib/env';
import { ServiceUnavailableError } from '@/server/lib/errors';
import { isLinkPreviewBot } from '@/shared/public-links';

/**
 * "Abriu" de um link público (ESPEC-FASES-2-4, A.4): conta no máximo uma abertura por chave a
 * cada janela (galerias 30 min, comercial e cobrança 10 min) com `SET NX EX` no Redis, e nunca a
 * do robô que monta a prévia do link (WhatsApp, redes, buscadores). Abrir nunca muda estado de
 * negócio: quem chama só grava o evento informativo quando a função devolve `true`.
 *
 * A chave no Redis leva o SHA-256 da chave pedida (`<REDIS_PREFIX>:open:<sha256>`): o ULID da
 * pessoa ou do link não fica em claro. Redis fora do ar → `ServiceUnavailableError` (503), como
 * os limites de tentativas (falha fechada).
 */

export interface RecordPublicOpenOptions {
  /** Janela em segundos (galerias: 30 min). */
  windowSeconds: number;
  /** Navegador de quem abriu: robô de prévia não conta. */
  userAgent: string | null | undefined;
  redis?: Redis;
}

export function publicOpenKey(key: string): string {
  return `${getEnv().REDIS_PREFIX}:open:${sha256Hex(key)}`;
}

/** `true` = conta como abertura agora (primeira na janela e não é robô). */
export async function recordPublicOpen(
  key: string,
  options: RecordPublicOpenOptions,
): Promise<boolean> {
  if (isLinkPreviewBot(options.userAgent)) {
    return false;
  }
  if (!Number.isInteger(options.windowSeconds) || options.windowSeconds < 1) {
    throw new RangeError('A janela da abertura precisa ser um número inteiro de segundos.');
  }
  const redis = options.redis ?? getRedis();
  try {
    await whenRedisReady(redis);
    const result = await redis.set(publicOpenKey(key), '1', 'EX', options.windowSeconds, 'NX');
    return result === 'OK';
  } catch (error) {
    if (error instanceof ServiceUnavailableError) {
      throw error;
    }
    throw new ServiceUnavailableError(undefined, { cause: error });
  }
}
