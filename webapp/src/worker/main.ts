import 'server-only';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { type Processor, UnrecoverableError, Worker, type WorkerOptions } from 'bullmq';
import type { Redis } from 'ioredis';
import { closeDb } from '@/server/db/client';
import {
  closeQueues,
  closeRedisConnection,
  createRedisConnection,
  isJobName,
  parseJobPayload,
  QUEUE_NAMES,
  type QueueName,
  queuePrefix,
  throttledErrorReporter,
} from '@/server/jobs/queues';
import { type SchedulerDefinition, schedulers, syncSchedulers } from '@/server/jobs/schedulers';
import { getEnv, productionWarnings } from '@/server/lib/env';
import { createLogger } from '@/server/lib/logger';
import { type JobProcessor, type ProcessorRegistry, processors } from './processors';

/**
 * Processo do worker: um Worker BullMQ por fila, agendadores sincronizados no
 * start, encerramento gracioso em SIGTERM/SIGINT (termina os jobs em curso,
 * em até 50 s; ver `closeWorkers`).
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

/** Tempo limite do encerramento: passado ele, o processo sai à força, com código 1. */
export const SHUTDOWN_TIMEOUT_MS = 60_000;

/** Prazos do encerramento do worker (os testes encurtam). */
export interface ShutdownTimings {
  /**
   * Quanto esperar os jobs em andamento terminarem e gravarem a conclusão no
   * Redis. Passado o prazo, a conexão do Worker é derrubada e o que ainda
   * roda é abandonado (volta como travado).
   */
  jobsTimeoutMs: number;
  /**
   * Com os processadores já parados e o Redis fora do ar, quanto esperar a
   * volta dele para gravar as conclusões pendentes antes de desistir. O
   * ioredis tenta reconectar com espera crescente até 5 s entre tentativas.
   */
  reconnectGraceMs: number;
}

export const DEFAULT_SHUTDOWN_TIMINGS: ShutdownTimings = {
  // 10 s de margem até o tempo limite para o que vem depois dos Workers:
  // derrubar a conexão (até 2 s), QUIT da conexão compartilhada (até 2 s) e
  // fechar o banco.
  jobsTimeoutMs: SHUTDOWN_TIMEOUT_MS - 10_000,
  reconnectGraceMs: 10_000,
};

export interface StartWorkerOptions {
  processors?: ProcessorRegistry;
  schedulers?: readonly SchedulerDefinition[];
  queues?: readonly QueueName[];
  shutdown?: Partial<ShutdownTimings>;
}

export interface WorkerHandle {
  workers: Worker[];
  stop(): Promise<void>;
}

/**
 * Jobs em andamento no worker, com aviso a cada mudança: `running` conta os
 * processadores rodando; `unsettled`, os jobs pegos da fila cujo resultado
 * (conclusão ou falha) ainda não foi gravado no Redis, inclusive os que
 * estão rodando.
 */
class JobActivity {
  #running = 0;
  #unsettled = 0;
  readonly #listeners = new Set<() => void>();

  get running(): number {
    return this.#running;
  }

  get unsettled(): number {
    return this.#unsettled;
  }

  async trackProcessor<T>(work: () => Promise<T>): Promise<T> {
    this.#change(1, 0);
    try {
      return await work();
    } finally {
      this.#change(-1, 0);
    }
  }

  async trackJob<T>(work: () => Promise<T>): Promise<T> {
    this.#change(0, 1);
    try {
      return await work();
    } finally {
      this.#change(0, -1);
    }
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #change(running: number, unsettled: number): void {
    this.#running += running;
    this.#unsettled += unsettled;
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

/**
 * Worker que conta cada job do momento em que o pega da fila até gravar o
 * resultado no Redis: o `processJob` do BullMQ roda o processador e depois
 * grava a conclusão ou a falha (`moveToCompleted`/`moveToFailed`).
 */
class TrackedWorker extends Worker {
  readonly #activity: JobActivity;

  constructor(name: string, processor: Processor, opts: WorkerOptions, activity: JobActivity) {
    super(name, processor, opts);
    this.#activity = activity;
  }

  override processJob(...args: Parameters<Worker['processJob']>): ReturnType<Worker['processJob']> {
    return this.#activity.trackJob(() => super.processJob(...args));
  }
}

export async function startWorker(options: StartWorkerOptions = {}): Promise<WorkerHandle> {
  const registry = options.processors ?? processors;
  const queueNames = options.queues ?? QUEUE_NAMES;
  // Conexão própria, bloqueante (maxRetriesPerRequest: null, sem timeout de
  // comando), como o Worker do BullMQ exige. Os produtores do worker
  // (agendadores, enqueue nos processadores) usam a compartilhada (getRedis).
  const connection = createRedisConnection({ blocking: true });
  const prefix = queuePrefix();
  const timings: ShutdownTimings = { ...DEFAULT_SHUTDOWN_TIMINGS, ...options.shutdown };
  const activity = new JobActivity();

  const workers = queueNames.map((queueName) => {
    const worker = new TrackedWorker(
      queueName,
      (job) =>
        activity.trackProcessor(async () => {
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
        }),
      { connection, prefix, concurrency: QUEUE_CONCURRENCY[queueName] },
      activity,
    );
    worker.on('failed', (job, error) => {
      log.error({ queue: queueName, job: job?.name, jobId: job?.id, err: error }, 'Job falhou');
    });
    // Com o Redis fora, cada Worker emite `error` a cada nova tentativa:
    // no máximo 1 log a cada 30 s por fila, com a contagem dos suprimidos.
    worker.on(
      'error',
      throttledErrorReporter((error, suppressed) => {
        log.error({ queue: queueName, err: error, suppressed }, 'Erro no worker da fila');
      }),
    );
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
        await closeWorkers(workers, connection, activity, timings);
        await closeRedisConnection(connection);
        await closeQueues();
        await closeDb();
        log.info('Worker encerrado');
      })();
      return stopping;
    },
  };
}

