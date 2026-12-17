import 'server-only';
import type { Job } from 'bullmq';
import {
  getQueue,
  getRedis,
  QUEUE_NAMES,
  type QueueName,
  whenRedisReady,
  withTimeout,
} from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import { sanitizeString } from '@/server/lib/logger';
import { maskSecret } from '@/server/lib/secret-mask';
import {
  FAILED_JOB_ERROR_MAX,
  FAILED_JOBS_LIST_LIMIT,
  failedJobRef,
} from '@/shared/rules/system-health';
import { cleanSingleLineText } from '@/shared/rules/text';

/**
 * Jobs falhados e tamanho da fila no BullMQ (a `failed_jobs` e a `jobs` do Laravel; §29).
 *
 * - A lista falhada de cada fila é um ZSET com o instante da falha (`finishedOn`, em ms) como
 *   score: a contagem "desde o batimento anterior" é um `ZCOUNT` por fila, sem ler os jobs.
 * - Nada aqui devolve o payload (`data`): ele pode ter e-mail, ids ou URL assinada. A tela recebe
 *   nome, fila, quando falhou e o resumo do erro, já limpo (`failedJobErrorExcerpt`).
 * - Toda leitura tem prazo (`QUEUE_READ_TIMEOUT_MS`): com o Redis fora, a tela e o batimento
 *   seguem com "indisponível" em vez de pendurar.
 */

/** Prazo de cada leitura da fila (espera da conexão + comandos), para a tela não pendurar. */
export const QUEUE_READ_TIMEOUT_MS = 1_500;

export interface FailedJobView {
  /** `{fila}:{id}`: o que o "Tentar de novo" manda (nunca o payload). */
  ref: string;
  jobId: string;
  name: string;
  queue: QueueName;
  failedAt: Date;
  error: string;
}

export type QueueHealthRead =
  | {
      status: 'ok';
      /** Total nas listas de falhados de todas as filas (retidas por 14 dias, `removeOnFail`). */
      failedTotal: number;
      /** Os mais recentes, de todas as filas, do mais novo para o mais velho. */
      failed: FailedJobView[];
      /** Prontos esperando um worker livre (`wait` + `prioritized`), em todas as filas. */
      waiting: number;
    }
  | { status: 'unavailable' };

const FIRST_LINE = /^[^\r\n]*/;
const EMAIL = /[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[A-Za-z]{2,}/g;
/** Sequência opaca longa (token, hash, base64, caminho com ULID): mascarada como segredo. */
const OPAQUE = /[A-Za-z0-9_\-+/=]{32,}/g;
/** `@` codificado em URL (`ana%40cliente.com.br`): decodificado antes de mascarar o e-mail. */
const ENCODED_AT = /%40/gi;
/** Parâmetros de consulta que escaparam da limpeza do worker: tudo depois de `params:` sai. */
const QUERY_PARAMS = /\s*\bparams\s*:.*$/i;
/** Palavras de segredo (pt-BR e inglês) seguidas de `=`/`:` e um valor: o valor sai. */
const SECRET_ASSIGNMENT =
  /\b(senha|password|passwd|pwd|secret|segredo|token|chave|api[_-]?key)(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&)]+)/gi;
/**
 * Palavra de segredo seguida de espaço e de algo com cara de token (8+ caracteres com dígito):
 * "token IGAAB123456789 inválido". Palavras comuns ("token expirado") ficam.
 */
const SECRET_FOLLOWED =
  /\b(senha|password|secret|segredo|token|chave)(\s+)(?=[A-Za-z0-9._\-+/=]*\d)([A-Za-z0-9._\-+/=]{8,})/gi;

function firstLine(value: string | null | undefined): string {
  return (FIRST_LINE.exec(value ?? '')?.[0] ?? '').trim();
}

/**
 * Resumo do erro de um job falho para a tela: a primeira linha da exceção (`Nome: mensagem`,
 * como o `strtok($job->exception, "\n")` do Blade), sem controles, com os segredos mascarados
 * (tokens em URL e JSON, `Bearer`, os caminhos com token do sistema — `sanitizeString` —, valor
 * de senha/token/chave em qualquer forma, e-mails, inclusive com o `@` codificado em URL, e
 * sequências opacas longas), sem nada depois de `params:` e cortada em 200 caracteres. O erro do banco já chega ao Redis sem
 * os parâmetros da consulta (o worker limpa antes, `scrubDatabaseErrors`), e a primeira linha do
 * `DrizzleQueryError` só tem o SQL com `$1…`. Sem mensagem: "sem mensagem".
 */
