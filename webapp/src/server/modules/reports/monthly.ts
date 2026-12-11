import 'server-only';
import { and, asc, eq, exists, isNull } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, withTransaction } from '@/server/db/client';
import { clients, socialAccounts } from '@/server/db/schema';
import type { Logger } from '@/server/lib/logger';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { ClientStatus } from '@/shared/enums';
import { previousReportMonth } from '@/shared/rules/reports';
import {
  findMonthReport,
  lockReportMonth,
  openReportRequest,
  queueReportJob,
  REPORT_JOB_PRIORITY,
} from './records';

/**
 * Envio do dia 1 (`reports:monthly`, agendador `relatorios-mensais`, dia 1 às 09:00 UTC;
 * METRICAS-075, METRICAS-155, METRICAS-163, METRICAS-164, METRICAS-211; ARQUITETURA §28): para
 * cada cliente **ativo**, não arquivado e com ao menos uma conta social não desconectada (de
 * qualquer situação), em ordem de id, abre o pedido do mês anterior com envio e enfileira um job
 * por cliente (`generate-monthly-report`, fila `reports`). Idempotente: cliente cujo relatório do
 * mês já foi enviado (`sent_at`) fica de fora, e o pedido pendente do mês é reaproveitado (o do
 * "Gerar PDF" passa a enviar) — a reexecução não duplica relatório nem e-mail. As linhas do
 * comando do Laravel vão para o log e para o resultado do job (METRICAS-095). Idempotência é
 * divergência: no Laravel a reexecução mandava os e-mails de novo. `send: false` é o
 * `--sem-envio` do comando (para a CLI do D4): só gera, sem e-mail e sem pular o já enviado.
 */
export async function dispatchMonthlyReports(options: {
  now: Date;
  logger: Logger;
  month?: string;
  send?: boolean;
}): Promise<{ queued: number; skipped: number; lines: string[]; summary: string }> {
  const month = options.month ?? previousReportMonth(options.now);
  const send = options.send ?? true;
  const label = `${month.slice(5, 7)}/${month.slice(0, 4)}`;
  const eligible = await getDb()
    .select({ id: clients.id, name: clients.name })
    .from(clients)
    .where(
      and(
        tenantScope(systemContext(), clients.id),
        eq(clients.status, ClientStatus.Active),
        isNull(clients.deletedAt),
        exists(
          getDb()
            .select({ id: socialAccounts.id })
            .from(socialAccounts)
            .where(and(eq(socialAccounts.clientId, clients.id), isNull(socialAccounts.deletedAt))),
        ),
      ),
    )
    .orderBy(asc(clients.id));

  const lines: string[] = [];
  let queued = 0;
  let skipped = 0;
  for (const client of eligible) {
    const outbox = new MailOutbox();
    const outcome = await withTransaction(async (tx) => {
      await lockReportMonth(tx, client.id, month);
      if (send) {
        const existing = await findMonthReport(tx, client.id, month);
        if (existing?.sentAt != null) {
          return 'already_sent' as const;
        }
      }
      const opened = await openReportRequest(tx, {
        clientId: client.id,
        month,
        requestedBy: null,
        send,
        now: options.now,
      });
      // Reaproveitado ou novo, o job do pedido entra (mesmo id de job: não duplica na fila).
      queueReportJob(outbox, opened.request, REPORT_JOB_PRIORITY.monthly);
      return 'queued' as const;
    });
    if (outcome === 'already_sent') {
      skipped += 1;
      lines.push(`${client.name}: relatório de ${label} já enviado.`);
      continue;
    }
    const flushed = await outbox.flush();
    if ((flushed.jobs?.queued ?? 0) === 0) {
      options.logger.error(
        { client_id: client.id, mes: month },
        'Relatório mensal: job não enfileirado (o pedido fica pendente; uma nova execução tenta de novo)',
      );
      continue;
    }
    queued += 1;
    lines.push(`${client.name}: relatório de ${label} enfileirado${send ? ' com envio' : ''}.`);
  }
  const summary = `${queued} relatório(s) enfileirado(s) para ${label}.`;
  options.logger.info({ linhas: lines, mes: month, ja_enviados: skipped }, summary);
  return { queued, skipped, lines, summary };
}
