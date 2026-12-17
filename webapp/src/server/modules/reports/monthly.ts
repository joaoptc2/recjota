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
 * O envio do dia 1 terminou com clientes de fora (a transação deles falhou ou o job deles não
 * entrou na fila): o job `send-monthly-reports` fica falho, com a contagem, e entra no alerta de
 * jobs falhados; os clientes de fora estão no log do job (`client_id`, `mes`). Rodar de novo
 * completa o que faltou (os já enfileirados e os já enviados não se repetem).
 */
export class MonthlyDispatchError extends Error {
  constructor(
    readonly failed: number,
    readonly queued: number,
    label: string,
  ) {
    super(
      `Relatório mensal: ${failed} cliente(s) ficaram de fora do envio de ${label} (${queued} enfileirado(s)); confira o log do job (client_id e mes) e rode o envio de novo.`,
    );
    this.name = 'MonthlyDispatchError';
  }
}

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
 * Cliente cuja transação falha, ou cujo job não entra na fila, fica de fora com uma linha no log
 * e os demais seguem; no fim, `MonthlyDispatchError` com a contagem (o job fica falho e o
 * batimento avisa; ARQUITETURA §29).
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
  let failed = 0;
  for (const client of eligible) {
    const outbox = new MailOutbox();
    let outcome: 'already_sent' | 'queued' | 'gone';
    try {
      outcome = await withTransaction(async (tx) => {
        await lockReportMonth(tx, client.id, month);
        // O cliente ainda existe (e não foi arquivado) desde a lista do começo do laço? A trava
        // `FOR KEY SHARE` faz a exclusão definitiva (LGPD, `FOR UPDATE`) esperar este pedido —
        // que ela leva em cascata — ou, se ela já terminou, o cliente sumido é só pulado: nada
        // a enviar, sem contar como falha (o job do dia 1 não fica falho por isso).
        const [alive] = await tx
          .select({ id: clients.id })
          .from(clients)
          .where(
            and(
              tenantScope(systemContext(), clients.id),
              eq(clients.id, client.id),
              isNull(clients.deletedAt),
            ),
          )
          .for('key share')
          .limit(1);
        if (alive === undefined) {
          return 'gone' as const;
        }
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
    } catch (error) {
      // Um cliente que falha (erro de banco, Redis) não deixa os seguintes sem relatório (o
      // cliente apagado de vez ou arquivado no meio do laço não chega aqui: é pulado acima): registra quem ficou de fora e segue; no fim o job falha
      // com a contagem, para o alerta de jobs falhados (o erro passa pela limpeza do logger).
      failed += 1;
      options.logger.error(
        { err: error, client_id: client.id, mes: month },
        'Relatório mensal: cliente ficou de fora do envio',
      );
      continue;
    }
    if (outcome === 'already_sent') {
      skipped += 1;
      lines.push(`${client.name}: relatório de ${label} já enviado.`);
      continue;
    }
    if (outcome === 'gone') {
      skipped += 1;
      // Sem o nome: o cliente pode ter sido excluído de vez (LGPD), e esta linha vai para o log e
      // para o resultado do job (revisão E6, rodada 1, LGPD-ROTINA-EM-VOO).
      lines.push(
        `Cliente de id ${client.id}: excluído ou arquivado durante o envio; nada a enviar.`,
      );
      continue;
    }
    const flushed = await outbox.flush();
    if ((flushed.jobs?.queued ?? 0) === 0) {
      // O pedido ficou gravado, mas o job não entrou na fila (Redis fora ou lento no meio do
      // laço). Conta como de fora: o job do dia 1 termina falho, entra no alerta de jobs
      // falhados e o "Tentar de novo" (ou a CLI) roda o envio de novo — o pedido pendente é
      // reaproveitado com o mesmo id de job, sem duplicar. Sem isso o agendador mensal só
      // voltaria no mês seguinte e o cliente ficaria sem o relatório em silêncio.
      failed += 1;
      options.logger.error(
        { client_id: client.id, mes: month },
        'Relatório mensal: job não enfileirado (o pedido fica pendente; o envio termina falho para rodar de novo)',
      );
      continue;
    }
    queued += 1;
    lines.push(`${client.name}: relatório de ${label} enfileirado${send ? ' com envio' : ''}.`);
  }
  const summary = `${queued} relatório(s) enfileirado(s) para ${label}.`;
  options.logger.info({ linhas: lines, mes: month, ja_enviados: skipped, falhos: failed }, summary);
  if (failed > 0) {
    throw new MonthlyDispatchError(failed, queued, label);
  }
  return { queued, skipped, lines, summary };
}
