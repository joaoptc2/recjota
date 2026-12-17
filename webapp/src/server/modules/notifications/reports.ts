import 'server-only';
import { eq } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { clients, NotificationType, reports } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { NotFoundError } from '@/server/lib/errors';
import { createLogger, type Logger } from '@/server/lib/logger';
import { slugify } from '@/server/modules/media/rules';
import { PORTAL_ROUTES } from '@/shared/approval-queue-view';
import { UserType } from '@/shared/enums';
import type { MailOutbox } from './outbox';
import { reportRecipients } from './recipients';
import { insertNotification } from './records';

/**
 * "Relatório de {Mês/AAAA} — {cliente}" (`MonthlyReportReady`, APROVACAO-177
 * a APROVACAO-179), pronto para o job do relatório mensal da Fase D chamar
 * depois de gerar o PDF: aprovadores do portal e gestores da agência
 * vinculados ao cliente, cada um com o seu caminho (portal ou painel), o PDF
 * anexado se ainda existir na entrega. Sem destinatário, registra "Relatório
 * mensal sem destinatário" (com `client_id` e `mes`, como o Laravel; no
 * logger de quem chamou, se vier) e não avisa ninguém — quem chamou não marca
 * `sent_at` (devolve 0). A Fase D marca `reports.sent_at` quando devolver mais
 * que zero, como o Laravel.
 */

const log = createLogger({ component: 'notifications' });

const MONTHS = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
] as const;

/** "Setembro/2026" a partir de `period_start` (`AAAA-MM-DD`), como o `Report::periodLabel`. */
export function reportPeriodLabel(periodStart: string): string {
  const [year, month] = periodStart.split('-');
  return `${MONTHS[Number(month) - 1] ?? month}/${year}`;
}

/**
 * `relatorio-AAAA-MM-{cliente}.pdf` (`Report::filename`, com o `Str::slug`).
 * Divergência (METRICAS-170): nome que vira slug vazio (só símbolos) fica
 * "cliente", como o cliente ausente — no Laravel saía "relatorio-AAAA-MM-.pdf".
 */
export function reportFilename(periodStart: string, clientName: string | null): string {
  return `relatorio-${periodStart.slice(0, 7)}-${slugify(clientName ?? 'cliente') || 'cliente'}.pdf`;
}

export async function notifyMonthlyReportReady(
  db: DbOrTx,
  outbox: MailOutbox,
  input: { reportId: number; logger?: Logger },
): Promise<number> {
  const [report] = await db
    .select({
      id: reports.id,
      ulid: reports.ulid,
      clientId: reports.clientId,
      periodStart: reports.periodStart,
      path: reports.path,
      clientName: clients.name,
      clientUlid: clients.ulid,
    })
    .from(reports)
    .innerJoin(clients, eq(clients.id, reports.clientId))
    .where(eq(reports.id, input.reportId))
    .limit(1);
  if (report === undefined) {
    throw new NotFoundError(`Relatório ${input.reportId} não encontrado para o aviso.`);
  }
  const recipients = await reportRecipients(db, report.clientId);
  if (recipients.length === 0) {
    (input.logger ?? log).warn(
      { client_id: report.clientId, mes: report.periodStart.slice(0, 7) },
      'Relatório mensal sem destinatário',
    );
    return 0;
  }
  const periodLabel = reportPeriodLabel(report.periodStart);
  const appUrl = getEnv().APP_URL;
  for (const person of recipients) {
    await insertNotification(db, NotificationType.MonthlyReportReady, person.id, {
      tipo: 'relatorio_mensal',
      report_ulid: report.ulid,
      cliente: report.clientName,
      client_ulid: report.clientUlid,
      periodo: periodLabel,
    });
    outbox.add(
      'monthly-report-ready',
      person.email,
      {
        periodLabel,
        clientName: report.clientName,
        reportsUrl:
          person.type === UserType.Client
            ? `${appUrl}${PORTAL_ROUTES.reports}`
            : `${appUrl}/painel/relatorios?cliente=${encodeURIComponent(report.clientUlid)}`,
        attachment: {
          storagePath: report.path,
          filename: reportFilename(report.periodStart, report.clientName),
        },
      },
      { clientUlid: report.clientUlid },
    );
  }
  return recipients.length;
}
