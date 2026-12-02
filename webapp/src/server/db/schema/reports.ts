import { bigint, date, index, pgTable, text } from 'drizzle-orm/pg-core';
import { bigintRef, primaryId, timestamps, timestamptz, ulidColumn } from './_helpers';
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
