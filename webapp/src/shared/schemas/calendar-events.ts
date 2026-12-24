import { z } from 'zod';
import { CalendarEventType } from '../enums/calendar-event-type';
import {
  EVENT_DESCRIPTION_MAX,
  EVENT_LOCATION_MAX,
  EVENT_MESSAGES,
  EVENT_TITLE_MAX,
} from '../rules/calendar-events';
import { cleanMultilineText, cleanSingleLineText } from '../rules/text';

/**
 * Formulário de evento do calendário (tela do webapp; colunas da migration
 * de `calendar_events`, POSTS-118). O dia e as horas chegam como os campos
 * `type="date"`/`type="time"` os mandam e são convertidos no fuso do cliente
 * pelo caso de uso (`eventTimes`). O cliente do evento novo chega por ULID e
 * é conferido no caso de uso; na edição ele não muda.
 */

export const EVENT_FORM_FIELDS = Object.freeze({
  clientUlid: 'clientUlid',
  title: 'title',
  type: 'type',
  date: 'date',
  startTime: 'startTime',
  endTime: 'endTime',
  location: 'location',
  description: 'description',
});

const trimmedOrNull = z
  .string()
  .optional()
  .nullable()
  .transform((value) => (value ?? '').trim() || null);

export const calendarEventFormSchema = z.object({
  clientUlid: trimmedOrNull,
  title: z
    .string(EVENT_MESSAGES.titleRequired)
    .overwrite(cleanSingleLineText)
    .trim()
    .min(1, { error: EVENT_MESSAGES.titleRequired, abort: true })
    .max(EVENT_TITLE_MAX, EVENT_MESSAGES.titleTooLong),
  type: z
    .string()
    .optional()
    .nullable()
    .transform((value) => (value ?? '').trim() || CalendarEventType.Custom)
    .pipe(z.enum(CalendarEventType.values, { error: EVENT_MESSAGES.type })),
  date: z.string(EVENT_MESSAGES.date).trim(),
  startTime: trimmedOrNull,
  endTime: trimmedOrNull,
  location: z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanSingleLineText(value ?? '').trim())
    .refine((value) => value.length <= EVENT_LOCATION_MAX, EVENT_MESSAGES.locationTooLong)
    .transform((value) => (value === '' ? null : value)),
  description: z
    .string()
    .optional()
    .nullable()
    .transform((value) => cleanMultilineText(value ?? ''))
    .refine((value) => value.length <= EVENT_DESCRIPTION_MAX, EVENT_MESSAGES.descriptionTooLong)
    .transform((value) => (value.trim() === '' ? null : value)),
});

export type CalendarEventFormInput = z.input<typeof calendarEventFormSchema>;
export type CalendarEventFormData = z.output<typeof calendarEventFormSchema>;
