import 'server-only';
import { z } from 'zod';
import { consumeRateLimit, RATE_LIMITS } from '@/server/auth/rate-limit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { settingPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import {
  getQueue,
  getRedis,
  JobName,
  parseJobPayload,
  QUEUE_NAMES,
  type QueueName,
  REDIS_COMMAND_TIMEOUT_MS,
  whenRedisReady,
  withTimeout,
} from '@/server/jobs/queues';
import {
  DomainError,
  describeWait,
  NotFoundError,
  RateLimitedError,
  ServiceUnavailableError,
} from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { reopenFailedCommercialPdf } from '@/server/modules/commercial/pdf-job';
import { reopenFailedGalleryZip } from '@/server/modules/galleries/downloads';
import { reopenFailedReportRequest } from '@/server/modules/reports/records';
import {
  parseFailedJobRef,
  retryQueuedMessage,
  retryReportResolvedMessage,
  retryZipResolvedMessage,
  SYSTEM_HEALTH_TEXT,
} from '@/shared/rules/system-health';
import { cleanSingleLineText } from '@/shared/rules/text';

/**
 * "Tentar de novo" num job falhado (`RetryFailedJob` + `queue:retry` do Laravel; ARQUITETURA §29).
 *
 * - Autoriza com `create` em Setting, como o `retryFailedJob` do `AgencySettings` (owner e
 *   admin da agência; gestor, criador e usuário do cliente → 403).
 * - Limite de 30 por usuário em 10 min (`RATE_LIMITS.failedJobRetry`).
 * - Devolve o job à fila com o `retry('failed')` do BullMQ, que é atômico (o script tira o job
 *   da lista de falhados e só então o põe na espera): dois cliques, ou duas pessoas ao mesmo
 *   tempo, reenfileiram uma vez só — a segunda recebe a mensagem do Laravel ("Este job já saiu
 *   da lista de falhados…", 409), como quem clica num job que outra pessoa já reenfileirou.
 * - O job reenfileirado é o mesmo (mesmo id e payload): a idempotência de cada processador vale
 *   (publicação pelo estado e versão do post, PDF pelo pedido, e-mail pela marca de entregue).
 * - PDF mensal (`generate-monthly-report`): o pedido falho do job é reaberto antes, para o job
 *   gerar de verdade (e mandar o e-mail do dia 1); sem pedido a reabrir, a mensagem diz que ele
 *   só sai da lista. O .zip da galeria (`build-gallery-zip`) segue o mesmo caminho: o pedido
 *   `failed` volta a `pending` se a liberação ainda é a dele e não há outro .zip ativo.
 * - Nada de payload na resposta nem no log: só fila, id e nome do job.
 */

const retrySchema = z.object({
  ref: z
    .string({ error: SYSTEM_HEALTH_TEXT.retryInvalid })
    .min(3, SYSTEM_HEALTH_TEXT.retryInvalid)
    .max(220, SYSTEM_HEALTH_TEXT.retryInvalid),
});

export class FailedJobGoneError extends DomainError {
  constructor() {
    super(SYSTEM_HEALTH_TEXT.retryGone, { code: 'failed_job_gone', status: 409 });
  }
}

export interface RetryFailedJobResult {
  queue: QueueName;
  jobId: string;
  name: string;
  message: string;
  /** PDF mensal (ou .zip da galeria) cujo pedido já foi resolvido: o job só sai da lista. */
  reportResolved: boolean;
}

