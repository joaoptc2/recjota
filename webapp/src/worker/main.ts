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
  enqueue,
  isJobName,
  JobName,
  parseJobPayload,
  QUEUE_NAMES,
  type QueueName,
  queuePrefix,
  throttledErrorReporter,
  WORKER_RECONNECT_ATTEMPT_MAX_MS,
  withTimeout,
} from '@/server/jobs/queues';
import {
  activeSchedulers,
  type SchedulerDefinition,
  schedulers,
  syncSchedulers,
} from '@/server/jobs/schedulers';
import { scrubDatabaseErrors } from '@/server/lib/db-errors';
import { getEnv, productionWarnings } from '@/server/lib/env';
import { ServiceUnavailableError } from '@/server/lib/errors';
import { createLogger } from '@/server/lib/logger';
import { pushConfigWarning } from '@/server/push/config';
import { type JobProcessor, type ProcessorRegistry, processors } from './processors';

/**
 * Processo do worker: um Worker BullMQ por fila, agendadores sincronizados no
 * start, encerramento gracioso em SIGTERM/SIGINT (termina os jobs em curso,
 * em até 48 s; ver `closeWorkers`).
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
  // Avisos no aparelho: envio curto (prazo de 10 s por envio, §23), longe da fila do e-mail.
  push: 5,
  default: 2,
  // Um PDF por vez: cada geração sobe um Chromium (~150 MB de memória) por alguns segundos.
  reports: 1,
  // Só o batimento (rápido): fila própria para nunca esperar atrás da `default` (§29).
  system: 1,
  // Provas das galerias (sharp, CPU): uma por vez, para não disputar o processador com o web.
  galleries: 1,
  // .zip das entregas (E/S de disco): um por vez.
  deliveries: 1,
};

/** Tempo limite do encerramento: passado ele, o processo sai à força, com código 1. */
export const SHUTDOWN_TIMEOUT_MS = 60_000;

/** Prazos do encerramento do worker (os testes encurtam). */
export interface ShutdownTimings {
  /**
   * Quanto esperar os jobs em andamento terminarem e gravarem a conclusão no
   * Redis. Passado o prazo, a conexão do Worker é derrubada e o que ainda
   * roda é abandonado (volta como travado). O lock dos jobs é dimensionado a
   * partir dele (`jobLockOptions`).
   */
  jobsTimeoutMs: number;
  /**
   * Com os processadores já parados e o Redis fora do ar, quanto esperar a
   * volta dele para gravar as conclusões pendentes antes de desistir. A
   * conexão do Worker tenta reconectar a cada ~1 s no máximo
   * (`workerReconnectDelay`): se a janela acaba com o Redis ainda fora, o
   * worker espera o resultado da tentativa seguinte (até
   * `WORKER_RECONNECT_ATTEMPT_MAX_MS`), para não desistir de um Redis que
   * voltou no fim da janela e ainda não foi visto.
   */
  reconnectGraceMs: number;
  /**
   * Quanto esperar o pool do Postgres fechar. O `pool.end()` só resolve
   * quando toda conexão emprestada volta: um processador abandonado no prazo
   * que segura uma conexão prenderia o encerramento até ele terminar.
   */
  dbCloseTimeoutMs: number;
}

export const DEFAULT_SHUTDOWN_TIMINGS: ShutdownTimings = {
  // 12 s de margem até o tempo limite para o que vem depois do prazo dos
  // jobs, no pior caso: a tentativa de reconexão seguinte (até 2,5 s), os
  // Workers gravarem o que estava guardado (até 2 s), soltá-los depois de
  // derrubar a conexão (até 2 s) e fechar o banco (até 2 s): ~56,5 s.
  jobsTimeoutMs: SHUTDOWN_TIMEOUT_MS - 12_000,
  reconnectGraceMs: 10_000,
  dbCloseTimeoutMs: 2_000,
};

/** Intervalo de renovação do lock dos jobs (`lockRenewTime` do BullMQ). */
export const JOB_LOCK_RENEW_MS = 10_000;

/**
 * Folga do lock além do prazo dos jobs: cobre a espera pela tentativa de
 * reconexão depois do prazo (até 2,5 s) e uma queda do Redis que já tinha
 * começado até ~9 s antes do SIGTERM (e o atraso de alguns ms da renovação).
 */
export const JOB_LOCK_MARGIN_MS = 12_000;

