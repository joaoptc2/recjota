import 'server-only';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { UnrecoverableError, Worker } from 'bullmq';
import { closeDb } from '@/server/db/client';
import {
  closeQueues,
  createRedisConnection,
  isJobName,
  parseJobPayload,
  QUEUE_NAMES,
  type QueueName,
  queuePrefix,
} from '@/server/jobs/queues';
import { type SchedulerDefinition, schedulers, syncSchedulers } from '@/server/jobs/schedulers';
import { getEnv, productionWarnings } from '@/server/lib/env';
import { createLogger } from '@/server/lib/logger';
import { type JobProcessor, type ProcessorRegistry, processors } from './processors';

/**
 * Processo do worker: um Worker BullMQ por fila, agendadores sincronizados no
 * start, encerramento gracioso em SIGTERM/SIGINT (termina os jobs em curso).
 *
 *   npm run worker            (desenvolvimento, via tsx)
 *   node dist/worker.js       (produção, após npm run worker:build)
 */

const log = createLogger({ component: 'worker' });

/** Jobs simultâneos por fila. */
export const QUEUE_CONCURRENCY: Record<QueueName, number> = {
  publishing: 2,
  metrics: 2,
  mail: 5,
  default: 2,
};

export interface StartWorkerOptions {
  processors?: ProcessorRegistry;
  schedulers?: readonly SchedulerDefinition[];
  queues?: readonly QueueName[];
}

export interface WorkerHandle {
  workers: Worker[];
  stop(): Promise<void>;
}

export async function startWorker(options: StartWorkerOptions = {}): Promise<WorkerHandle> {
  const registry = options.processors ?? processors;
  const queueNames = options.queues ?? QUEUE_NAMES;
  // Conexão própria, bloqueante (maxRetriesPerRequest: null, sem timeout de
  // comando), como o Worker do BullMQ exige. Os produtores do worker
  // (agendadores, enqueue nos processadores) usam a compartilhada (getRedis).
  const connection = createRedisConnection({ blocking: true });
  const prefix = queuePrefix();

  const workers = queueNames.map((queueName) => {
    const worker = new Worker(
      queueName,
      async (job) => {
        const jobLog = log.child({ queue: queueName, job: job.name, jobId: job.id });
        if (!isJobName(job.name)) {
          throw new UnrecoverableError(`Job desconhecido: "${job.name}".`);
        }
        const processor = registry[job.name] as JobProcessor<typeof job.name> | undefined;
        if (processor === undefined) {
          throw new UnrecoverableError(`Nenhum processador registrado para "${job.name}".`);
        }
        const data = parseJobPayload(job.name, job.data);
        const startedAt = Date.now();
        jobLog.info('Job iniciado');
        const result = await processor(data, { job, logger: jobLog });
        jobLog.info({ durationMs: Date.now() - startedAt }, 'Job concluído');
        return result;
      },
      { connection, prefix, concurrency: QUEUE_CONCURRENCY[queueName] },
    );
    worker.on('failed', (job, error) => {
      log.error({ queue: queueName, job: job?.name, jobId: job?.id, err: error }, 'Job falhou');
    });
    worker.on('error', (error) => {
      log.error({ queue: queueName, err: error }, 'Erro no worker da fila');
    });
    return worker;
  });

  await Promise.all(workers.map((worker) => worker.waitUntilReady()));
  await syncSchedulers(options.schedulers ?? schedulers, log);
  log.info({ queues: queueNames, prefix }, 'Worker no ar');

  let stopping: Promise<void> | undefined;
  return {
    workers,
    stop() {
      stopping ??= (async () => {
        log.info('Encerrando o worker: aguardando os jobs em andamento');
        await Promise.all(workers.map((worker) => worker.close()));
        await connection.quit().catch(() => connection.disconnect());
        await closeQueues();
        await closeDb();
        log.info('Worker encerrado');
      })();
      return stopping;
    },
  };
}

const SHUTDOWN_TIMEOUT_MS = 60_000;

async function main(): Promise<void> {
  for (const warning of productionWarnings(getEnv())) {
    log.warn(warning);
  }
  const handle = await startWorker();
  let signals = 0;
  const shutdown = (signal: NodeJS.Signals) => {
    signals += 1;
    if (signals > 1) {
      log.warn({ signal }, 'Segundo sinal recebido: saindo sem esperar');
      process.exit(1);
    }
    log.info({ signal }, 'Sinal recebido');
    const timer = setTimeout(() => {
      log.error('Encerramento passou do tempo limite; saindo à força');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref();
    handle.stop().then(
      () => process.exit(0),
      (error: unknown) => {
        log.error({ err: error }, 'Falha ao encerrar o worker');
        process.exit(1);
      },
    );
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main().catch((error: unknown) => {
    log.fatal({ err: error }, 'O worker não conseguiu iniciar');
    process.exit(1);
  });
}
