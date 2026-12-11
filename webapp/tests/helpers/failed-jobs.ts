import type { Job } from 'bullmq';
import {
  enqueue,
  getQueue,
  getRedis,
  type JobName,
  type JobPayload,
  jobDefinitions,
  type QueueName,
  whenRedisReady,
} from '@/server/jobs/queues';
import { startWorker } from '@/worker/main';
import type { JobProcessor, ProcessorRegistry } from '@/worker/processors';

/**
 * Jobs falhos de verdade no BullMQ (no prefixo de Redis exclusivo do processo de teste): sobe um
 * worker com processadores que lançam, enfileira, espera cada um falhar e encerra o worker.
 */
export interface FailingJob<N extends JobName = JobName> {
  name: N;
  payload: JobPayload<N>;
  /** Mensagem do erro lançado (vai para `failedReason`). */
  message?: string;
  /** Processador que roda antes de lançar (ex.: o real, para simular falha depois do efeito). */
  before?: JobProcessor<N>;
}

export async function createFailedJobs(items: readonly FailingJob[]): Promise<Job[]> {
  const processors: ProcessorRegistry = {};
  for (const item of items) {
    (processors as Record<string, JobProcessor<JobName>>)[item.name] = async (data, context) => {
      const spec = items.find((entry) => entry.name === context.job.name);
      if (spec?.before !== undefined) {
        await (spec.before as JobProcessor<JobName>)(data, context);
      }
      throw new Error(spec?.message ?? 'Boom');
    };
  }
  const queues = [...new Set(items.map((item) => jobDefinitions[item.name].queue))] as QueueName[];
  const handle = await startWorker({ processors, schedulers: [], queues });
  try {
    const failed = new Set<string>();
    const done = new Promise<void>((resolve) => {
      for (const worker of handle.workers) {
        worker.on('failed', (job) => {
          if (job?.id !== undefined) {
            failed.add(`${worker.name}:${job.id}`);
          }
          if (failed.size >= items.length) {
            resolve();
          }
        });
      }
    });
    const jobs: Job[] = [];
    for (const item of items) {
      jobs.push(await enqueue(item.name, item.payload as never));
    }
    await done;
    return jobs;
  } finally {
    await handle.stop();
  }
}

/** Muda o instante da falha de um job falho (score do ZSET e `finishedOn`). */
export async function setFailedAt(queue: QueueName, jobId: string, at: Date): Promise<void> {
  const redis = getRedis();
  await whenRedisReady(redis);
  const target = getQueue(queue);
  await redis.zadd(target.toKey('failed'), at.getTime(), jobId);
  await redis.hset(target.toKey(jobId), 'finishedOn', String(at.getTime()));
}

/** Esvazia todas as filas (jobs, agendadores e listas). */
export async function obliterateQueues(queues: readonly QueueName[]): Promise<void> {
  for (const name of queues) {
    await getQueue(name).obliterate({ force: true });
  }
}
