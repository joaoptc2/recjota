import { CalendarEventType } from '../enums/calendar-event-type';
import { dayKeyIn, parseDayKey } from './calendar';
import { formatIn, localInputToUtc } from './datetime';

/**
 * Eventos do calendário — código puro (servidor e navegador). O Laravel tem a
 * tabela, o model, o enum e a policy, mas nenhuma tela lê ou grava eventos
 * (POSTS-121): o cadastro e a camada de eventos no calendário são do webapp
 * (docs/ARQUITETURA.md, seção 20).
 *
 * Um evento acontece num dia (no fuso do cliente): com hora de início (e,
 * opcionalmente, de término no mesmo dia) ou o dia inteiro. O dia inteiro
 * grava o início do dia no fuso do cliente, com `all_day`. Eventos de vários
 * dias, convidados (`attendees`), agenda externa (`external_calendar_id`) e
 * sugestões (`is_suggestion`) ficam sem tela.
 */

export const EVENT_TITLE_MAX = 255;
export const EVENT_LOCATION_MAX = 255;
export const EVENT_DESCRIPTION_MAX = 10_000;

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const EVENT_MESSAGES = Object.freeze({
  titleRequired: 'Informe o título do evento.',
  titleTooLong: `O título pode ter no máximo ${EVENT_TITLE_MAX} caracteres. Abrevie e tente de novo.`,
  type: 'Escolha um tipo de evento da lista.',
  date: 'Escolha o dia do evento (de 1900 a 9998) e tente de novo.',
  time: 'A hora não é válida. Escolha a hora de novo (formato 14:30).',
  endWithoutStart:
    'Para informar a hora de término, informe também a hora de início (ou apague as duas para o dia inteiro).',
  endBeforeStart:
    'A hora de término precisa ser depois da hora de início. Confira as duas e tente de novo.',
  locationTooLong: `O local pode ter no máximo ${EVENT_LOCATION_MAX} caracteres. Abrevie e tente de novo.`,
  descriptionTooLong: `A descrição pode ter no máximo ${EVENT_DESCRIPTION_MAX.toLocaleString('pt-BR')} caracteres. Resuma o texto e tente de novo.`,
  client: 'Escolha o cliente do evento na lista e tente de novo.',
  eventNotFound:
    'Este evento não existe mais (pode ter sido excluído). Volte para o calendário para ver como está agora.',
  clientArchived:
    'O cliente deste evento foi arquivado, e os eventos dele não mudam mais. Volte para o calendário.',
  /** "Excluir evento" sem resposta do servidor: não dá para saber se a exclusão chegou. */
  deleteConnectionLost: {
    offline:
      'Sem conexão com o servidor: não deu para confirmar se o evento foi excluído. Confira a conexão e tente de novo; se ele já não aparecer no calendário, não precisa.',
    badResponse:
      'O servidor não respondeu direito (ele pode estar sendo atualizado) e não deu para confirmar se o evento foi excluído. Aguarde alguns instantes e tente de novo; se ele já não aparecer no calendário, não precisa.',
  },
});

export const EVENT_TYPE_CLASSES: Readonly<Record<CalendarEventType, string>> = Object.freeze({
  meeting:
    'bg-violet-50 text-violet-700 ring-violet-600/20 dark:bg-violet-500/10 dark:text-violet-300 dark:ring-violet-400/30',
  deadline:
    'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300 dark:ring-rose-400/30',
  campaign:
    'bg-indigo-50 text-indigo-700 ring-indigo-600/20 dark:bg-indigo-500/10 dark:text-indigo-300 dark:ring-indigo-400/30',
  holiday:
    'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/30',
  custom:
    'bg-slate-100 text-slate-700 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-300 dark:ring-slate-400/30',
});

export interface EventTimesInput {
  /** Dia `AAAA-MM-DD` no fuso do cliente. */
  date: string;
  /** "14:30"; vazio = o dia inteiro. */
  startTime: string | null;
  /** "15:30" no mesmo dia; vazio = sem término. */
  endTime: string | null;
}

