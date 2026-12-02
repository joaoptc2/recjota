import { index, jsonb, pgTable, text } from 'drizzle-orm/pg-core';
import { BriefStatus } from '../../../shared/enums/brief-status';
import {
  bigintRef,
  enumCheck,
  primaryId,
  softDeletes,
  timestamps,
  timestamptz,
  ulidColumn,
} from './_helpers';
import { clients } from './clients';
import { users } from './users';

/** Fonte: 2026_09_14_190700_create_operations_tables.php (briefs). */
export const briefs = pgTable(
  'briefs',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    body: text('body'),
    status: text('status', { enum: BriefStatus.values }).notNull().default(BriefStatus.Draft),
    submittedBy: bigintRef('submitted_by').references(() => users.id, { onDelete: 'set null' }),
    submittedAt: timestamptz('submitted_at'),
    attachments: jsonb('attachments').$type<unknown[]>(),
    ...timestamps(),
    ...softDeletes(),
  },
  (t) => [
    index('briefs_status_index').on(t.status),
    index('briefs_client_id_status_index').on(t.clientId, t.status),
    enumCheck('briefs', t.status, BriefStatus.values),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('briefs_submitted_by_index').on(t.submittedBy),
  ],
);
