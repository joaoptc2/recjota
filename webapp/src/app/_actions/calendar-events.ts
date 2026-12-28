'use server';

import { redirect } from 'next/navigation';
import type { ActionResult } from '@/server/lib/action-result';
import {
  createCalendarEventAction,
  deleteCalendarEventAction,
  updateCalendarEventAction,
} from '@/server/modules/calendar-events/form-actions';
import { CALENDAR_PATH } from '@/shared/calendar-view';

/**
 * Server Actions de eventos do calendário: só repassam para
 * `src/server/modules/calendar-events/form-actions.ts` (casos de uso) e, no
 * sucesso, voltam ao calendário no dia do evento, com o aviso.
 */

export type EventFormState = ActionResult | null;

export async function criarEvento(
  _previous: EventFormState,
  formData: FormData,
): Promise<EventFormState> {
  const result = await createCalendarEventAction(formData);
  if (result.ok) {
    redirect(result.redirectTo ?? CALENDAR_PATH);
  }
  return result;
}

export async function salvarEvento(
  eventUlid: string,
  _previous: EventFormState,
  formData: FormData,
): Promise<EventFormState> {
  const result = await updateCalendarEventAction(eventUlid, formData);
  if (result.ok) {
    redirect(result.redirectTo ?? CALENDAR_PATH);
  }
  return result;
}

export async function excluirEvento(
  eventUlid: string,
  _previous: EventFormState,
  _formData: FormData,
): Promise<EventFormState> {
  const result = await deleteCalendarEventAction(eventUlid);
  if (result.ok) {
    redirect(result.redirectTo ?? CALENDAR_PATH);
  }
  return result;
}
