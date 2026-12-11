import { sql } from 'drizzle-orm';
import { bigint, boolean, date, index, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { bigintRef, enumCheck, primaryId, timestamps, timestamptz, ulidColumn } from './_helpers';
import { clients } from './clients';
import { users } from './users';

/**
 * Relatório mensal em PDF. O arquivo fica em STORAGE_PATH e só sai pelo
 * route handler de download (policy). Fonte: 2026_09_22_110000_create_reports_table.php.
 */
export const reports = pgTable(
  'reports',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    periodStart: date('period_start', { mode: 'string' }).notNull(),
    periodEnd: date('period_end', { mode: 'string' }).notNull(),
    path: text('path').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    generatedBy: bigintRef('generated_by').references(() => users.id, { onDelete: 'set null' }),
    generatedAt: timestamptz('generated_at').notNull(),
    sentAt: timestamptz('sent_at'),
    ...timestamps(),
  },
  (t) => [
    index('reports_client_id_period_start_index').on(t.clientId, t.periodStart),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('reports_generated_by_index').on(t.generatedBy),
  ],
);

/** Situação de um pedido de geração de PDF (só no webapp). */
export const ReportRequestStatus = Object.freeze({
  Pending: 'pending',
  Failed: 'failed',
  values: ['pending', 'failed'] as const,
});
export type ReportRequestStatus = (typeof ReportRequestStatus.values)[number];

/**
 * Pedido de geração do PDF de um mês (tabela nova do webapp; ARQUITETURA §28). No Laravel o PDF
 * saía na própria requisição e não havia estado intermediário; aqui ele é renderizado pelo
 * Chromium no worker, e o pedido guarda o "Gerando…" e a falha com a mensagem acionável. O
 * relatório pronto continua em `reports` (as colunas do Laravel): no sucesso o pedido some. Um
 * pendente por cliente e mês (índice único parcial): dois "Gerar PDF" ao mesmo tempo, ou o botão
 * junto com o envio do dia 1, não geram dois (METRICAS-280).
 */
export const reportRequests = pgTable(
  'report_requests',
  {
    id: primaryId(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    periodStart: date('period_start', { mode: 'string' }).notNull(),
    /** Quem pediu (vai para `reports.generated_by`); nulo no envio do dia 1. */
    requestedBy: bigintRef('requested_by').references(() => users.id, { onDelete: 'set null' }),
    /** Enviar por e-mail ao terminar (o envio do dia 1). */
    send: boolean('send').notNull().default(false),
    status: text('status', { enum: ReportRequestStatus.values })
      .notNull()
      .default(ReportRequestStatus.Pending),
    /** Mensagem acionável da falha (nunca técnica nem com segredo). */
    errorMessage: text('error_message'),
    startedAt: timestamptz('started_at'),
    finishedAt: timestamptz('finished_at'),
    ...timestamps(),
  },
  (t) => [
    index('report_requests_client_id_period_start_index').on(t.clientId, t.periodStart),
    uniqueIndex('report_requests_pending_client_period_unique')
      .on(t.clientId, t.periodStart)
      .where(sql`status = 'pending'`),
    enumCheck('report_requests', t.status, ReportRequestStatus.values),
    index('report_requests_requested_by_index').on(t.requestedBy),
  ],
);
