import { index, pgTable, text } from 'drizzle-orm/pg-core';
import { bigintRef, primaryId, softDeletes, timestamps, timestamptz, ulidColumn } from './_helpers';
import { clients } from './clients';
import { users } from './users';

/** Fonte: ../database/migrations/2026_09_14_190100_create_campaigns_table.php. */
export const campaigns = pgTable(
  'campaigns',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    objective: text('objective'),
    startsAt: timestamptz('starts_at'),
    endsAt: timestamptz('ends_at'),
    color: text('color').notNull().default('#6366F1'),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDeletes(),
  },
  (t) => [
    index('campaigns_client_id_starts_at_index').on(t.clientId, t.startsAt),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('campaigns_created_by_index').on(t.createdBy),
  ],
);
