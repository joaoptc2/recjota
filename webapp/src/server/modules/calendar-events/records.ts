import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import { calendarEvents, clients } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { EVENT_MESSAGES } from '@/shared/rules/calendar-events';

export type CalendarEventRow = typeof calendarEvents.$inferSelect;
type ClientRow = typeof clients.$inferSelect;

/**
 * Evento por ULID com o cliente, **sem** escopo de tenant (quem chama
 * autoriza pela policy: 403 para evento de cliente alheio) e sem os
 * excluídos: ULID malformado, inexistente ou excluído → 404. `client` é nulo
 * quando o cliente foi arquivado (quem chama responde 404).
 */
export async function findCalendarEventByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
  options: { forUpdate?: boolean } = {},
): Promise<{ event: CalendarEventRow; client: ClientRow | null }> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(EVENT_MESSAGES.eventNotFound);
  }
  const query = db
    .select({ event: calendarEvents, client: clients })
    .from(calendarEvents)
    .leftJoin(clients, and(eq(clients.id, calendarEvents.clientId), isNull(clients.deletedAt)))
    .where(and(eq(calendarEvents.ulid, ulid), isNull(calendarEvents.deletedAt)))
    .limit(1);
  const [row] = options.forUpdate ? await query.for('update', { of: calendarEvents }) : await query;
  if (row === undefined) {
    throw new NotFoundError(EVENT_MESSAGES.eventNotFound);
  }
  return row;
}