/**
 * Lock de cada job no Redis enquanto o worker o processa (`lockDuration` e
 * `lockRenewTime` do BullMQ, que por padrão são 30 s e 15 s).
 *
 * O lock continua correndo no Redis durante uma queda: a renovação fica
 * guardada na conexão do Worker, como a gravação do resultado. Se ele expira
 * antes da volta, a gravação é recusada (`moveToFinished` devolve -2, "Missing
 * lock") e o job volta como travado (stalled), rodando de novo. O BullMQ
 * renova um job quando a última renovação passou de metade do intervalo,
 * conferindo a cada metade (`LockManager`): renova a cada metade a um
 * intervalo inteiro, então quando o Redis cai o lock ainda vale pelo menos
 * `lockDuration - lockRenewTime`. Esse resto cobre `jobsTimeoutMs` (a queda
 * mais longa que começa no SIGTERM e termina dentro do prazo) mais
 * `JOB_LOCK_MARGIN_MS`: com os prazos padrão (48 s + 10 s + 12 s), lock de 70 s renovado a cada
 * 5–10 s, que resiste a 60 s de queda. Com o padrão do BullMQ (renovação a
 * cada 7,5–15 s) o resto ficava entre 15 e 30 s, e uma queda mais longa que
 * terminava dentro do prazo perdia a gravação.
 *
 * Custo: o job de um worker que morreu sem encerrar (OOM, `kill -9`) só volta
 * como travado quando o lock expira (até 70 s depois da última renovação) e a
 * checagem seguinte o encontra (`stalledInterval`, 30 s), em vez de ~30–60 s.
 */
export function jobLockOptions(
  timings: Pick<ShutdownTimings, 'jobsTimeoutMs'>,
): Required<Pick<WorkerOptions, 'lockDuration' | 'lockRenewTime'>> {
  return {
    lockDuration: timings.jobsTimeoutMs + JOB_LOCK_RENEW_MS + JOB_LOCK_MARGIN_MS,
    lockRenewTime: JOB_LOCK_RENEW_MS,
  };
}

export interface StartWorkerOptions {
  processors?: ProcessorRegistry;
  schedulers?: readonly SchedulerDefinition[];
  queues?: readonly QueueName[];
  shutdown?: Partial<ShutdownTimings>;
  /**
   * Enfileira um batimento assim que o worker sobe (ARQUITETURA §29): sem ele, numa instalação
   * nova ou depois de um reinício longo, Configurações e o `/api/health` diriam "parado" até o
   * próximo disparo do agendador (até 5 min). Padrão: só com os agendadores de verdade (o
   * `main`); os testes que passam `schedulers` não ganham batimento sem pedir.
   */
  bootHeartbeat?: boolean;
}

export interface WorkerHandle {
  workers: Worker[];
  /** Conexão principal dos Workers (renovação do lock e gravação do resultado). */
  connection: Redis;
  stop(): Promise<void>;
}

