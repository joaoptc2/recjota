import { boolean, index, jsonb, pgTable, text } from 'drizzle-orm/pg-core';
import { CalendarEventType } from '../../../shared/enums/calendar-event-type';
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

/** Fonte: 2026_09_14_190700_create_operations_tables.php (calendar_events). */
export const calendarEvents = pgTable(
  'calendar_events',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    type: text('type', { enum: CalendarEventType.values })
      .notNull()
      .default(CalendarEventType.Custom),
    startsAt: timestamptz('starts_at').notNull(),
    endsAt: timestamptz('ends_at'),
    allDay: boolean('all_day').notNull().default(false),
    attendees: jsonb('attendees').$type<unknown[]>(),
    location: text('location'),
    externalCalendarId: text('external_calendar_id'),
    description: text('description'),
    isSuggestion: boolean('is_suggestion').notNull().default(false),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDeletes(),
  },
  (t) => [
    index('calendar_events_client_id_starts_at_index').on(t.clientId, t.startsAt),
    enumCheck('calendar_events', t.type, CalendarEventType.values),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('calendar_events_created_by_index').on(t.createdBy),
  ],
);