type RedisWaitOutcome = 'nothing-to-save' | 'redis-missing';

/**
 * Resolve quando, com a conexão do Worker fora do ar, não há mais o que
 * esperar além do Redis:
 * - `nothing-to-save`: nenhum job pego da fila; nada se perde sem o Redis;
 * - `redis-missing`: os processadores terminaram, mas há resultado por gravar,
 *   e o Redis não voltou em `graceMs`.
 * Enquanto um processador roda, ou com o Redis de volta, a espera não corre.
 */
function whenWaitingOnlyForRedis(
  connection: Redis,
  activity: JobActivity,
  graceMs: number,
): { reached: Promise<RedisWaitOutcome>; cancel(): void } {
  let timer: NodeJS.Timeout | undefined;
  let reach: (outcome: RedisWaitOutcome) => void = () => undefined;
  const reached = new Promise<RedisWaitOutcome>((resolve) => {
    reach = resolve;
  });
  const stopGrace = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const evaluate = () => {
    if (connection.status === 'ready' || activity.running > 0) {
      stopGrace();
    } else if (activity.unsettled === 0) {
      stopGrace();
      reach('nothing-to-save');
    } else {
      timer ??= setTimeout(() => reach('redis-missing'), graceMs);
    }
  };
  // O status muda antes de o evento sair: 'close'/'end' (caiu), 'ready' (voltou).
  const events = ['ready', 'close', 'end'] as const;
  for (const event of events) {
    connection.on(event, evaluate);
  }
  const stopWatchingActivity = activity.onChange(evaluate);
  evaluate();
  return {
    reached,
    cancel() {
      stopGrace();
      for (const event of events) {
        connection.off(event, evaluate);
      }
      stopWatchingActivity();
    },
  };
}

/** Tempo para os Workers terminarem de fechar depois de a conexão ser derrubada. */
const FORCED_CLOSE_GRACE_MS = 2_000;

/**
 * Fecha os Workers esperando os jobs em andamento terminarem e gravarem o
 * resultado, que vai pela conexão do Worker. Ela não tem limite de
 * tentativas: com o Redis fora, a gravação fica guardada e sai quando ele
 * volta. Então uma queda curta durante o encerramento não perde nada: os
 * processadores (que não dependem dessa conexão: chamam API, gravam no banco)
 * terminam, e o resultado é gravado na reconexão.
 *
 * A espera termina antes do `close()` em três casos; em todos a conexão é
 * derrubada (`disconnect()` rejeita na hora o que estava guardado) e os
 * Workers têm mais 2 s para fechar:
 * - Redis fora e nenhum job pego da fila: nada a gravar. O `close()` ainda
 *   esperaria a volta do Redis por um comando de busca de job guardado;
 * - Redis fora há `reconnectGraceMs` (10 s) com os processadores já parados:
 *   os jobs sem resultado gravado ficam ativos no Redis e voltam como
 *   travados (stalled), rodando de novo quando ele voltar (todo job é
 *   idempotente);
 * - `jobsTimeoutMs` (50 s) no total, abaixo do tempo limite do processo: o
 *   que ainda roda é abandonado e volta da mesma forma. Cobre também o Redis
 *   travado (conexão "pronta" que não responde).
 */
async function closeWorkers(
  workers: Worker[],
  connection: Redis,
  activity: JobActivity,
  timings: ShutdownTimings,
): Promise<void> {
  const closing = Promise.all(workers.map((worker) => worker.close())).then(
    () => 'closed' as const,
  );
  closing.catch(() => undefined);
  const redisWait = whenWaitingOnlyForRedis(connection, activity, timings.reconnectGraceMs);
  let deadlineTimer: NodeJS.Timeout | undefined;
  const deadline = new Promise<'timeout'>((resolve) => {
    deadlineTimer = setTimeout(() => resolve('timeout'), timings.jobsTimeoutMs);
  });
  const outcome = await Promise.race([closing, redisWait.reached, deadline]).finally(() => {
    redisWait.cancel();
    clearTimeout(deadlineTimer);
  });
  if (outcome === 'closed') {
    return;
  }
  if (outcome === 'nothing-to-save') {
    log.warn('Redis fora do ar no encerramento, sem job em andamento: nada a gravar');
  } else if (outcome === 'redis-missing') {
    log.warn(
      { jobs: activity.unsettled, reconnectGraceMs: timings.reconnectGraceMs },
      'Redis fora do ar no encerramento: os jobs terminaram, mas o resultado não pôde ser gravado; eles voltam para a fila como travados e rodam de novo quando o Redis voltar',
    );
  } else {
    log.error(
      { running: activity.running, jobsTimeoutMs: timings.jobsTimeoutMs },
      'Jobs em andamento passaram do prazo de encerramento e foram abandonados; voltam para a fila como travados e rodam de novo',
    );
  }
  connection.disconnect();
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    closing,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, FORCED_CLOSE_GRACE_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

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