/**
 * Jobs em andamento no worker, com aviso a cada mudança: `running` conta os
 * processadores rodando; `unsettled`, os jobs cujo resultado (conclusão ou
 * falha) ainda não foi gravado no Redis, inclusive os que estão rodando,
 * contados a partir do `processJob` do BullMQ (ver `TrackedWorker`).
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
 * Worker que conta cada job do início do `processJob` do BullMQ até gravar o
 * resultado no Redis: o `processJob` roda o processador e depois grava a
 * conclusão ou a falha (`moveToCompleted`/`moveToFailed`).
 *
 * A contagem não começa no `moveToActive` (quando o job já fica ativo no
 * Redis): para job de agendador o BullMQ ainda agenda a próxima execução
 * (`upsertJobScheduler`, mais uma ida ao Redis) antes do `processJob`. Se o
 * Redis cair nesse intervalo durante o encerramento, o job não é contado e o
 * worker sai sem esperar; nada se perde, porque o processador ainda não rodou:
 * o job fica ativo e volta como travado (stalled), rodando depois.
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
  // Conexão própria dos Workers (maxRetriesPerRequest: null, sem timeout de
  // comando), como o BullMQ exige: é a principal de cada Worker, por onde vão
  // a renovação do lock e a gravação do resultado (a bloqueante, de busca de
  // jobs, é uma cópia que o BullMQ abre). Os produtores do worker
  // (agendadores, enqueue nos processadores) usam a compartilhada (getRedis).
  const connection = createRedisConnection({ blocking: true });
  const prefix = queuePrefix();
  const timings: ShutdownTimings = { ...DEFAULT_SHUTDOWN_TIMINGS, ...options.shutdown };
  const lock = jobLockOptions(timings);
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
          let result: unknown;
          try {
            result = await processor(data, { job, logger: jobLog });
          } catch (error) {
            // O BullMQ grava a mensagem e o stack do erro no Redis (`failedReason`,
            // `stacktrace`): o erro do banco sai sem os parâmetros da consulta.
            scrubDatabaseErrors(error);
            throw error;
          }
          jobLog.info({ durationMs: Date.now() - startedAt }, 'Job concluído');
          return result;
        }),
      { connection, prefix, concurrency: QUEUE_CONCURRENCY[queueName], ...lock },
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
  // Sem a publicação automática (INSTAGRAM_ENABLED desligada, o padrão), as rotinas do Instagram
  // não são registradas e as que estavam no Redis saem (ARQUITETURA §34).
  await syncSchedulers(
    options.schedulers ?? activeSchedulers(schedulers, getEnv().INSTAGRAM_ENABLED),
    log,
  );
  if (options.bootHeartbeat ?? options.schedulers === undefined) {
    // Duas réplicas subindo juntas batem duas vezes: o batimento se enfileira na trava dele.
    await enqueue(JobName.Heartbeat, {}).catch((error: unknown) => {
      log.warn({ err: error }, 'Batimento da subida não enfileirado; o agendador bate em 5 min');
    });
  }
  log.info({ queues: queueNames, prefix }, 'Worker no ar');

  let stopping: Promise<void> | undefined;
  return {
    workers,
    connection,
    stop() {
      stopping ??= (async () => {
        log.info('Encerrando o worker: aguardando os jobs em andamento');
        const tornDown = await closeWorkers(workers, connection, activity, timings);
        // Já derrubada, um QUIT só gastaria até 2 s com o Redis travado.
        if (!tornDown) {
          await closeRedisConnection(connection);
        }
        await closeQueues();
        await closeDbWithin(timings.dbCloseTimeoutMs, activity);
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
 * Fecha o pool do Postgres esperando no máximo `ms`. Um processador
 * abandonado no prazo que ainda segura uma conexão impede o `pool.end()` de
 * resolver, e um Postgres que não responde também o atrasa; passado o limite
 * o encerramento segue (o processo sai e o Postgres desfaz a transação
 * aberta), em vez de esperar o processador ou o tempo limite de 60 s. Outra
 * falha ao fechar continua sendo lançada.
 */
async function closeDbWithin(ms: number, activity: JobActivity): Promise<void> {
  try {
    await withTimeout(closeDb(), ms);
  } catch (error) {
    if (!(error instanceof ServiceUnavailableError)) {
      throw error;
    }
    const running = activity.running;
    log.warn(
      { dbCloseTimeoutMs: ms, running },
      running > 0
        ? 'O banco não fechou no prazo: um job abandonado ainda segura uma conexão; o worker sai assim mesmo e o Postgres desfaz o que ele não confirmou'
        : 'O banco não fechou no prazo (Postgres lento ou fora do ar); o worker sai assim mesmo e as conexões abertas são descartadas',
    );
  }
}

/**
 * `true` quando a conexão fica pronta (ou já está); `false` quando falha uma
 * tentativa de reconexão que começou depois da chamada, quando a conexão
 * acaba ou passados `ms`. Com o Redis de volta antes da chamada, a primeira
 * tentativa seguinte dá certo.
 */
function nextReconnectSucceeds(connection: Redis, ms: number): Promise<boolean> {
  if (connection.status === 'ready') {
    return Promise.resolve(true);
  }
  if (connection.status === 'end') {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    let attempting = false;
    let timer: NodeJS.Timeout | undefined;
    const onConnecting = () => {
      attempting = true;
    };
    const onClose = () => {
      if (attempting) {
        finish(false);
      }
    };
    const onReady = () => finish(true);
    const onEnd = () => finish(false);
    const finish = (ready: boolean) => {
      clearTimeout(timer);
      connection.off('connecting', onConnecting);
      connection.off('close', onClose);
      connection.off('ready', onReady);
      connection.off('end', onEnd);
      resolve(ready);
    };
    connection.on('connecting', onConnecting);
    connection.on('close', onClose);
    connection.on('ready', onReady);
    connection.on('end', onEnd);
    timer = setTimeout(() => finish(false), ms);
  });
}

