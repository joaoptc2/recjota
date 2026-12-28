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
  /**
   * Avisos no aparelho (Web Push, §23): fila própria desde a Fase E (§8.1). Na `mail`, um SMTP
   * lento ocupava as vagas e atrasava os avisos; aqui o push não espera atrás do e-mail.
   */
  Push: 'push',
  /** PDF dos relatórios (Chromium): um por vez no worker (ARQUITETURA §28). */
  Reports: 'reports',
  /**
   * Só o batimento do worker (ARQUITETURA §29): fila leve própria, para o batimento nunca esperar
   * atrás de ffmpeg, importação ou limpeza na `default` e dar um "worker parado" falso.
   */
  System: 'system',
  /**
   * Provas das galerias (marca d'água com sharp, CPU): fila própria com concorrência 1, para 300
   * fotos de uma sessão não ocuparem as vagas da `default` (ESPEC-FASES-2-4, F.7).
   */
  Galleries: 'galleries',
  /** .zip das entregas das galerias (E/S de disco): concorrência 1 (F.7, `build-gallery-zip`). */
  Deliveries: 'deliveries',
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
  /** "Esqueci a senha": procura a pessoa, gera o token e manda o e-mail (SEC-04, §15). */
  RequestPasswordReset: 'request-password-reset',
  // rotinas
  RemindPendingApprovals: 'remind-pending-approvals',
  RefreshSocialTokens: 'refresh-social-tokens',
  RefreshCloudTokens: 'refresh-cloud-tokens',
  CleanupTempMedia: 'cleanup-temp-media',
  PurgeExpiredSessions: 'purge-expired-sessions',
  // mídia: miniatura, preview e quadro de capa (sharp/ffmpeg) de um arquivo enviado
  GenerateMediaDerivatives: 'generate-media-derivatives',
  SendMonthlyReports: 'send-monthly-reports',
  GenerateMonthlyReport: 'generate-monthly-report',
  CleanupLogs: 'cleanup-logs',
  Heartbeat: 'heartbeat',
  ProcessInstagramWebhook: 'process-instagram-webhook',
  // nuvem: baixa o arquivo do Drive/OneDrive, valida e grava a mídia com miniatura (seção 26)
  ImportCloudFile: 'import-cloud-file',
  // galerias: prova (1600 px com marca d'água) e grade (480 px) de uma foto (ESPEC-FASES-2-4, F.7)
  GenerateGalleryProof: 'generate-gallery-proof',
  // galerias: .zip das fotos liberadas, sem marca d'água, guardado 7 dias (ESPEC-FASES-2-4, F.7)
  BuildGalleryZip: 'build-gallery-zip',
  // galerias: lembretes do prazo, prazo vencido, avisos de validade, encerrar as vencidas, .zip
  // vencidos e provas presas (agendador `galerias-rotina`, de hora em hora; F.7)
  GalleryRoutines: 'gallery-routines',
  // galerias: provas de encerradas há 90 dias, trilha antiga, pastas e .zip sem registro
  // (agendador `galerias-limpeza`, diário; F.7)
  GalleryCleanup: 'gallery-cleanup',
  // comercial: PDF com a marca a partir do HTML guardado (versão enviada do orçamento ou comprovante
  // do aceite), na fila `reports` (um Chromium por vez; ESPEC-FASES-2-4, A.7 e G.7; passo C5)
  RenderCommercialPdf: 'render-commercial-pdf',
  // financeiro: fees do mês, avisos de reajuste e de fim, conferência e batimento `financeiro`
  // (agendador `financeiro-diario`, 06:17 em Recife; ESPEC-FASES-2-4, H.8; passo F4-5)
  RunFinanceDaily: 'run-finance-daily',
  // comercial: vence os orçamentos enviados com a validade passada (agendador
  // `expirar-orcamentos`, de hora em hora) e manda os lembretes do orçamento e do contrato com link
  // novo (agendador `lembrar-comercial`, 09:20 em Recife; ESPEC-FASES-2-4, G.7; passo C8)
  ExpireQuotes: 'expire-quotes',
  RemindCommercial: 'remind-commercial',
  // cobrança: régua de lembretes −3, 0, +3 e +10 dias do vencimento, com link novo a cada envio
  // (agendador `lembrar-cobrancas`, 09:10 em Recife; ESPEC-FASES-2-4, A.11 e H.8; passo F4-6)
  DispatchFinanceReminders: 'dispatch-finance-reminders',
} as const;
export type JobName = (typeof JobName)[keyof typeof JobName];