export type EventTimes =
  | { ok: true; startsAt: Date; endsAt: Date | null; allDay: boolean }
  | { ok: false; field: 'date' | 'startTime' | 'endTime'; message: string };

/**
 * Converte o dia e as horas digitados no fuso do cliente para os instantes
 * em UTC, com a regra do horário de verão do composer (`localInputToUtc`:
 * horário que não existe avança pelo salto; que se repete, primeira
 * ocorrência). O dia inteiro grava o início do dia (00:00; se a meia-noite
 * não existe nesse fuso, a primeira hora do dia).
 */
export function eventTimes(input: EventTimesInput, timeZone: string): EventTimes {
  if (parseDayKey(input.date) === null) {
    return { ok: false, field: 'date', message: EVENT_MESSAGES.date };
  }
  const start = input.startTime ?? '';
  const end = input.endTime ?? '';
  if (start !== '' && !TIME.test(start)) {
    return { ok: false, field: 'startTime', message: EVENT_MESSAGES.time };
  }
  if (end !== '' && !TIME.test(end)) {
    return { ok: false, field: 'endTime', message: EVENT_MESSAGES.time };
  }
  if (start === '') {
    if (end !== '') {
      return { ok: false, field: 'endTime', message: EVENT_MESSAGES.endWithoutStart };
    }
    const startsAt = localInputToUtc(`${input.date}T00:00`, timeZone);
    return startsAt === null
      ? { ok: false, field: 'date', message: EVENT_MESSAGES.date }
      : { ok: true, startsAt, endsAt: null, allDay: true };
  }
  const startsAt = localInputToUtc(`${input.date}T${start}`, timeZone);
  if (startsAt === null) {
    return { ok: false, field: 'date', message: EVENT_MESSAGES.date };
  }
  if (end === '') {
    return { ok: true, startsAt, endsAt: null, allDay: false };
  }
  const endsAt = localInputToUtc(`${input.date}T${end}`, timeZone);
  if (endsAt === null || endsAt.getTime() <= startsAt.getTime()) {
    return { ok: false, field: 'endTime', message: EVENT_MESSAGES.endBeforeStart };
  }
  return { ok: true, startsAt, endsAt, allDay: false };
}

/** "Dia inteiro", "14:00" ou "14:00–15:30" no fuso do cliente. */
export function eventTimeLabel(
  event: { startsAt: Date; endsAt: Date | null; allDay: boolean },
  timeZone: string,
): string {
  if (event.allDay) {
    return 'Dia inteiro';
  }
  const start = formatIn(event.startsAt, 'HH:mm', timeZone);
  return event.endsAt === null ? start : `${start}–${formatIn(event.endsAt, 'HH:mm', timeZone)}`;
}

/** "15/03/2026, dia inteiro" ou "15/03/2026, 14:00–15:30" (página do evento). */
export function eventWhenLabel(
  event: { startsAt: Date; endsAt: Date | null; allDay: boolean },
  timeZone: string,
): string {
  const day = formatIn(event.startsAt, 'dd/MM/yyyy', timeZone);
  return event.allDay ? `${day}, dia inteiro` : `${day}, ${eventTimeLabel(event, timeZone)}`;
}

/** Valores do formulário para um evento gravado (dia e horas no fuso do cliente). */
export function eventFormTimes(
  event: { startsAt: Date; endsAt: Date | null; allDay: boolean },
  timeZone: string,
): { date: string; startTime: string; endTime: string } {
  return {
    date: dayKeyIn(event.startsAt, timeZone),
    startTime: event.allDay ? '' : formatIn(event.startsAt, 'HH:mm', timeZone),
    endTime: event.allDay || event.endsAt === null ? '' : formatIn(event.endsAt, 'HH:mm', timeZone),
  };
}

export const EVENT_TYPE_OPTIONS = CalendarEventType.values.map((value) => ({
  value,
  label: CalendarEventType.label(value),
}));
