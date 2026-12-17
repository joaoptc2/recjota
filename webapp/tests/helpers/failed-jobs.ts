import { randomUUID } from 'node:crypto';
import { type Job, Worker } from 'bullmq';
import {
  closeRedisConnection,
  createRedisConnection,
  enqueue,
  getQueue,
  getRedis,
  type JobName,
  type JobPayload,
  jobDefinitions,
  type QueueName,
  queuePrefix,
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
  /** Resultado guardado do job concluído (`returnvalue`); sem ele, `{ ok: true }`. */
  returns?: unknown;
}

export async function createFailedJobs(items: readonly FailingJob[]): Promise<Job[]> {
  return runJobs(items, 'failed');
}

/**
 * Jobs concluídos de verdade, com o histórico padrão das filas (24 h, `removeOnComplete`): sobe um
 * worker cujos processadores só devolvem um valor (`returns`, ou `{ ok: true }`), enfileira e
 * espera cada um terminar.
 */
export async function createCompletedJobs(
  items: ReadonlyArray<Pick<FailingJob, 'name' | 'payload' | 'returns'>>,
): Promise<Job[]> {
  return runJobs(items, 'completed');
}

async function runJobs(
  items: ReadonlyArray<FailingJob>,
  outcome: 'failed' | 'completed',
): Promise<Job[]> {
  const processors: ProcessorRegistry = {};
  for (const item of items) {
    (processors as Record<string, JobProcessor<JobName>>)[item.name] = async (data, context) => {
      const spec = items.find((entry) => entry.name === context.job.name);
      if (spec?.before !== undefined) {
        await (spec.before as JobProcessor<JobName>)(data, context);
      }
      if (outcome === 'completed') {
        return spec !== undefined && 'returns' in spec ? spec.returns : { ok: true };
      }
      throw new Error(spec?.message ?? 'Boom');
    };
  }
  const queues = [...new Set(items.map((item) => jobDefinitions[item.name].queue))] as QueueName[];
  const handle = await startWorker({ processors, schedulers: [], queues });
  try {
    const finished = new Set<string>();
    const done = new Promise<void>((resolve) => {
      for (const worker of handle.workers) {
        worker.on(outcome, (job: Job | undefined) => {
          if (job?.id !== undefined) {
            finished.add(`${worker.name}:${job.id}`);
          }
          if (finished.size >= items.length) {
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

/**
 * Um job em andamento: um worker manual (sem processador) pega o próximo job da fila e o mantém
 * travado, como o worker real no meio do processamento — a limpeza da exclusão não o alcança.
 * `fail` grava a falha com o mesmo token (a trava do worker) e `close` encerra o worker manual.
 */
export interface ActiveJob {
  job: Job;
  fail(message: string): Promise<void>;
  close(): Promise<void>;
}

export async function takeActiveJob(queue: QueueName): Promise<ActiveJob> {
  const connection = createRedisConnection({ blocking: true });
  const worker = new Worker(queue, null, { connection, prefix: queuePrefix(), autorun: false });
  const token = randomUUID();
  const job = (await worker.getNextJob(token, { block: false })) as Job | undefined;
  if (job === undefined) {
    await worker.close();
    await closeRedisConnection(connection);
    throw new Error(`Nenhum job esperando na fila ${queue}.`);
  }
  return {
    job,
    fail: async (message) => {
      await job.moveToFailed(new Error(message), token, false);
    },
    close: async () => {
      await worker.close();
      await closeRedisConnection(connection);
    },
  };
}
