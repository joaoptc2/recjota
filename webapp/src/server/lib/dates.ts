import 'server-only';
import { TZDate } from '@date-fns/tz';
import { format, formatDistance } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { getEnv } from './env';
import { ValidationError } from './errors';
import { BRASILIA_TIMEZONE, isValidTimeZone } from './timezone';

/**
 * Datas: o banco e os jobs operam em UTC. A conversão para o fuso do cliente
 * acontece só na apresentação, por estas funções (equivalente ao
 * App\Support\Display do Laravel). Data digitada pelo usuário entra por
 * `toUtc()`.
 */

export const DATETIME_FORMAT = 'dd/MM/yyyy HH:mm';
export const DATE_FORMAT = 'dd/MM/yyyy';
export const TIME_FORMAT = 'HH:mm';
/** Formato do `<input type="datetime-local">`. */
export const LOCAL_INPUT_FORMAT = "yyyy-MM-dd'T'HH:mm";
/** Texto exibido quando a data não existe. */
export const EMPTY_DATE = '—';

export type DateInput = Date | string | number | null | undefined;

export { BRASILIA_TIMEZONE, isValidTimeZone };

/** Converte a entrada em Date; `null` se vazia ou inválida. */
export function toDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Fuso efetivo: o informado (se válido) ou o padrão da agência. */
export function resolveTimeZone(timeZone?: string | null): string {
  if (timeZone && isValidTimeZone(timeZone)) {
    return timeZone;
  }
  return getEnv().AGENCY_DEFAULT_TIMEZONE;
}

/** Formata `value` no fuso informado com um padrão do date-fns, em pt-BR. */
export function formatInTimeZone(
  value: DateInput,
  pattern: string,
  timeZone?: string | null,
): string {
  const date = toDate(value);
  if (date === null) {
    return EMPTY_DATE;
  }
  return format(new TZDate(date.getTime(), resolveTimeZone(timeZone)), pattern, { locale: ptBR });
}

/** "31/12/2026 18:00" no fuso informado. */
export function formatDateTime(value: DateInput, timeZone?: string | null): string {
  return formatInTimeZone(value, DATETIME_FORMAT, timeZone);
}

/** "31/12/2026" no fuso informado. */
export function formatDate(value: DateInput, timeZone?: string | null): string {
  return formatInTimeZone(value, DATE_FORMAT, timeZone);
}

/** "18:00" no fuso informado. */
export function formatTime(value: DateInput, timeZone?: string | null): string {
  return formatInTimeZone(value, TIME_FORMAT, timeZone);
}

/** "há 5 minutos" / "em 2 horas", relativo a `now`. */
export function formatRelative(value: DateInput, now: Date = new Date()): string {
  const date = toDate(value);
  if (date === null) {
    return EMPTY_DATE;
  }
  return formatDistance(date, now, { addSuffix: true, locale: ptBR });
}

/** Rótulo amigável do fuso: "horário de Brasília" para America/Sao_Paulo. */
export function timezoneLabel(timeZone: string): string {
  return timeZone === BRASILIA_TIMEZONE ? 'horário de Brasília' : timeZone.replaceAll('_', ' ');
}

/**
 * Texto auxiliar do composer: "31/12/2026 18:00 (horário de Brasília) — 31/12/2026 21:00 UTC".
 */
export function formatLocalWithUtc(value: DateInput, timeZone?: string | null): string {
  const date = toDate(value);
  if (date === null) {
    return EMPTY_DATE;
  }
  const zone = resolveTimeZone(timeZone);
  return `${formatDateTime(date, zone)} (${timezoneLabel(zone)}) — ${formatDateTime(date, 'UTC')} UTC`;
}

/** Valor para preencher um `<input type="datetime-local">` no fuso informado. */
export function toLocalInputValue(value: DateInput, timeZone?: string | null): string {
  const date = toDate(value);
  return date === null ? '' : formatInTimeZone(date, LOCAL_INPUT_FORMAT, timeZone);
}

const LOCAL_INPUT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Converte "AAAA-MM-DDTHH:mm" digitado no fuso do cliente para o instante UTC
 * que vai ao banco. Único caminho permitido para gravar datas digitadas.
 * Lança `ValidationError` se a data não existir no calendário.
 */
export function toUtc(localValue: string, timeZone?: string | null): Date {
  const match = LOCAL_INPUT_PATTERN.exec(localValue.trim());
  const invalid = () =>
    ValidationError.fromIssues(
      [
        {
          path: [],
          message: 'Data e hora inválidas. Escolha a data e a hora de novo no calendário.',
        },
      ],
      'Data e hora inválidas. Escolha a data e a hora de novo no calendário.',
    );
  if (match === null) {
    throw invalid();
  }
  const [year, month, day, hour, minute, second] = match.slice(1).map((part) => Number(part ?? 0));
  if (
    year === undefined ||
    month === undefined ||
    day === undefined ||
    hour === undefined ||
    minute === undefined ||
    second === undefined
  ) {
    throw invalid();
  }
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw invalid();
  }
  const zoned = new TZDate(year, month - 1, day, hour, minute, second, resolveTimeZone(timeZone));
  return new Date(zoned.getTime());
}

/** Data sem hora gravada como `AAAA-MM-DD` (coluna `date`) em `dd/mm/aaaa`; vazia → "—". */
export function formatCalendarDate(value: string | null | undefined): string {
  const match = value ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  return match === null ? EMPTY_DATE : `${match[3]}/${match[2]}/${match[1]}`;
}
