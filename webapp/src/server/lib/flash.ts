import 'server-only';
import { z } from 'zod';
import { getRedis, whenRedisReady } from '@/server/jobs/queues';
import { randomToken } from './crypto';
import { getEnv } from './env';
import { createLogger } from './logger';

/**
 * Aviso de leitura única depois de um redirecionamento com texto variável (o
 * `->with('status')`/`withErrors` do Laravel), para o que a chave fixa na URL
 * (`?aviso=`/`?erro=`, ARQUITETURA §15) não comporta: o retorno do OAuth leva o @ da conta,
 * o nome do cliente, a data e o `error_description` do provedor (adaptação 20 da paridade do
 * Instagram; seção 24).
 *
 * O texto fica no Redis por 5 minutos, na chave do **usuário** com um id aleatório; a URL leva
 * só o id (`?retorno=<id>`). Ninguém monta um link com mensagem falsa (o id não existe), outro
 * usuário não lê o aviso de ninguém e a página o retira na primeira leitura (`GETDEL`).
 */

export const FLASH_PARAM = 'retorno';
const FLASH_TTL_SECONDS = 300;
const FLASH_ID = /^[A-Za-z0-9_-]{16,64}$/;
const log = createLogger({ component: 'flash' });

const flashSchema = z.object({
  tone: z.enum(['success', 'error']),
  message: z.string().min(1).max(2_000),
});
export type Flash = z.infer<typeof flashSchema>;

function flashKey(userId: number, id: string): string {
  return `${getEnv().REDIS_PREFIX}:flash:${userId}:${id}`;
}

/** Guarda o aviso e devolve o id (ou `null` com o Redis fora: quem chama usa uma chave fixa). */
export async function putFlash(userId: number, flash: Flash): Promise<string | null> {
  const id = randomToken(18);
  try {
    const redis = getRedis();
    await whenRedisReady(redis);
    await redis.set(
      flashKey(userId, id),
      JSON.stringify(flashSchema.parse(flash)),
      'EX',
      FLASH_TTL_SECONDS,
    );
    return id;
  } catch (error) {
    log.warn(
      { err: error },
      'Não foi possível guardar o aviso de retorno; a página mostra o texto genérico.',
    );
    return null;
  }
}

/** Retira o aviso do usuário (leitura única); `null` sem aviso, id malformado ou Redis fora. */
export async function takeFlash(userId: number, id: unknown): Promise<Flash | null> {
  if (typeof id !== 'string' || !FLASH_ID.test(id)) {
    return null;
  }
  try {
    const redis = getRedis();
    await whenRedisReady(redis);
    const raw = await redis.getdel(flashKey(userId, id));
    if (raw === null) {
      return null;
    }
    const parsed = flashSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