const id = z.number().int().positive();
/** Payload de job de post: idempotência por post + versão (`current_version`). */
const postVersionPayload = z.object({ postId: id, version: id });
/** Disparo de rotina agendada: sem dados. */
const tickPayload = z.object({}).strict();
/**
 * ULID do cliente de que o e-mail ou o aviso fala (o template e o aparelho não o usam): o marcador
 * da exclusão LGPD (`purgeClientMailJobs`, `purgeClientPushJobs`) e da conferência do worker
 * (ARQUITETURA §30).
 */
const clientMarker = z
  .string()
  .regex(/^[0-9A-HJKMNP-TV-Z]{26}$/)
  .optional();
/** Caminho do próprio site (aviso no aparelho), nunca link com token. */
const sitePath = z.string().regex(/^\/(?!\/)/, 'caminho do próprio site, começando com /');

/**
 * Job `send-mail`/`send-push` que o worker descartou porque o cliente (ou o post) que ele cita não
 * existe mais (revisão E5, LGPD-RESTO-NA-FILA; ARQUITETURA §30): o processador troca os dados do
 * próprio job por esta forma, só com o marcador `discarded` e os ids, para que o registro concluído
 * ou falho não guarde nome, legenda nem destinatário. Rodar de novo ("Tentar de novo") só o descarta
 * outra vez.
 */
export interface DiscardedJobData {
  discarded: true;
}

