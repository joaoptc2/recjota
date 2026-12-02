import 'server-only';
import { type Job, type JobsOptions, Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { getEnv } from '../lib/env';
import { ServiceUnavailableError } from '../lib/errors';
import { logger } from '../lib/logger';

/**
 * Filas BullMQ (Redis). Toda tarefa assíncrona é um job declarado aqui, com
 * fila e payload validado por zod. Uma tentativa por job (`attempts: 1`): o
 * retry de negócio (ex.: backoff da publicação) fica no banco, não na fila.
 */

export const QueueName = {
  Publishing: 'publishing',
  Metrics: 'metrics',
  Mail: 'mail',
  Default: 'default',
} as const;
export type QueueName = (typeof QueueName)[keyof typeof QueueName];
export const QUEUE_NAMES: readonly QueueName[] = Object.values(QueueName);

export const JobName = {
  // publicação (equivalentes a ../app/Jobs/Publishing e posts:dispatch-due)
  DispatchDuePosts: 'dispatch-due-posts',
  CheckContainers: 'check-containers',
  CreateContainer: 'create-container',
  CheckContainerStatus: 'check-container-status',
  PublishContainer: 'publish-container',
  // métricas
  DispatchAccountMetrics: 'dispatch-account-metrics',
  DispatchPostMetrics: 'dispatch-post-metrics',
  SyncAccountMetrics: 'sync-account-metrics',
  SyncPostMetrics: 'sync-post-metrics',
  // e-mail e push
  SendMail: 'send-mail',
  SendPush: 'send-push',
  // rotinas
  RemindPendingApprovals: 'remind-pending-approvals',
  RefreshSocialTokens: 'refresh-social-tokens',
  RefreshCloudTokens: 'refresh-cloud-tokens',
  CleanupTempMedia: 'cleanup-temp-media',
  SendMonthlyReports: 'send-monthly-reports',
  GenerateMonthlyReport: 'generate-monthly-report',
  CleanupLogs: 'cleanup-logs',
  Heartbeat: 'heartbeat',
  ProcessInstagramWebhook: 'process-instagram-webhook',
} as const;
export type JobName = (typeof JobName)[keyof typeof JobName];

const id = z.number().int().positive();
/** Payload de job de post: idempotência por post + versão (`current_version`). */
const postVersionPayload = z.object({ postId: id, version: id });
/** Disparo de rotina agendada: sem dados. */
const tickPayload = z.object({}).strict();

export interface JobDefinition {
  queue: QueueName;
  schema: z.ZodType;
}

export const jobDefinitions = {
  [JobName.DispatchDuePosts]: { queue: QueueName.Publishing, schema: tickPayload },
  [JobName.CheckContainers]: { queue: QueueName.Publishing, schema: tickPayload },
  [JobName.CreateContainer]: { queue: QueueName.Publishing, schema: postVersionPayload },
  [JobName.CheckContainerStatus]: { queue: QueueName.Publishing, schema: postVersionPayload },
  [JobName.PublishContainer]: { queue: QueueName.Publishing, schema: postVersionPayload },

  [JobName.DispatchAccountMetrics]: { queue: QueueName.Metrics, schema: tickPayload },
  [JobName.DispatchPostMetrics]: { queue: QueueName.Metrics, schema: tickPayload },
  [JobName.SyncAccountMetrics]: {
    queue: QueueName.Metrics,
    schema: z.object({ socialAccountId: id, date: z.iso.date() }),
  },
  [JobName.SyncPostMetrics]: { queue: QueueName.Metrics, schema: z.object({ postId: id }) },

  [JobName.SendMail]: {
    queue: QueueName.Mail,
    schema: z.object({
      template: z.string().min(1),
      to: z.array(z.email()).min(1),
      data: z.record(z.string(), z.unknown()).default({}),
    }),
  },
  [JobName.SendPush]: {
    queue: QueueName.Mail,
    schema: z.object({
      userId: id,
      title: z.string().min(1),
      body: z.string(),
      url: z.string().optional(),
    }),
  },

  [JobName.RemindPendingApprovals]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.RefreshSocialTokens]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.RefreshCloudTokens]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.CleanupTempMedia]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.SendMonthlyReports]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.GenerateMonthlyReport]: {
    queue: QueueName.Default,
    schema: z.object({
      clientId: id,
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'use o formato AAAA-MM'),
      send: z.boolean().default(false),
    }),
  },
  [JobName.CleanupLogs]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.Heartbeat]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.ProcessInstagramWebhook]: {
    queue: QueueName.Default,
    schema: z.object({ payload: z.record(z.string(), z.unknown()) }),
  },
} as const satisfies Record<JobName, JobDefinition>;

