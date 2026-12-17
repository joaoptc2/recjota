import 'server-only';
import type { Job } from 'bullmq';
import type { Logger } from '../lib/logger';
import {
  getQueue,
  getRedis,
  type QueueName,
  REDIS_COMMAND_TIMEOUT_MS,
  whenRedisReady,
  withTimeout,
} from './queues';

/**
 * Tira de uma fila os jobs que ainda podem sair do Redis para alguém — esperando (inclusive com
 * a fila pausada), atrasados, priorizados ou falhos (o "Tentar de novo" da Saúde do sistema os
 * devolve à fila) — e que o `matches` reconhece. É o que a exclusão LGPD usa para os jobs que
 * guardam dados do cliente além de ids (e-mail, aviso no aparelho, evento do Instagram;
 * ARQUITETURA §30). Job em andamento não sai (está travado pelo worker). Devolve quantos saíram;
 * Redis fora lança.
 */

/** ULID (Crockford base32 em maiúsculas), como sai nas URLs e nas tags dos jobs. */
const ULID_LIKE = /[0-9A-HJKMNP-TV-Z]{26}/g;

/** Os ULIDs que aparecem num texto (URL, tag, payload serializado), sem repetir. */
export function ulidsIn(text: string): string[] {
  return [...new Set(Array.from(text.matchAll(ULID_LIKE), (match) => match[0]))];
}

/** Estados em que o job ainda pode ser entregue (ou reenviado pelo "Tentar de novo"). */
export const PURGEABLE_STATES = ['waiting', 'delayed', 'prioritized', 'failed'] as const;

export async function removeQueuedJobs(
  queueName: QueueName,
  matches: (job: Job) => boolean,
  logger: Logger,
  notRemovedMessage: string,
): Promise<number> {
  await whenRedisReady(getRedis(), REDIS_COMMAND_TIMEOUT_MS);
  const queue = getQueue(queueName);
  const jobs: Array<Job | undefined> = await withTimeout(
    queue.getJobs([...PURGEABLE_STATES], 0, -1),
    REDIS_COMMAND_TIMEOUT_MS * 5,
  );
  let removed = 0;
  for (const job of jobs) {
    if (job === undefined || !matches(job)) {
      continue;
    }
    try {
      await withTimeout(job.remove(), REDIS_COMMAND_TIMEOUT_MS);
      removed += 1;
    } catch (error) {
      // Em andamento (travado pelo worker) ou já removido: só o id no log.
      logger.warn({ err: error, queue: queueName, job_id: job.id }, notRemovedMessage);
    }
  }
  return removed;
}
