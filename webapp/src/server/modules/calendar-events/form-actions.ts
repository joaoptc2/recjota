import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formFields } from '@/server/lib/action-result';
import { calendarHref } from '@/shared/calendar-view';
import { type PanelNotice, withPanelNotice } from '@/shared/panel-notices';
import { parseDayKey } from '@/shared/rules/calendar';
import { EVENT_FORM_FIELDS } from '@/shared/schemas/calendar-events';
import {
  createCalendarEvent,
  deleteCalendarEvent,
  type SavedEvent,
  updateCalendarEvent,
} from './actions/save-event';

/**
 * Funções prontas para as Server Actions de eventos: o sucesso volta ao
 * calendário, no cliente e no dia do evento, com o aviso (chave conhecida na
 * URL); o erro devolve os erros por campo e o que foi digitado.
 */

const FIELDS = Object.values(EVENT_FORM_FIELDS);

function values(fields: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of FIELDS) {
    out[name] = fields[name] ?? '';
  }
  return out;
}

function backToCalendar(saved: SavedEvent, notice: PanelNotice): string {
  return withPanelNotice(
    calendarHref({ cliente: saved.clientUlid, anchor: parseDayKey(saved.dayKey) }),
    notice,
  );
}

export async function createCalendarEventAction(formData: FormData): Promise<ActionResult> {
  const fields = formFields(formData, FIELDS);
  try {
    const ctx = await getRequestContext();
    const saved = await createCalendarEvent(ctx, fields);
    return { ok: true, redirectTo: backToCalendar(saved, 'evento-criado') };
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

export async function updateCalendarEventAction(
  eventUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const fields = formFields(formData, FIELDS);
  try {
    const ctx = await getRequestContext();
    const saved = await updateCalendarEvent(ctx, eventUlid, fields);
    return { ok: true, redirectTo: backToCalendar(saved, 'evento-salvo') };
  } catch (error) {
    return actionFailure(error, { values: values(fields) });
  }
}

export async function deleteCalendarEventAction(eventUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const saved = await deleteCalendarEvent(ctx, eventUlid);
    return { ok: true, redirectTo: backToCalendar(saved, 'evento-excluido') };
  } catch (error) {
    return actionFailure(error);
  }
}