type Definitions = typeof jobDefinitions;
/** O que se passa para `enqueue` (antes dos padrões do zod). */
export type JobPayload<N extends JobName> = z.input<Definitions[N]['schema']>;
/** O que o processador recebe (já validado). */
export type JobData<N extends JobName> = z.output<Definitions[N]['schema']>;

export class JobPayloadError extends Error {
  constructor(name: string, error: z.ZodError) {
    super(`Payload inválido para o job "${name}": ${z.prettifyError(error)}`);
    this.name = 'JobPayloadError';
  }
}

/** Valida o payload de um job; lança `JobPayloadError`. */
export function parseJobPayload<N extends JobName>(name: N, payload: unknown): JobData<N> {
  const definition: JobDefinition | undefined = jobDefinitions[name];
  if (definition === undefined) {
    throw new Error(`Job desconhecido: "${name}". Declare-o em src/server/jobs/queues.ts.`);
  }
  const result = definition.schema.safeParse(payload);
  if (!result.success) {
    throw new JobPayloadError(name, result.error);
  }
  return result.data as JobData<N>;
}

export function isJobName(value: string): value is JobName {
  return Object.hasOwn(jobDefinitions, value);
}

/** Opções padrão de todo job: uma tentativa, limpeza automática do histórico. */
export const DEFAULT_JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: { age: 24 * 3600, count: 1000 },
  removeOnFail: { age: 14 * 24 * 3600, count: 5000 },
} as const satisfies JobsOptions;

/**
 * Id de job determinístico para idempotência: o mesmo id nunca entra duas
 * vezes na fila. Ex.: jobIdFor(JobName.CreateContainer, post.id, post.currentVersion).
 */
export function jobIdFor(name: JobName, ...parts: Array<string | number>): string {
  // O BullMQ não aceita ':' em id customizado.
  return [name, ...parts].map((part) => String(part).replaceAll(':', '_')).join('-');
}

// ---------------------------------------------------------------------------
// Conexão e filas (memoizadas; em desenvolvimento ficam em globalThis para o
// hot reload do Next não abrir conexões novas).

interface QueueState {
  redis: Redis | undefined;
  queues: Map<QueueName, Queue>;
}

const GLOBAL_KEY = Symbol.for('recjota.queues');
type GlobalWithQueues = typeof globalThis & { [GLOBAL_KEY]?: QueueState };

function queueState(): QueueState {
  const holder = globalThis as GlobalWithQueues;
  holder[GLOBAL_KEY] ??= { redis: undefined, queues: new Map() };
  return holder[GLOBAL_KEY];
}

/**
 * Tempo máximo, em ms, de um comando no Redis compartilhado (rate limit,
 * produtores de fila) e da espera pela conexão ao enfileirar. Sem limite, com
 * o Redis fora do ar o ioredis guardaria o comando para sempre e a Server
 * Action nunca responderia.
 */
export const REDIS_COMMAND_TIMEOUT_MS = 2_000;
const REDIS_ERROR_LOG_INTERVAL_MS = 30_000;

/**
 * Ouvinte de `error` com log limitado (no máximo 1 a cada 30 s por origem):
 * sem ouvinte o ioredis escreve "Unhandled error event" no stderr, fora do
 * JSON do pino, a cada tentativa de reconexão.
 */
export function throttledRedisErrorLogger(source: string): (error: unknown) => void {
  let lastLoggedAt = 0;
  let suppressed = 0;
  return (error: unknown) => {
    const now = Date.now();
    if (now - lastLoggedAt < REDIS_ERROR_LOG_INTERVAL_MS) {
      suppressed += 1;
      return;
    }
    lastLoggedAt = now;
    logger.error(
      { err: error, source, suppressed },
      'Redis indisponível: confira se o serviço redis está no ar (docker compose ps redis) e o REDIS_URL.',
    );
    suppressed = 0;
  };
}

export interface RedisConnectionOptions {
  /**
   * Conexão de Worker do BullMQ (comandos bloqueantes): `maxRetriesPerRequest:
   * null` (exigência do BullMQ) e sem `commandTimeout`. As demais conexões
   * falham rápido quando o Redis não responde.
   */
  blocking?: boolean;
}