export function failedJobErrorExcerpt(job: {
  failedReason?: string | null;
  stacktrace?: readonly string[] | null;
}): string {
  const reason = firstLine(job.failedReason);
  const stack = firstLine(job.stacktrace?.at(-1));
  // O stack começa com "Nome: mensagem": usa-o quando é a mesma mensagem (dá o nome do erro).
  let line = reason;
  if (stack !== '' && (reason === '' || (stack.endsWith(reason) && stack !== reason))) {
    line = stack;
  }
  if (line === '') {
    return 'sem mensagem';
  }
  let safe = sanitizeString(cleanSingleLineText(line).replace(QUERY_PARAMS, ''))
    .replace(SECRET_ASSIGNMENT, '$1$2[REDACTED]')
    .replace(SECRET_FOLLOWED, '$1$2[REDACTED]')
    .replace(ENCODED_AT, '@')
    .replace(EMAIL, '[e-mail]')
    .replace(OPAQUE, (match) => maskSecret(match));
  safe = safe.trim();
  const chars = Array.from(safe);
  if (chars.length > FAILED_JOB_ERROR_MAX) {
    safe = `${chars.slice(0, FAILED_JOB_ERROR_MAX - 1).join('')}…`;
  }
  return safe === '' ? 'sem mensagem' : safe;
}

function toView(queue: QueueName, job: Job): FailedJobView | null {
  if (job.id === undefined) {
    return null;
  }
  return {
    ref: failedJobRef(queue, job.id),
    jobId: job.id,
    name: cleanSingleLineText(job.name).slice(0, 120) || 'job',
    queue,
    failedAt: new Date(job.finishedOn ?? job.timestamp),
    error: failedJobErrorExcerpt(job),
  };
}

/** Espera a conexão compartilhada ficar pronta dentro do prazo (lança `ServiceUnavailableError`). */
async function readyRedis(deadline: number): Promise<void> {
  await whenRedisReady(getRedis(), Math.max(1, deadline - Date.now()));
}

/**
 * Lê, de todas as filas, a lista de falhados (os `limit` mais recentes), o total de falhados e
 * quantos jobs esperam um worker. Redis fora, lento ou com erro → `unavailable` (com o motivo no
 * log de quem chama, se quiser), nunca zero inventado.
 */
export async function readQueueHealth(
  options: { limit?: number; timeoutMs?: number } = {},
): Promise<QueueHealthRead> {
  const limit = options.limit ?? FAILED_JOBS_LIST_LIMIT;
  const timeoutMs = options.timeoutMs ?? QUEUE_READ_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  try {
    await readyRedis(deadline);
    const perQueue = await withTimeout(
      Promise.all(
        QUEUE_NAMES.map(async (name) => {
          const queue = getQueue(name);
          const [jobs, failedCount, waiting] = await Promise.all([
            queue.getFailed(0, limit - 1),
            queue.getFailedCount(),
            queue.getJobCountByTypes('waiting', 'prioritized'),
          ]);
          return {
            failed: jobs.flatMap((job) => toView(name, job) ?? []),
            failedCount,
            waiting,
          };
        }),
      ),
      Math.max(1, deadline - Date.now()),
    );
    const failed = perQueue
      .flatMap((entry) => entry.failed)
      .sort((a, b) => b.failedAt.getTime() - a.failedAt.getTime())
      .slice(0, limit);
    return {
      status: 'ok',
      failed,
      failedTotal: perQueue.reduce((sum, entry) => sum + entry.failedCount, 0),
      waiting: perQueue.reduce((sum, entry) => sum + entry.waiting, 0),
    };
  } catch {
    return { status: 'unavailable' };
  }
}

/**
 * E-mails com link secreto (`sensitive`: convite, redefinição de senha, link de aprovação) usam
 * `removeOnFail: true` — o job falho sai do Redis para o token não ficar lá — e por isso não
 * entram na lista nem no `ZCOUNT` dos falhados. O processador do e-mail registra cada falha
 * neste ZSET (score = instante da falha; membro = `{template}:{id}:{criado}`, sem destinatário
 * nem payload) e o batimento conta à parte, no mesmo alerta, com o texto próprio (reenviar pela
 * tela de origem; ARQUITETURA §29). Guardado 15 dias.
 */
export const SENSITIVE_MAIL_FAILURE_TTL_MS = 15 * 86_400_000;

export function sensitiveMailFailuresKey(): string {
  return `${getEnv().REDIS_PREFIX}:mail:sensitive-failed`;
}