/** Os dados do job são os de um job descartado (só ids)? */
export function isDiscardedJob(data: unknown): data is DiscardedJobData {
  return (data as { discarded?: unknown } | null)?.discarded === true;
}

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
    schema: z.union([
      z.object({
        template: z.string().min(1),
        to: z.array(z.email()).min(1),
        data: z.record(z.string(), z.unknown()).default({}),
        clientUlid: clientMarker,
      }),
      // Descartado pelo worker (cliente excluído): só o template e o marcador (`DiscardedJobData`).
      z
        .object({
          discarded: z.literal(true),
          template: z.string().min(1),
          clientUlid: clientMarker,
        })
        .strict(),
    ]),
  },
  [JobName.RequestPasswordReset]: {
    queue: QueueName.Mail,
    // Só o e-mail digitado (já validado e normalizado); nunca o token, gerado no worker.
    schema: z.object({ email: z.string().trim().min(1).max(255) }).strict(),
  },
  [JobName.SendPush]: {
    queue: QueueName.Push,
    // Aviso no aparelho (`src/server/push`): caminho do próprio site, nunca link com token.
    schema: z.union([
      z.object({
        userId: id,
        title: z.string().min(1).max(200),
        body: z.string().max(400),
        url: sitePath,
        tag: z.string().min(1).max(64),
        clientUlid: clientMarker,
      }),
      // Descartado pelo worker (post ou cliente que sumiu): sem título nem texto
      // (`DiscardedJobData`); o caminho e a tag só levam o ULID do post.
      z
        .object({
          discarded: z.literal(true),
          userId: id,
          url: sitePath,
          tag: z.string().min(1).max(64),
          clientUlid: clientMarker,
        })
        .strict(),
    ]),
  },

  [JobName.RemindPendingApprovals]: {
    queue: QueueName.Default,
    // Janela do lembrete em horas (`approvals:remind --horas=24`, APROVACAO-061, APROVACAO-309).
    schema: z.object({ hours: z.number().int().min(1).max(168).default(24) }).strict(),
  },
  [JobName.RefreshSocialTokens]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.RefreshCloudTokens]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.CleanupTempMedia]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.PurgeExpiredSessions]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.GenerateMediaDerivatives]: {
    queue: QueueName.Default,
    schema: z.object({ assetId: id }),
  },
  [JobName.SendMonthlyReports]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.GenerateMonthlyReport]: {
    // Fila própria com concorrência 1: um Chromium por vez (ARQUITETURA §28). Só ids e o mês.
    queue: QueueName.Reports,
    schema: z.object({
      clientId: id,
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'use o formato AAAA-MM'),
      send: z.boolean().default(false),
      /** O pedido (`report_requests`) que este job atende; sem ele (CLI, D4), o job cria um. */
      requestId: id.nullable().default(null),
      /** Quem pediu (vai para `reports.generated_by`, METRICAS-056); nulo no envio do dia 1. */
      generatedBy: id.nullable().default(null),
    }),
  },
  [JobName.CleanupLogs]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.Heartbeat]: { queue: QueueName.System, schema: tickPayload },
  [JobName.ProcessInstagramWebhook]: {
    queue: QueueName.Default,
    schema: z.object({ payload: z.record(z.string(), z.unknown()) }),
  },
  [JobName.ImportCloudFile]: {
    queue: QueueName.Default,
    // Só referências (nunca o token): o job relê a conexão e renova o token sozinho.
    schema: z.object({
      importId: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
      connectionId: id,
      clientId: id,
      fileId: z.string().min(1).max(200),
      folderId: id.nullable(),
      userId: id,
    }),
  },
  [JobName.GenerateGalleryProof]: {
    queue: QueueName.Galleries,
    // Só o id do item e o hash da marca pedida: o job relê tudo e descarta se a marca mudou.
    schema: z.object({ itemId: id, watermarkHash: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
  },
  [JobName.BuildGalleryZip]: {
    queue: QueueName.Deliveries,
    // Só o id do pedido: o job relê o pedido, a galeria e as fotos liberadas.
    schema: z.object({ downloadId: id }).strict(),
  },
  [JobName.GalleryRoutines]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.GalleryCleanup]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.RenderCommercialPdf]: {
    queue: QueueName.Reports,
    // Só o tipo e o id da linha (versão do orçamento, aceite ou versão do contrato): o job relê o
    // HTML guardado, confere o hash e grava o PDF uma vez só. Contrato (C7b): `contract_version`
    // (o PDF enviado para assinatura) e `contract_final` (assinado, com a página de evidências).
    schema: z
      .object({
        kind: z.enum(['quote_version', 'quote_receipt', 'contract_version', 'contract_final']),
        id,
      })
      .strict(),
  },
  // Financeiro (passo F4-5): disparo sem dados; a rotina usa a trava `finance-daily` (uma por vez).
  [JobName.RunFinanceDaily]: { queue: QueueName.Default, schema: tickPayload },
  // Comercial (passo C8): disparos sem dados; cada documento é travado e reivindicado na rotina.
  [JobName.ExpireQuotes]: { queue: QueueName.Default, schema: tickPayload },
  [JobName.RemindCommercial]: { queue: QueueName.Default, schema: tickPayload },
  // Cobrança (passo F4-6): disparo sem dados; cada título é reivindicado uma vez por estágio.
  [JobName.DispatchFinanceReminders]: { queue: QueueName.Default, schema: tickPayload },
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
 * produtores de fila) e da espera pela conexão pronta. Sem limite, com o
 * Redis fora do ar a Server Action nunca responderia.
 */
export const REDIS_COMMAND_TIMEOUT_MS = 2_000;
const ERROR_LOG_INTERVAL_MS = 30_000;

/**
 * Limita um log de erro repetitivo: `report` roda no máximo 1 vez a cada
 * `intervalMs` (30 s); as chamadas suprimidas no meio são contadas e vão no
 * próximo log. Com o Redis fora, ioredis, filas e workers emitem `error` a
 * cada tentativa de reconexão.
 */
export function throttledErrorReporter(
  report: (error: unknown, suppressed: number) => void,
  intervalMs = ERROR_LOG_INTERVAL_MS,
): (error: unknown) => void {
  let lastReportedAt = Number.NEGATIVE_INFINITY;
  let suppressed = 0;
  return (error: unknown) => {
    const now = Date.now();
    if (now - lastReportedAt < intervalMs) {
      suppressed += 1;
      return;
    }
    lastReportedAt = now;
    report(error, suppressed);
    suppressed = 0;
  };
}

/**
 * Ouvinte de `error` com log limitado (no máximo 1 a cada 30 s por origem):
 * sem ouvinte o ioredis escreve "Unhandled error event" no stderr, fora do
 * JSON do pino, a cada tentativa de reconexão.
 */
export function throttledRedisErrorLogger(source: string): (error: unknown) => void {
  return throttledErrorReporter((error, suppressed) => {
    logger.error(
      { err: error, source, suppressed },
      'Redis indisponível: confira se o serviço redis está no ar (docker compose ps redis) e o REDIS_URL.',
    );
  });
}

