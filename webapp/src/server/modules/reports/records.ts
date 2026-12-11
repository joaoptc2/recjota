import 'server-only';
import { and, asc, eq, sql } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, withTransaction } from '@/server/db/client';
import { ReportRequestStatus, reportRequests, reports } from '@/server/db/schema';
import { type EnqueueOptions, JobName, jobIdFor } from '@/server/jobs/queues';
import type { MailOutbox } from '@/server/modules/notifications/outbox';
import { isStaleReportRequest, REPORT_MESSAGES, reportPeriodOf } from '@/shared/rules/reports';

/**
 * Pedidos de geração do PDF (`report_requests`) e o relatório de um mês (`reports`), as peças
 * que o "Gerar PDF", o envio do dia 1 e o job do worker compartilham (ARQUITETURA §28).
 */

export type ReportRequestRow = typeof reportRequests.$inferSelect;
export type ReportRow = typeof reports.$inferSelect;

/**
 * Trava da transação por cliente e mês: o pedido, a troca do arquivo e o envio do mesmo mês
 * nunca correm juntos (METRICAS-280).
 */
export async function lockReportMonth(tx: DbOrTx, clientId: number, month: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`report:${clientId}:${month}`}, 0))`,
  );
}

/** O relatório do cliente no mês (o mais antigo, se a importação trouxer dois, METRICAS-280). */
export async function findMonthReport(
  tx: DbOrTx,
  clientId: number,
  month: string,
  options: { forUpdate?: boolean } = {},
): Promise<ReportRow | null> {
  const query = tx
    .select()
    .from(reports)
    .where(
      and(
        tenantScope(systemContext(), reports.clientId),
        eq(reports.clientId, clientId),
        eq(reports.periodStart, reportPeriodOf(month).periodStart),
      ),
    )
    .orderBy(asc(reports.id))
    .limit(1);
  const [row] = options.forUpdate ? await query.for('update') : await query;
  return row ?? null;
}

/** Marca o pedido como falho com a mensagem acionável (só se ainda estiver pendente). */
export async function markRequestFailed(
  tx: DbOrTx,
  requestId: number,
  message: string,
  now: Date,
): Promise<boolean> {
  const rows = await tx
    .update(reportRequests)
    .set({
      status: ReportRequestStatus.Failed,
      errorMessage: message,
      finishedAt: now,
      updatedAt: now,
    })
    .where(
      and(eq(reportRequests.id, requestId), eq(reportRequests.status, ReportRequestStatus.Pending)),
    )
    .returning({ id: reportRequests.id });
  return rows.length > 0;
}

export interface OpenedRequest {
  request: ReportRequestRow;
  /** `true`: o pedido é novo (enfileire o job); `false`: já havia um pendente em andamento. */
  created: boolean;
}

/**
 * Abre o pedido do mês (chame com `lockReportMonth` na mesma transação). Já havendo um pendente:
 * em andamento, devolve ele (um pedido repetido não duplica; com `send`, ele passa a enviar — o
 * job lê o `send` do banco na gravação, então vale mesmo com o PDF já sendo impresso); velho
 * demais (`isStaleReportRequest`: a fila parou ou o worker morreu no meio), marca como falho
 * ("interrompida") e abre outro, **herdando o envio** do velho (o e-mail do dia 1 não se perde
 * quando o "Gerar PDF" encontra o pedido do dia 1 parado). As falhas antigas do mesmo mês saem: a
 * lista mostra a última.
 */
export async function openReportRequest(
  tx: DbOrTx,
  input: {
    clientId: number;
    month: string;
    requestedBy: number | null;
    send: boolean;
    now: Date;
  },
): Promise<OpenedRequest> {
  const { periodStart } = reportPeriodOf(input.month);
  const [pending] = await tx
    .select()
    .from(reportRequests)
    .where(
      and(
        eq(reportRequests.clientId, input.clientId),
        eq(reportRequests.periodStart, periodStart),
        eq(reportRequests.status, ReportRequestStatus.Pending),
      ),
    )
    .for('update')
    .limit(1);
  if (pending !== undefined && !isStaleReportRequest(pending, input.now)) {
    if (input.send && !pending.send) {
      const [upgraded] = await tx
        .update(reportRequests)
        .set({ send: true, updatedAt: input.now })
        .where(eq(reportRequests.id, pending.id))
        .returning();
      return { request: upgraded ?? pending, created: false };
    }
    return { request: pending, created: false };
  }
  if (pending !== undefined) {
    await markRequestFailed(tx, pending.id, REPORT_MESSAGES.interrupted, input.now);
  }
  await tx
    .delete(reportRequests)
    .where(
      and(
        eq(reportRequests.clientId, input.clientId),
        eq(reportRequests.periodStart, periodStart),
        eq(reportRequests.status, ReportRequestStatus.Failed),
        ...(pending === undefined ? [] : [sql`${reportRequests.id} <> ${pending.id}`]),
      ),
    );
  const [created] = await tx
    .insert(reportRequests)
    .values({
      clientId: input.clientId,
      periodStart,
      requestedBy: input.requestedBy,
      // O pedido velho do envio do dia 1 não perde o e-mail: o novo herda o envio.
      send: input.send || (pending?.send ?? false),
      status: ReportRequestStatus.Pending,
      createdAt: input.now,
      updatedAt: input.now,
    })
    .returning();
  if (created === undefined) {
    throw new Error('O pedido do relatório não foi gravado.');
  }
  return { request: created, created: true };
}

/** Prioridade na fila `reports`: o "Gerar PDF" de quem espera na tela passa à frente do dia 1. */
export const REPORT_JOB_PRIORITY = Object.freeze({ onDemand: 1, monthly: 10 });

/** Enfileira, pelo outbox (depois do commit), o job que atende o pedido. */
export function queueReportJob(
  outbox: MailOutbox,
  request: ReportRequestRow,
  priority: number,
): void {
  const options: EnqueueOptions = {
    jobId: jobIdFor(JobName.GenerateMonthlyReport, request.id),
    priority,
  };
  outbox.job(
    JobName.GenerateMonthlyReport,
    {
      clientId: request.clientId,
      month: request.periodStart.slice(0, 7),
      send: request.send,
      requestId: request.id,
      generatedBy: request.requestedBy,
    },
    options,
  );
}

/**
 * "Tentar de novo" de Configurações num job `generate-monthly-report` falho (ARQUITETURA §29): o
 * job marca o pedido como falho antes de lançar, e o job só assume pedido pendente — reenfileirar
 * sem mais nada terminaria em "pedido já resolvido", sem gerar. Reabre o pedido do job (pendente
 * de novo, com o mesmo envio, contando o prazo de "interrompido" a partir de agora), na trava do
 * mês: o job reenfileirado gera e, se era o do dia 1, manda o e-mail.
 *
 * `resolved` quando não há o que reabrir: o pedido sumiu (outro "Gerar PDF" já o trocou, a
 * retenção apagou a falha antiga ou o cliente saiu) ou já há outro pendente no mês. O job ainda
 * volta à fila e só sai da lista (termina como "pedido já resolvido").
 */
export async function reopenFailedReportRequest(
  requestId: number,
  now: Date,
): Promise<'reopened' | 'resolved'> {
  return withTransaction(async (tx) => {
    const [found] = await tx
      .select({ clientId: reportRequests.clientId, periodStart: reportRequests.periodStart })
      .from(reportRequests)
      .where(eq(reportRequests.id, requestId))
      .limit(1);
    if (found === undefined) {
      return 'resolved' as const;
    }
    await lockReportMonth(tx, found.clientId, found.periodStart.slice(0, 7));
    const [request] = await tx
      .select()
      .from(reportRequests)
      .where(eq(reportRequests.id, requestId))
      .for('update')
      .limit(1);
    if (request === undefined) {
      return 'resolved' as const;
    }
    if (request.status === ReportRequestStatus.Pending) {
      return 'reopened' as const;
    }
    const [otherPending] = await tx
      .select({ id: reportRequests.id })
      .from(reportRequests)
      .where(
        and(
          eq(reportRequests.clientId, request.clientId),
          eq(reportRequests.periodStart, request.periodStart),
          eq(reportRequests.status, ReportRequestStatus.Pending),
        ),
      )
      .limit(1);
    if (request.status !== ReportRequestStatus.Failed || otherPending !== undefined) {
      return 'resolved' as const;
    }
    await tx
      .update(reportRequests)
      .set({
        status: ReportRequestStatus.Pending,
        errorMessage: null,
        startedAt: null,
        finishedAt: null,
        createdAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(reportRequests.id, request.id),
          eq(reportRequests.status, ReportRequestStatus.Failed),
        ),
      );
    return 'reopened' as const;
  });
}
