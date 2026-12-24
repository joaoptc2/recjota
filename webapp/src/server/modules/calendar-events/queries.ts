import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { calendarEventPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { NotFoundError } from '@/server/lib/errors';
import { memoizePerRequest, memoizePerRequestByQuery } from '@/server/lib/request-memo';
import {
  type ClientOption,
  displayTimezone,
  findClientByUlid,
  resolveClientSelection,
} from '@/server/modules/clients/queries';
import { calendarHref } from '@/shared/calendar-view';
import { CalendarEventType } from '@/shared/enums';
import { dayKey, parseDayKey, todayIn } from '@/shared/rules/calendar';
import {
  EVENT_MESSAGES,
  EVENT_TYPE_CLASSES,
  eventFormTimes,
  eventWhenLabel,
} from '@/shared/rules/calendar-events';
import { timezoneLabel } from '@/shared/rules/datetime';
import { findCalendarEventByUlid } from './records';

/**
 * Telas de evento do calendário (do webapp, POSTS-121): "Novo evento"
 * (`calendar.manage`) e a página do evento (`posts.view` no cliente para ver;
 * `calendar.manage` para editar e excluir).
 */

const first = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

export interface EventFormValues {
  title: string;
  type: CalendarEventType;
  date: string;
  startTime: string;
  endTime: string;
  location: string;
  description: string;
}

export interface NewEventPage {
  clientOptions: ClientOption[];
  selectedUlid: string | null;
  form: EventFormValues;
  /** Volta ao calendário (no cliente e no dia sugeridos). */
  backHref: string;
}

/**
 * `/painel/calendario/eventos/novo?cliente=&dia=`: o cliente sugerido pelo
 * `?cliente=` (alheio → 403; inexistente → 404) e o dia pelo `?dia=`
 * (inválido → hoje no fuso do cliente sugerido, ou da agência).
 */
export async function getNewEventPage(
  ctx: RequestContext,
  params: Readonly<Record<string, string | string[] | undefined>>,
  now: Date = new Date(),
): Promise<NewEventPage> {
  assertCan(ctx, calendarEventPolicy, 'create');
  const selection = await resolveClientSelection(ctx, first(params.cliente), 'optional');
  const selected =
    selection.selected ?? (selection.options.length === 1 ? (selection.options[0] ?? null) : null);
  const client = selected === null ? null : await findClientByUlid(selected.ulid, getDb());
  const timeZone = displayTimezone(client?.timezone ?? null);
  const day = parseDayKey(first(params.dia)) ?? todayIn(timeZone, now);
  return {
    clientOptions: selection.options,
    selectedUlid: selected?.ulid ?? null,
    form: {
      title: '',
      type: CalendarEventType.Custom,
      date: dayKey(day),
      startTime: '',
      endTime: '',
      location: '',
      description: '',
    },
    backHref: calendarHref({ cliente: selected?.ulid ?? null, anchor: day }),
  };
}

export interface EventPage {
  ulid: string;
  title: string;
  typeLabel: string;
  typeClasses: string;
  whenLabel: string;
  timeZoneLabel: string;
  location: string | null;
  description: string | null;
  client: { ulid: string; name: string };
  canUpdate: boolean;
  canDelete: boolean;
  form: EventFormValues;
  /** O calendário no cliente e no dia do evento. */
  calendarHref: string;
}

/**
 * `/painel/calendario/eventos/<ulid>`: evento por ULID sem escopo; cliente
 * alheio → 403 pela policy; inexistente, excluído ou de cliente arquivado →
 * 404.
 */
export async function getEventPage(ctx: RequestContext, ulid: string): Promise<EventPage> {
  const { event, client } = await findCalendarEventByUlid(ulid);
  assertCan(ctx, calendarEventPolicy, 'view', event);
  if (client === null) {
    throw new NotFoundError(EVENT_MESSAGES.clientArchived);
  }
  const timeZone = displayTimezone(client.timezone);
  const times = eventFormTimes(event, timeZone);
  return {
    ulid: event.ulid,
    title: event.title,
    typeLabel: CalendarEventType.label(event.type),
    typeClasses: EVENT_TYPE_CLASSES[event.type],
    whenLabel: eventWhenLabel(event, timeZone),
    timeZoneLabel: timezoneLabel(timeZone),
    location: event.location,
    description: event.description,
    client: { ulid: client.ulid, name: client.name },
    canUpdate: can(ctx, calendarEventPolicy, 'update', event),
    canDelete: can(ctx, calendarEventPolicy, 'delete', event),
    form: {
      title: event.title,
      type: event.type,
      ...times,
      location: event.location ?? '',
      description: event.description ?? '',
    },
    calendarHref: calendarHref({ cliente: client.ulid, anchor: parseDayKey(times.date) }),
  };
}

/** `getEventPage` uma vez por requisição (página e `generateMetadata`; mesma autorização). */
export const loadEventPage = memoizePerRequest(getEventPage);

/** "Novo evento" uma vez por requisição (página e `generateMetadata`, B-26). */
export const loadNewEventPage = memoizePerRequestByQuery((ctx, query) =>
  getNewEventPage(ctx, query),
);