export interface RedisConnectionOptions {
  /**
   * Conexão passada aos Workers do BullMQ (a principal de cada Worker; a
   * bloqueante, de busca de jobs, é uma cópia dela): `maxRetriesPerRequest:
   * null` (exigência do BullMQ), sem `commandTimeout` e com reconexão rápida
   * (`workerReconnectDelay`). As demais conexões falham rápido quando o Redis
   * não responde.
   */
  blocking?: boolean;
}

/** Espera máxima, em ms, entre duas tentativas de reconexão da conexão do Worker. */
export const WORKER_RECONNECT_MAX_DELAY_MS = 1_000;

/**
 * Tempo máximo de uma tentativa de conexão da conexão do Worker (o padrão do
 * ioredis é 10 s). Com o Redis num host que não responde (rede partida, IP de
 * um contêiner parado), uma tentativa só falharia depois disso, e um Redis que
 * voltasse nesse meio só seria visto na tentativa seguinte.
 */
export const WORKER_CONNECT_TIMEOUT_MS = 1_000;

/**
 * Quanto basta esperar, a partir de qualquer momento, para ver o resultado de
 * uma tentativa de reconexão da conexão do Worker que comece depois dele: a
 * espera até a próxima tentativa (até 1 s + 99 ms) mais a própria tentativa
 * (até 1 s), com folga para a checagem de prontidão.
 */
export const WORKER_RECONNECT_ATTEMPT_MAX_MS =
  WORKER_RECONNECT_MAX_DELAY_MS + 100 + WORKER_CONNECT_TIMEOUT_MS + 400;

/**
 * Espera antes da tentativa `times` (a partir de 1) de reconectar a conexão do
 * Worker: 50 ms dobrando até 1 s, mais 0–99 ms de folga aleatória.
 *
 * O padrão do ioredis vai até 5 s (+0–200 ms): depois de ~6 s de queda, um
 * Redis que voltasse só seria visto até 5,2 s depois, e no encerramento a
 * espera pela reconexão (`reconnectGraceMs`, 10 s em `src/worker/main.ts`)
 * desistiria com o Redis já no ar, abandonando a gravação dos jobs que
 * terminaram. Com 1 s (e cada tentativa limitada a `WORKER_CONNECT_TIMEOUT_MS`),
 * a volta é vista em até `WORKER_RECONNECT_ATTEMPT_MAX_MS`; o encerramento
 * espera esse resultado quando a janela acaba com o Redis fora. O que importa é a
 * própria conexão passada aos Workers: o BullMQ a usa como conexão principal
 * de cada Worker (compartilhada, sem cópia), e é por ela que vão a renovação
 * do lock e a gravação do resultado (`moveToCompleted`/`moveToFailed`). A
 * cópia bloqueante que ele abre por Worker para buscar jobs (`duplicate()`)
 * herda a opção, mas é derrubada logo no início do `close()`.
 */
export function workerReconnectDelay(times: number): number {
  const exponential = Math.min(50 * 2 ** (times - 1), WORKER_RECONNECT_MAX_DELAY_MS);
  return exponential + Math.floor(Math.random() * 100);
}

/**
 * Nova conexão ioredis, sempre com ouvinte de `error`.
 *
 * A conexão comum (rate limit, produtores de fila, health) não guarda nem
 * reenvia comando: **o que recebeu 503 não roda depois**, quando o Redis
 * voltar. No ioredis o `commandTimeout` rejeita a promessa mas deixa o
 * comando na fila offline (reenviada na reconexão) ou na lista dos já
 * escritos sem resposta (reenviada com `autoResendUnfulfilledCommands`);
 * sem as duas, o usuário veria "serviço fora do ar" e o e-mail sairia ou a
 * tentativa contaria assim mesmo. Por isso quem usa espera a conexão ficar
 * pronta antes de mandar o comando (`whenRedisReady`), com o mesmo limite.
 * Resta um caso que não dá para evitar: Redis travado (não caído) que
 * executa, ao destravar, o comando que já estava no socket.
 */
