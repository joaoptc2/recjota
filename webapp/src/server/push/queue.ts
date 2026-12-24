import 'server-only';
import { type EnqueueItem, enqueueMany, JobName } from '@/server/jobs/queues';
import { createLogger } from '@/server/lib/logger';
import type { PushMessage } from '@/shared/rules/push';
import { getPushConfig } from './config';
import { usersWithSubscriptions } from './subscriptions';

/**
 * Enfileira os pushes (job `send-push`, fila `push`, própria desde a Fase E, §8.1) — chamado pela
 * `MailOutbox` **depois do commit**, como os e-mails. Com o push desligado
 * (sem chaves VAPID) nada é enfileirado; quem não tem aparelho inscrito também
 * não gera job. Falha do Redis vai para o log: o que já foi gravado continua.
 */

const log = createLogger({ component: 'push' });

export interface QueuedPush {
  userId: number;
  message: PushMessage;
  /**
   * ULID do cliente de que o aviso fala: vai no job (não ao aparelho), como o `clientUlid` do
   * e-mail — a exclusão LGPD tira o job da fila por ele e o worker descarta o aviso de cliente que
   * não existe mais (ARQUITETURA §30).
   */
  clientUlid?: string | null;
}

/**
 * Os jobs `send-push` dos pedidos (só de quem tem aparelho inscrito), para o
 * `MailOutbox` enfileirar junto com os e-mails (B-14). Com o push desligado,
 * nenhum; sem conseguir conferir as inscrições, nenhum, e todos contam como
 * não enviados.
 */
export async function preparePushes(
  items: readonly QueuedPush[],
): Promise<{ items: EnqueueItem<typeof JobName.SendPush>[]; failed: number }> {
  if (items.length === 0 || !getPushConfig().enabled) {
    return { items: [], failed: 0 };
  }
  let subscribed: Set<number>;
  try {
    subscribed = await usersWithSubscriptions(items.map((item) => item.userId));
  } catch (error) {
    log.error(
      { err: error },
      'Não foi possível conferir os aparelhos inscritos; push não enviado.',
    );
    return { items: [], failed: items.length };
  }
  return {
    items: items
      .filter((item) => subscribed.has(item.userId))
      .map((item) => ({
        name: JobName.SendPush,
        payload: {
          userId: item.userId,
          ...item.message,
          ...(item.clientUlid ? { clientUlid: item.clientUlid } : {}),
        },
      })),
    failed: 0,
  };
}

/** Enfileira os pushes de uma vez; devolve quantos entraram (falha do Redis vai para o log). */
export async function queuePushes(items: readonly QueuedPush[]): Promise<number> {
  const prepared = await preparePushes(items);
  if (prepared.items.length === 0) {
    return 0;
  }
  try {
    await enqueueMany(prepared.items);
    return prepared.items.length;
  } catch (error) {
    log.error(
      { err: error, tags: prepared.items.map((item) => item.payload.tag) },
      'Push não enfileirado (a ação já foi gravada).',
    );
    return 0;
  }
}
