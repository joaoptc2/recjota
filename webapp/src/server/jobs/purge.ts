import 'server-only';
import type { Job } from 'bullmq';
import type { Logger } from '../lib/logger';
import {
  type DiscardedJobData,
  getQueue,
  getRedis,
  type QueueName,
  REDIS_COMMAND_TIMEOUT_MS,
  whenRedisReady,
  withTimeout,
} from './queues';

/**
 * Tira de uma fila os jobs que o `matches` reconhece e que ainda guardam o payload no Redis —
 * esperando (inclusive com a fila pausada), atrasados, priorizados, falhos (o "Tentar de novo" da
 * Saúde do sistema os devolve à fila; 14 dias) ou concluídos (o registro fica até 24 h, gravado em
 * disco pelo AOF; revisão E5, LGPD-RESTO-NA-FILA). É o que a exclusão LGPD usa para os jobs que
 * guardam dados do cliente além de ids (e-mail, aviso no aparelho, evento do Instagram;
 * ARQUITETURA §30). Job em andamento não sai (está travado pelo worker): o processador o descarta e
 * limpa o próprio payload (`scrubJobData`). Devolve quantos saíram; Redis fora lança.
 */

/** ULID (Crockford base32 em maiúsculas), como sai nas URLs e nas tags dos jobs. */
const ULID_LIKE = /[0-9A-HJKMNP-TV-Z]{26}/g;

/** Os ULIDs que aparecem num texto (URL, tag, payload serializado), sem repetir. */
export function ulidsIn(text: string): string[] {
  return [...new Set(Array.from(text.matchAll(ULID_LIKE), (match) => match[0]))];
}

/**
 * Estados em que o job ainda guarda o payload no Redis e não está travado por um worker: os que
 * ainda podem ser entregues (ou reenviados pelo "Tentar de novo") e os concluídos. O `remove()` do
 * BullMQ 6 tira o job de qualquer um deles (o script só recusa o job travado, em andamento).
 */
export const PURGEABLE_STATES = [
  'waiting',
  'delayed',
  'prioritized',
  'failed',
  'completed',
] as const;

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

/**
 * Troca os dados do próprio job (em andamento, pelo processador) pelos só com ids — o job que o
 * worker descartou porque o cliente ou o post citado não existe mais (revisão E5,
 * LGPD-RESTO-NA-FILA; ARQUITETURA §30). O job em andamento não sai na limpeza da exclusão; sem
 * isto, o registro concluído (24 h) ou falho (14 dias, se a gravação do resultado falhar) guardaria
 * o nome do cliente, a legenda e o destinatário. Falha ao gravar só vai para o log (com o id do
 * job): o descarte vale assim mesmo.
 */
export async function scrubJobData(
  job: Pick<Job, 'id' | 'updateData'>,
  data: DiscardedJobData & Record<string, unknown>,
  logger: Logger,
): Promise<void> {
  try {
    await job.updateData(data);
  } catch (error) {
    logger.warn(
      { err: error, job_id: job.id ?? null },
      'Os dados do job descartado não foram limpos no Redis; ele sai sozinho no prazo do histórico',
    );
  }
}