export function createRedisConnection(options: RedisConnectionOptions = {}): Redis {
  const redis = options.blocking
    ? new Redis(getEnv().REDIS_URL, {
        maxRetriesPerRequest: null,
        enableReadyCheck: true,
        retryStrategy: workerReconnectDelay,
        connectTimeout: WORKER_CONNECT_TIMEOUT_MS,
      })
    : new Redis(getEnv().REDIS_URL, {
        maxRetriesPerRequest: 1,
        commandTimeout: REDIS_COMMAND_TIMEOUT_MS,
        connectTimeout: REDIS_COMMAND_TIMEOUT_MS,
        enableReadyCheck: true,
        enableOfflineQueue: false,
        autoResendUnfulfilledCommands: false,
      });
  redis.on('error', throttledRedisErrorLogger(options.blocking ? 'redis-worker' : 'redis'));
  return redis;
}

/**
 * Conexão ioredis compartilhada do processo: rate limit, filas produtoras e
 * health (web e worker). O Worker do BullMQ usa uma conexão própria
 * bloqueante. Sem fila offline: comando direto nela espera `whenRedisReady`
 * antes, senão é recusado enquanto a conexão não está pronta.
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

// Uma espera por conexão (2 ouvintes), por mais requisições que aguardem.
const readyWaiters = new WeakMap<Redis, Promise<void>>();

function nextReady(redis: Redis): Promise<void> {
  let waiter = readyWaiters.get(redis);
  if (waiter === undefined) {
    waiter = new Promise<void>((resolve, reject) => {
      const done = () => {
        redis.off('ready', onReady);
        redis.off('end', onEnd);
        readyWaiters.delete(redis);
      };
      const onReady = () => {
        done();
        resolve();
      };
      const onEnd = () => {
        done();
        reject(new Error('A conexão com o Redis foi encerrada.'));
      };
      redis.on('ready', onReady);
      redis.on('end', onEnd);
    });
    waiter.catch(() => undefined);
    readyWaiters.set(redis, waiter);
  }
  return waiter;
}

/**
 * Espera a conexão ficar pronta por até `ms` (2 s), sem mandar comando
 * nenhum; depois, ou com a conexão encerrada, lança `ServiceUnavailableError`
 * (503). Na conexão comum (sem fila offline) é o que deixa o primeiro comando
 * do processo esperar a conexão inicial e um comando durante a queda falhar
 * em vez de ficar guardado.
 */
export async function whenRedisReady(
  redis: Redis,
  ms: number = REDIS_COMMAND_TIMEOUT_MS,
): Promise<void> {
  if (redis.status === 'ready') {
    return;
  }
  if (redis.status === 'end' || ms <= 0) {
    throw new ServiceUnavailableError(undefined, { details: { redis: redis.status } });
  }
  if (redis.status === 'wait') {
    void redis.connect().catch(() => undefined);
  }
  try {
    await withTimeout(nextReady(redis), ms);
  } catch (error) {
    if (error instanceof ServiceUnavailableError) {
      throw error;
    }
    throw new ServiceUnavailableError(undefined, { cause: error });
  }
}

/**
 * Fecha uma conexão sem travar: `QUIT` (limitado a 2 s) se está pronta; se
 * não está (Redis fora), `disconnect()`, que descarta na hora o que estiver
 * esperando — um `QUIT` entraria na fila da conexão do Worker e esperaria a
 * volta do Redis para sempre.
 */
