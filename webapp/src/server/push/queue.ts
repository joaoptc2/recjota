import 'server-only';
import { enqueue, JobName } from '@/server/jobs/queues';
import { createLogger } from '@/server/lib/logger';
import type { PushMessage } from '@/shared/rules/push';
import { getPushConfig } from './config';
import { usersWithSubscriptions } from './subscriptions';

/**
 * Enfileira os pushes (job `send-push`, fila `mail`) — chamado pela
 * `MailOutbox` **depois do commit**, como os e-mails. Com o push desligado
 * (sem chaves VAPID) nada é enfileirado; quem não tem aparelho inscrito também
 * não gera job. Falha do Redis vai para o log: o que já foi gravado continua.
 */

const log = createLogger({ component: 'push' });

export interface QueuedPush {
  userId: number;
  message: PushMessage;
}

export async function queuePushes(items: readonly QueuedPush[]): Promise<number> {
  if (items.length === 0 || !getPushConfig().enabled) {
    return 0;
  }
  let subscribed: Set<number>;
  try {
    subscribed = await usersWithSubscriptions(items.map((item) => item.userId));
  } catch (error) {
    log.error(
      { err: error },
      'Não foi possível conferir os aparelhos inscritos; push não enviado.',
    );
    return 0;
  }
  let queued = 0;
  for (const item of items) {
    if (!subscribed.has(item.userId)) {
      continue;
    }
    try {
      await enqueue(JobName.SendPush, { userId: item.userId, ...item.message });
      queued += 1;
    } catch (error) {
      log.error(
        { err: error, tag: item.message.tag },
        'Push não enfileirado (a ação já foi gravada).',
      );
    }
  }
  return queued;
}
