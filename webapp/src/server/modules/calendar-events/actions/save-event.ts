import 'server-only';
import { eq } from 'drizzle-orm';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { calendarEventPolicy, clientPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type Transaction, withTransaction } from '@/server/db/client';
import { calendarEvents } from '@/server/db/schema';
import { NotFoundError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { displayTimezone, findClientForForm } from '@/server/modules/clients/queries';
import { dayKeyIn } from '@/shared/rules/calendar';
import { EVENT_MESSAGES, eventTimes } from '@/shared/rules/calendar-events';
import {
  type CalendarEventFormData,
  calendarEventFormSchema,
} from '@/shared/schemas/calendar-events';
import { type CalendarEventRow, findCalendarEventByUlid } from '../records';

/**
 * Eventos do calendário (tela do webapp; no Laravel havia só a tabela, o
 * model, o enum e a policy, e nenhuma tela os lia ou gravava, POSTS-118 a
 * POSTS-121). Ver é `posts.view`; criar, editar e excluir, `calendar.manage`
 * no cliente (CalendarEventPolicy, POSTS-157: owner, admin e gestor). Não são
 * auditados, como no Laravel.
 */

export interface SavedEvent {
  event: CalendarEventRow;
  clientUlid: string;
  /** Dia do evento no fuso do cliente (`AAAA-MM-DD`): o calendário abre nele. */
  dayKey: string;
}

function times(data: CalendarEventFormData, timeZone: string) {
  const result = eventTimes(
    { date: data.date, startTime: data.startTime, endTime: data.endTime },
    timeZone,
  );
  if (!result.ok) {
    throw ValidationError.field(result.field, result.message);
  }
  return { startsAt: result.startsAt, endsAt: result.endsAt, allDay: result.allDay };
}

/**
 * "Criar evento": CalendarEventPolicy `create` + `calendar.manage` no cliente
 * (cliente alheio → 403; malformado, inexistente ou arquivado → erro no
 * campo). Dia e horas no fuso do cliente, gravados em UTC; sem hora = o dia
 * inteiro. `created_by` = quem criou.
 */
export async function createCalendarEvent(
  ctx: RequestContext,
  input: unknown,
): Promise<SavedEvent> {
  assertCan(ctx, calendarEventPolicy, 'create');
  const actor = requireContextUser(ctx);
  const data = parseInput(calendarEventFormSchema, input);
  return withTransaction(async (tx) => {
    if (data.clientUlid === null) {
      throw ValidationError.field('clientUlid', EVENT_MESSAGES.client);
    }
    const client = await findClientForForm(
      data.clientUlid,
      'clientUlid',
      EVENT_MESSAGES.client,
      tx,
    );
    assertCan(ctx, clientPolicy, 'view', client);
    assertCan(ctx, calendarEventPolicy, 'update', { clientId: client.id });
    const timeZone = displayTimezone(client.timezone);
    const [event] = await tx
      .insert(calendarEvents)
      .values({
        clientId: client.id,
        title: data.title,
        type: data.type,
        ...times(data, timeZone),
        location: data.location,
        description: data.description,
        createdBy: actor.id,
      })
      .returning();
    if (event === undefined) {
      throw new Error('Não foi possível gravar o evento.');
    }
    return { event, clientUlid: client.ulid, dayKey: dayKeyIn(event.startsAt, timeZone) };
  });
}

async function lockedEvent(
  tx: Transaction,
  ctx: RequestContext,
  ulid: string,
  action: 'update' | 'delete',
) {
  const { event, client } = await findCalendarEventByUlid(ulid, tx, { forUpdate: true });
  assertCan(ctx, calendarEventPolicy, action, event);
  if (client === null) {
    throw new NotFoundError(EVENT_MESSAGES.clientArchived);
  }
  return { event, client };
}

/**
 * Editar: evento por ULID sem escopo, travado; `update` na policy (alheio ou
 * papel sem `calendar.manage` → 403); excluído ou de cliente arquivado →
 * 404. O cliente não muda.
 */
export async function updateCalendarEvent(
  ctx: RequestContext,
  eventUlid: string,
  input: unknown,
): Promise<SavedEvent> {
  return withTransaction(async (tx) => {
    const { event: before, client } = await lockedEvent(tx, ctx, eventUlid, 'update');
    const data = parseInput(calendarEventFormSchema, input);
    const timeZone = displayTimezone(client.timezone);
    const [event] = await tx
      .update(calendarEvents)
      .set({
        title: data.title,
        type: data.type,
        ...times(data, timeZone),
        location: data.location,
        description: data.description,
      })
      .where(eq(calendarEvents.id, before.id))
      .returning();
    if (event === undefined) {
      throw new Error('Evento sumiu durante a gravação.');
    }
    return { event, clientUlid: client.ulid, dayKey: dayKeyIn(event.startsAt, timeZone) };
  });
}

/** Excluir (soft delete, como o model do Laravel): `delete` na policy. */
export async function deleteCalendarEvent(
  ctx: RequestContext,
  eventUlid: string,
  now: Date = new Date(),
): Promise<SavedEvent> {
  return withTransaction(async (tx) => {
    const { event: before, client } = await lockedEvent(tx, ctx, eventUlid, 'delete');
    const [event] = await tx
      .update(calendarEvents)
      .set({ deletedAt: now })
      .where(eq(calendarEvents.id, before.id))
      .returning();
    if (event === undefined) {
      throw new Error('Evento sumiu durante a exclusão.');
    }
    return {
      event,
      clientUlid: client.ulid,
      dayKey: dayKeyIn(event.startsAt, displayTimezone(client.timezone)),
    };
  });
}