export async function closeRedisConnection(redis: Redis): Promise<void> {
  if (redis.status === 'end') {
    return;
  }
  if (redis.status !== 'ready') {
    redis.disconnect();
    return;
  }
  await withTimeout(redis.quit(), REDIS_COMMAND_TIMEOUT_MS).catch(() => redis.disconnect());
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
 * Espera a fila inicializar e a conexão compartilhada ficar pronta, até o
 * `deadline` (uma espera só por requisição, inclusive quando ela enfileira
 * vários jobs: `enqueueMany`). Inicializada uma vez, a fila não espera mais,
 * mas a conexão pode ter caído depois: por isso a conferência dela vem sempre.
 */
async function readyQueue(queueName: QueueName, deadline: number): Promise<Queue> {
  const redis = getRedis();
  const queue = getQueue(queueName);
  try {
    await withTimeout(queue.waitUntilReady(), Math.max(0, deadline - Date.now()));
    await whenRedisReady(redis, deadline - Date.now());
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
  return queue;
}

function jobOptionsOf(options: EnqueueOptions = {}): JobsOptions {
  const jobOptions: JobsOptions = {};
  if (options.delay !== undefined) jobOptions.delay = options.delay;
  if (options.jobId !== undefined) jobOptions.jobId = options.jobId;
  if (options.priority !== undefined) jobOptions.priority = options.priority;
  if (options.removeOnComplete !== undefined)
    jobOptions.removeOnComplete = options.removeOnComplete;
  if (options.removeOnFail !== undefined) jobOptions.removeOnFail = options.removeOnFail;
  return jobOptions;
}

/**
 * Enfileira um job com payload validado. Lança `JobPayloadError` se o payload
 * for inválido e `ServiceUnavailableError` (503) se o Redis não ficar pronto
 * em até 2 s ou não responder ao `add` em até 2 s (`commandTimeout`). Espera
 * a fila e a conexão ficarem prontas antes do `add`, e a conexão não guarda
 * nem reenvia comando (`createRedisConnection`): um enqueue que respondeu 503
 * não entra na fila quando o Redis volta.
 */
export async function enqueue<N extends JobName>(
  name: N,
  payload: JobPayload<N>,
  options: EnqueueOptions = {},
): Promise<Job> {
  const data = parseJobPayload(name, payload);
  const queue = await readyQueue(jobDefinitions[name].queue, Date.now() + REDIS_COMMAND_TIMEOUT_MS);
  try {
    return await queue.add(name, data, jobOptionsOf(options));
  } catch (error) {
    logger.error({ err: error, job: name }, 'Não foi possível enfileirar o job');
    throw new ServiceUnavailableError(undefined, { cause: error });
  }
}

/** Um job de `enqueueMany`: nome, payload e as opções de `enqueue`. */
export interface EnqueueItem<N extends JobName = JobName> {
  name: N;
  payload: JobPayload<N>;
  options?: EnqueueOptions;
}

/**
 * Enfileira vários jobs de uma vez (os e-mails e avisos de um caso de uso,
 * B-14): valida todos os payloads antes, espera a conexão **uma vez só** (o
 * mesmo prazo de 2 s de `enqueue`) e manda um `addBulk` por fila (no BullMQ,
 * um MULTI: entram todos ou nenhum). Com o Redis fora do ar, a requisição
 * espera no máximo esses 2 s, não 2 s por job (um envio com equipe de quatro
 * pessoas esperava ~8 s; "Aprovar todos", minutos). Lança `JobPayloadError`
 * ou `ServiceUnavailableError` (503); depois do primeiro 503 não tenta o
 * resto.
 */
export async function enqueueMany(items: readonly EnqueueItem[]): Promise<Job[]> {
  if (items.length === 0) {
    return [];
  }
  const byQueue = new Map<QueueName, Array<{ name: JobName; data: unknown; opts: JobsOptions }>>();
  for (const item of items) {
    const data = parseJobPayload(item.name, item.payload);
    const queueName = jobDefinitions[item.name].queue;
    const list = byQueue.get(queueName) ?? [];
    list.push({ name: item.name, data, opts: jobOptionsOf(item.options) });
    byQueue.set(queueName, list);
  }
  const deadline = Date.now() + REDIS_COMMAND_TIMEOUT_MS;
  const ready: Array<[Queue, Array<{ name: JobName; data: unknown; opts: JobsOptions }>]> = [];
  for (const [queueName, list] of byQueue) {
    ready.push([await readyQueue(queueName, deadline), list]);
  }
  const jobs: Job[] = [];
  for (const [queue, list] of ready) {
    try {
      jobs.push(...(await queue.addBulk(list)));
    } catch (error) {
      logger.error(
        { err: error, jobs: list.map((job) => job.name) },
        'Não foi possível enfileirar os jobs',
      );
      throw new ServiceUnavailableError(undefined, { cause: error });
    }
  }
  return jobs;
}

/** Fecha as filas e a conexão compartilhada (encerramento gracioso, fim dos testes). */
export async function closeQueues(): Promise<void> {
  const current = queueState();
  const queues = [...current.queues.values()];
  current.queues.clear();
  await Promise.all(queues.map((queue) => queue.close()));
  const redis = current.redis;
  current.redis = undefined;
  if (redis !== undefined) {
    await closeRedisConnection(redis);
  }
}