/** Nova conexão ioredis, sempre com ouvinte de `error`. */
export function createRedisConnection(options: RedisConnectionOptions = {}): Redis {
  const redis = options.blocking
    ? new Redis(getEnv().REDIS_URL, { maxRetriesPerRequest: null, enableReadyCheck: true })
    : new Redis(getEnv().REDIS_URL, {
        // A fila offline continua ligada (comandos esperam a reconexão), mas
        // cada um desiste depois de 1 nova tentativa ou de 2 s sem resposta.
        maxRetriesPerRequest: 1,
        commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
        connectTimeout: REDIS_COMMAND_TIMEOUT_MS,
        enableReadyCheck: true,
      });
  redis.on('error', throttledRedisErrorLogger(options.blocking ? 'redis-worker' : 'redis'));
  return redis;
}

/**
 * Conexão ioredis compartilhada do processo: rate limit e filas produtoras
 * (web e worker). O Worker do BullMQ usa uma conexão própria bloqueante.
 */
export function getRedis(): Redis {
  const current = queueState();
  current.redis ??= createRedisConnection();
  return current.redis;
}

/** Espera `promise` por até `ms`; depois rejeita com `ServiceUnavailableError`. */
export async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new ServiceUnavailableError(undefined, { details: { timeoutMs: ms } })),
      ms,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Prefixo das chaves do BullMQ no Redis (isola ambientes e execuções de teste). */
export function queuePrefix(): string {
  return `${getEnv().REDIS_PREFIX}:bull`;
}

/** Fila BullMQ (memoizada) para produzir jobs ou consultar estado. */
export function getQueue(name: QueueName): Queue {
  const current = queueState();
  let queue = current.queues.get(name);
  if (queue === undefined) {
    queue = new Queue(name, {
      connection: getRedis(),
      prefix: queuePrefix(),
      defaultJobOptions: DEFAULT_JOB_OPTIONS,
    });
    queue.on('error', throttledRedisErrorLogger(`queue:${name}`));
    current.queues.set(name, queue);
  }
  return queue;
}

export interface EnqueueOptions {
  /** Atraso em milissegundos. */
  delay?: number;
  /** Id determinístico (ver `jobIdFor`): reenfileirar o mesmo id não duplica. */
  jobId?: string;
  priority?: number;
  /** Sobrescreve a limpeza do histórico (ex.: `true` apaga o job assim que termina). */
  removeOnComplete?: JobsOptions['removeOnComplete'];
  removeOnFail?: JobsOptions['removeOnFail'];
}

/**
 * Enfileira um job com payload validado. Lança `JobPayloadError` se o payload
 * for inválido e `ServiceUnavailableError` (503) se o Redis não responder em
 * até 2 s. Espera a fila ficar pronta antes do `add` (e não o `add` em si),
 * para não deixar um `add` pendente que rodaria quando o Redis voltasse; o
 * `add` já é limitado pelo `commandTimeout` da conexão.
 */
export async function enqueue<N extends JobName>(
  name: N,
  payload: JobPayload<N>,
  options: EnqueueOptions = {},
): Promise<Job> {
  const data = parseJobPayload(name, payload);
  const queueName = jobDefinitions[name].queue;
  const queue = getQueue(queueName);
  try {
    await withTimeout(queue.waitUntilReady(), REDIS_COMMAND_TIMEOUT_MS);
  } catch (error) {
    if (!(error instanceof ServiceUnavailableError)) {
      // A inicialização da fila falhou de vez: a próxima chamada cria outra.
      const current = queueState();
      if (current.queues.get(queueName) === queue) {
        current.queues.delete(queueName);
        void queue.close().catch(() => undefined);
      }
      throw new ServiceUnavailableError(undefined, { cause: error });
    }
    throw error;
  }
  const jobOptions: JobsOptions = {};
  if (options.delay !== undefined) jobOptions.delay = options.delay;
  if (options.jobId !== undefined) jobOptions.jobId = options.jobId;
  if (options.priority !== undefined) jobOptions.priority = options.priority;
  if (options.removeOnComplete !== undefined)
    jobOptions.removeOnComplete = options.removeOnComplete;
  if (options.removeOnFail !== undefined) jobOptions.removeOnFail = options.removeOnFail;
  try {
    return await queue.add(name, data, jobOptions);
  } catch (error) {
    logger.error({ err: error, job: name }, 'Não foi possível enfileirar o job');
    throw new ServiceUnavailableError(undefined, { cause: error });
  }
}

/** Fecha as filas e a conexão compartilhada (encerramento gracioso, fim dos testes). */
export async function closeQueues(): Promise<void> {
  const current = queueState();
  const queues = [...current.queues.values()];
  current.queues.clear();
  await Promise.all(queues.map((queue) => queue.close()));
  const redis = current.redis;
  current.redis = undefined;
  if (redis !== undefined && redis.status !== 'end') {
    await redis.quit().catch(() => redis.disconnect());
  }
}
