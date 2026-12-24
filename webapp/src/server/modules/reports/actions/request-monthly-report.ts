import 'server-only';
import { consumeRateLimit, RATE_LIMITS } from '@/server/auth/rate-limit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { clientPolicy, reportPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { DomainError, describeWait, RateLimitedError, ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { displayTimezone, findClientByUlid } from '@/server/modules/clients/queries';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import type { ReportListView } from '@/shared/report-view';
import { isFutureReportMonth, REPORT_MESSAGES, reportMonthLabel } from '@/shared/rules/reports';
import { generateReportSchema } from '@/shared/schemas/reports';
import { listClientReports } from '../queries';
import {
  lockReportMonth,
  markRequestFailed,
  openReportRequest,
  queueReportJob,
  REPORT_JOB_PRIORITY,
} from '../records';

export interface RequestMonthlyReportResult {
  status: 'queued' | 'already_pending';
  message: string;
  list: ReportListView;
}

/**
 * "Gerar PDF" sob demanda (METRICAS-072, METRICAS-106; ARQUITETURA §28): valida o mês (formato,
 * faixa e não futuro no calendário do cliente, METRICAS-077/189/298), autoriza (`view` no cliente
 * e `create` em Report), aplica o limite por usuário e, numa transação travada por cliente e mês,
 * grava o pedido pendente; o job `generate-monthly-report` entra na fila **depois do commit**,
 * pelo outbox, com quem pediu (METRICAS-056). Pedido do mesmo mês com um em andamento não
 * duplica (devolve que já está sendo gerado); pendente velho demais é dado como interrompido e
 * outro começa. Sem envio por e-mail (`send: false`, como no Laravel). Se a fila não aceitar o
 * job, o pedido é marcado como falho na hora e a tela diz para tentar de novo.
 */
export async function requestMonthlyReport(
  ctx: RequestContext,
  input: unknown,
  deps: { now?: Date } = {},
): Promise<RequestMonthlyReportResult> {
  const actor = requireContextUser(ctx);
  const data = parseInput(generateReportSchema, input);
  const client = await findClientByUlid(data.clientUlid);
  assertCan(ctx, clientPolicy, 'view', client);
  assertCan(ctx, reportPolicy, 'create');
  const now = deps.now ?? new Date();
  const timeZone = displayTimezone(client.timezone);
  if (isFutureReportMonth(data.month, now, timeZone)) {
    throw ValidationError.field('month', REPORT_MESSAGES.futureMonth);
  }
  const limit = await consumeRateLimit(RATE_LIMITS.reportGenerate, `user:${actor.id}`);
  if (limit.limited) {
    throw new RateLimitedError(
      limit.retryAfterSeconds,
      REPORT_MESSAGES.rateLimited(describeWait(Math.max(1, Math.ceil(limit.retryAfterSeconds)))),
    );
  }

  const label = reportMonthLabel(data.month);
  const outbox = new MailOutbox();
  const opened = await withTransaction(async (tx) => {
    await lockReportMonth(tx, client.id, data.month);
    const result = await openReportRequest(tx, {
      clientId: client.id,
      month: data.month,
      requestedBy: actor.id,
      send: false,
      now,
    });
    if (result.created) {
      queueReportJob(outbox, result.request, REPORT_JOB_PRIORITY.onDemand);
    }
    return result;
  });
  if (opened.created) {
    const flushed = await outbox.flush();
    if ((flushed.jobs?.queued ?? 0) === 0) {
      await withTransaction((tx) =>
        markRequestFailed(tx, opened.request.id, REPORT_MESSAGES.generateFailed, new Date()),
      );
      logger.error(
        { client_id: client.id, mes: data.month },
        'Relatório mensal: o pedido não entrou na fila; marcado como falho',
      );
      throw new DomainError(REPORT_MESSAGES.generateFailed, {
        code: 'report_queue_unavailable',
        status: 503,
      });
    }
  }
  return {
    status: opened.created ? 'queued' : 'already_pending',
    message: opened.created ? REPORT_MESSAGES.queued(label) : REPORT_MESSAGES.alreadyPending(label),
    list: await listClientReports(ctx, client, { includeRequests: true, now }),
  };
}