/** Registra a falha de um e-mail `sensitive` (sem dado: só o template, o id e a criação). */
export async function recordSensitiveMailFailure(
  entry: { template: string; jobId: string; createdAt: number },
  at: Date = new Date(),
): Promise<void> {
  const deadline = Date.now() + QUEUE_READ_TIMEOUT_MS;
  await readyRedis(deadline);
  const redis = getRedis();
  const key = sensitiveMailFailuresKey();
  const template = entry.template.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60) || 'email';
  await withTimeout(
    redis
      .multi()
      .zadd(key, at.getTime(), `${template}:${entry.jobId}:${entry.createdAt}`)
      .zremrangebyscore(key, '-inf', `(${at.getTime() - SENSITIVE_MAIL_FAILURE_TTL_MS}`)
      .pexpire(key, SENSITIVE_MAIL_FAILURE_TTL_MS)
      .exec(),
    Math.max(1, deadline - Date.now()),
  );
}

/** Falhas num intervalo: jobs das filas e e-mails com link secreto, contados à parte. */
export interface FailedCounts {
  /** Jobs falhos das filas (estão na lista de Configurações, com "Tentar de novo"). */
  jobs: number;
  /** E-mails `sensitive` que falharam (saem do Redis: só contados, sem lista). */
  linkMails: number;
}

/**
 * Jobs que falharam no intervalo `(since, until]`, em todas as filas, pelo instante da falha
 * (`SystemHealthcheck::checkFailedJobs`; sem batimento anterior, todos até `until`), e, à parte,
 * os e-mails `sensitive` que falharam no mesmo intervalo (o alerta tem um texto próprio para
 * eles: não há o que reenfileirar na tela). O teto `until` (o agora do batimento) evita contar
 * duas vezes a mesma falha em dois batimentos seguidos. Lança `ServiceUnavailableError`/erro do
 * Redis: o batimento registra a falha.
 */
export async function countFailedJobsBetween(
  since: Date | null,
  until: Date,
): Promise<FailedCounts> {
  const deadline = Date.now() + QUEUE_READ_TIMEOUT_MS;
  await readyRedis(deadline);
  const redis = getRedis();
  const min = since === null ? '-inf' : `(${since.getTime()}`;
  const keys = QUEUE_NAMES.map((name) => getQueue(name).toKey('failed'));
  const [linkMails, ...counts] = await withTimeout(
    Promise.all(
      [sensitiveMailFailuresKey(), ...keys].map((key) => redis.zcount(key, min, until.getTime())),
    ),
    Math.max(1, deadline - Date.now()),
  );
  return { jobs: counts.reduce((sum, count) => sum + count, 0), linkMails: linkMails ?? 0 };
}

/**
 * Fim da última janela de jobs falhados que o batimento contou e avisou (ARQUITETURA §29),
 * separado do batimento: uma contagem que falha (Redis lento) ou um alerta que não sai não
 * avançam a janela, e a falha daquele intervalo entra no batimento seguinte. ZSET de um membro
 * só, para o `ZADD GT` (nunca anda para trás, mesmo com duas execuções juntas).
 */
const FAILED_WINDOW_MEMBER = 'fim';
const FAILED_WINDOW_TTL_SECONDS = 15 * 86_400;

export function failedWindowKey(): string {
  return `${getEnv().REDIS_PREFIX}:system-heartbeat:failed-window`;
}

export async function readFailedWindowEnd(): Promise<Date | null> {
  const deadline = Date.now() + QUEUE_READ_TIMEOUT_MS;
  await readyRedis(deadline);
  const score = await withTimeout(
    getRedis().zscore(failedWindowKey(), FAILED_WINDOW_MEMBER),
    Math.max(1, deadline - Date.now()),
  );
  const ms = score === null ? Number.NaN : Number(score);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

/**
 * Avança o fim da janela contada (`ZADD GT`: nunca para trás). Com `onlyIfMissing`, só grava se
 * ainda não há janela (`ZADD NX`): o batimento que não conseguiu contar guarda onde a janela dele
 * começava, para o seguinte não começar depois dela (sem anterior, desde sempre: 0).
 */
export async function advanceFailedWindow(
  until: Date,
  options: { onlyIfMissing?: boolean } = {},
): Promise<void> {
  const deadline = Date.now() + QUEUE_READ_TIMEOUT_MS;
  await readyRedis(deadline);
  const key = failedWindowKey();
  const mode = options.onlyIfMissing === true ? 'NX' : 'GT';
  await withTimeout(
    getRedis()
      .multi()
      .zadd(key, mode, until.getTime(), FAILED_WINDOW_MEMBER)
      .expire(key, FAILED_WINDOW_TTL_SECONDS)
      .exec(),
    Math.max(1, deadline - Date.now()),
  );
}