/** `true` se `promise` terminar (resolvida ou rejeitada) em até `ms`. */
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Fecha os Workers esperando os jobs em andamento terminarem e gravarem o
 * resultado, que vai pela conexão do Worker. Ela não tem limite de
 * tentativas: com o Redis fora, a gravação fica guardada e sai quando ele
 * volta. Então uma queda curta durante o encerramento não perde nada: os
 * processadores (que não dependem dessa conexão: chamam API, gravam no banco)
 * terminam, e o resultado é gravado na reconexão.
 *
 * A espera termina antes do `close()` em três casos:
 * - Redis fora e nenhum job pego da fila: nada a gravar. O `close()` ainda
 *   esperaria a volta do Redis por um comando de busca de job guardado;
 * - Redis fora há `reconnectGraceMs` (10 s) com os processadores já parados;
 * - `jobsTimeoutMs` (48 s) no total, abaixo do tempo limite do processo: o
 *   que ainda roda é abandonado. Cobre também o Redis travado (conexão
 *   "pronta" que não responde).
 *
 * Nos dois últimos, se os processadores já pararam e só falta gravar com o
 * Redis fora, o worker ainda espera o resultado da tentativa de reconexão
 * seguinte (até `WORKER_RECONNECT_ATTEMPT_MAX_MS`): a conexão tenta a cada
 * ~1 s no máximo (`workerReconnectDelay`), e um Redis que voltou no fim da
 * janela, antes de ser visto, ainda recebe a gravação (mais até 2 s para ela
 * sair). Senão a conexão é derrubada (`disconnect()` rejeita na hora o que
 * estava guardado), os Workers têm mais 2 s para fechar e os jobs sem
 * resultado gravado ficam ativos no Redis e voltam como travados (stalled),
 * rodando de novo quando ele voltar (todo job é idempotente).
 *
 * A gravação na volta do Redis só é aceita se o lock do job ainda existe: ele
 * é dimensionado (`jobLockOptions`) para sobreviver a qualquer queda que
 * comece no SIGTERM e termine dentro do prazo.
 *
 * Devolve `true` quando derrubou a conexão.
 */
async function closeWorkers(
  workers: Worker[],
  connection: Redis,
  activity: JobActivity,
  timings: ShutdownTimings,
): Promise<boolean> {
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
    return false;
  }
  // Só falta gravar e o Redis está fora (no prazo, conexão "pronta" é Redis
  // travado: esperar não adianta). No fim da espera, o status pode já ser
  // 'ready' com o evento ainda por sair: aí basta esperar a gravação.
  const onlyWritesPending = activity.running === 0 && activity.unsettled > 0;
  const mayHaveReturned =
    outcome === 'redis-missing' || (outcome === 'timeout' && connection.status !== 'ready');
  if (
    onlyWritesPending &&
    mayHaveReturned &&
    (await nextReconnectSucceeds(connection, WORKER_RECONNECT_ATTEMPT_MAX_MS)) &&
    (await settlesWithin(closing, FORCED_CLOSE_GRACE_MS))
  ) {
    log.info({ outcome }, 'Redis voltou no fim da espera do encerramento: resultados gravados');
    return false;
  }
  if (outcome === 'nothing-to-save') {
    log.warn('Redis fora do ar no encerramento, sem job em andamento: nada a gravar');
  } else if (outcome === 'redis-missing') {
    log.warn(
      { jobs: activity.unsettled, reconnectGraceMs: timings.reconnectGraceMs },
      'Redis fora do ar no encerramento: os jobs terminaram, mas o resultado não pôde ser gravado; eles voltam para a fila como travados e rodam de novo quando o Redis voltar',
    );
  } else if (activity.running > 0) {
    log.error(
      { running: activity.running, jobsTimeoutMs: timings.jobsTimeoutMs },
      'Jobs em andamento passaram do prazo de encerramento e foram abandonados; voltam para a fila como travados e rodam de novo',
    );
  } else {
    log.warn(
      { jobs: activity.unsettled, jobsTimeoutMs: timings.jobsTimeoutMs },
      'Prazo do encerramento esgotado com o Redis fora do ar ou sem responder: os jobs terminaram, mas o resultado não pôde ser gravado; eles voltam para a fila como travados e rodam de novo',
    );
  }
  connection.disconnect();
  await settlesWithin(closing, FORCED_CLOSE_GRACE_MS);
  return true;
}

async function main(): Promise<void> {
  for (const warning of productionWarnings(getEnv())) {
    log.warn(warning);
  }
  // Web Push sem chaves VAPID não impede a subida: só avisa (o e-mail continua sendo enviado).
  const pushWarning = pushConfigWarning(getEnv());
  if (pushWarning !== null) {
    log.warn(pushWarning);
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