export async function retryFailedJob(
  ctx: RequestContext,
  input: unknown,
): Promise<RetryFailedJobResult> {
  const actor = requireContextUser(ctx);
  assertCan(ctx, settingPolicy, 'create');
  // A referência vem de um campo escondido, não de algo que a pessoa digitou: inválida é "job
  // não encontrado" (recarregar a página), não "revise os campos".
  const parsed = retrySchema.safeParse(input);
  const target = parsed.success ? parseFailedJobRef(parsed.data.ref, QUEUE_NAMES) : null;
  if (target === null) {
    throw new NotFoundError(SYSTEM_HEALTH_TEXT.retryInvalid);
  }
  const limit = await consumeRateLimit(RATE_LIMITS.failedJobRetry, `user:${actor.id}`);
  if (limit.limited) {
    throw new RateLimitedError(
      limit.retryAfterSeconds,
      SYSTEM_HEALTH_TEXT.retryRateLimited(
        describeWait(Math.max(1, Math.ceil(limit.retryAfterSeconds))),
      ),
    );
  }
  const queueName = target.queue as QueueName;
  const queue = getQueue(queueName);
  const deadline = Date.now() + REDIS_COMMAND_TIMEOUT_MS * 2;
  let name: string;
  let reportResolved = false;
  try {
    await whenRedisReady(getRedis(), REDIS_COMMAND_TIMEOUT_MS);
    const job = await withTimeout(queue.getJob(target.jobId), Math.max(1, deadline - Date.now()));
    if (job === undefined || !(await withTimeout(job.isFailed(), REDIS_COMMAND_TIMEOUT_MS))) {
      throw new FailedJobGoneError();
    }
    name = cleanSingleLineText(job.name).slice(0, 120) || 'job';
    if (job.name === JobName.GenerateMonthlyReport) {
      // O PDF falho já marcou o pedido como falho: reabre antes de reenfileirar, senão o job
      // reenfileirado termina em "pedido já resolvido" sem gerar (só ids no payload).
      const data = parseJobPayload(JobName.GenerateMonthlyReport, job.data);
      if (data.requestId !== null) {
        reportResolved =
          (await reopenFailedReportRequest(data.requestId, new Date())) === 'resolved';
      }
    }
    if (job.name === JobName.BuildGalleryZip) {
      // O .zip falho já marcou o pedido como `failed`: reabre (`pending`) antes de reenfileirar;
      // liberação nova ou outro .zip ativo → o job só sai da lista (mesma mensagem do PDF).
      const data = parseJobPayload(JobName.BuildGalleryZip, job.data);
      reportResolved = (await reopenFailedGalleryZip(data.downloadId, new Date())) === 'resolved';
    }
    if (job.name === JobName.RenderCommercialPdf) {
      // PDF do comercial (ESPEC-FASES-2-4, A.7; passo C5): o PDF falho volta a `pending` antes de
      // reenfileirar; já pronto (outro job gerou) ou linha apagada → o job só sai da lista.
      const data = parseJobPayload(JobName.RenderCommercialPdf, job.data);
      reportResolved = (await reopenFailedCommercialPdf(data)) === 'resolved';
    }
    await withTimeout(job.retry('failed'), Math.max(1, deadline - Date.now()));
  } catch (error) {
    if (error instanceof FailedJobGoneError || error instanceof ServiceUnavailableError) {
      throw error;
    }
    // O script do BullMQ recusa: o job não está mais na lista de falhados (outra pessoa o
    // reenfileirou), sumiu ou está travado por um worker.
    const code = (error as { code?: unknown } | null)?.code;
    if (code === -1 || code === -2 || code === -3) {
      throw new FailedJobGoneError();
    }
    logger.error({ err: error, queue: queueName }, 'Tentar de novo: o job não voltou à fila');
    throw new ServiceUnavailableError(undefined, { cause: error });
  }
  logger.info(
    { queue: queueName, jobId: target.jobId, job: name, user_id: actor.id },
    'Job falhado devolvido à fila',
  );
  return {
    queue: queueName,
    jobId: target.jobId,
    name,
    reportResolved,
    message: !reportResolved
      ? retryQueuedMessage(name, queueName, target.jobId)
      : name === JobName.BuildGalleryZip
        ? retryZipResolvedMessage(name, queueName, target.jobId)
        : retryReportResolvedMessage(name, queueName, target.jobId),
  };
}
