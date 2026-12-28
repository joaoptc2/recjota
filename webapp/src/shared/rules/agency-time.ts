import { TZDate } from '@date-fns/tz';
import { formatIn } from './datetime';

/**
 * Fuso da agência (ESPEC-FASES-2-4, A.8): um relógio só para o "hoje" da agência — ano da
 * numeração dos documentos, validade do orçamento, "hoje" do financeiro, dia do DAS e régua de
 * cobrança. A RecJota é de Recife, sem horário de verão (imune à volta do horário de verão em São
 * Paulo). Datas que o cliente vê ou digita seguem o fuso do cliente (`displayTimezone`), como os
 * prazos de galeria e de aprovação. Código puro.
 */
export const AGENCY_TIMEZONE = 'America/Recife';

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseCalendarDate(date: string): [number, number, number] {
  const match = DATE.exec(date);
  if (match === null) {
    throw new RangeError(`"${date}" não é uma data AAAA-MM-DD.`);
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new RangeError(`"${date}" não existe no calendário.`);
  }
  return [year, month, day];
}

/** A data local (`AAAA-MM-DD`) do instante no fuso informado. */
export function localDateIn(now: Date, timeZone: string): string {
  return formatIn(now, 'yyyy-MM-dd', timeZone);
}

/** O primeiro instante (00:00:00.000) da data local no fuso informado, em UTC. */
export function startOfLocalDay(date: string, timeZone: string): Date {
  const [year, month, day] = parseCalendarDate(date);
  return new Date(new TZDate(year, month - 1, day, 0, 0, 0, 0, timeZone).getTime());
}

/** O último instante (23:59:59.999) da data local no fuso informado, em UTC. */
export function endOfLocalDay(date: string, timeZone: string): Date {
  const [year, month, day] = parseCalendarDate(date);
  return new Date(new TZDate(year, month - 1, day, 23, 59, 59, 999, timeZone).getTime());
}

/** Soma dias de calendário a uma data `AAAA-MM-DD` (sem fuso: é aritmética de calendário). */
export function addCalendarDays(date: string, days: number): string {
  const [year, month, day] = parseCalendarDate(date);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return next.toISOString().slice(0, 10);
}

/** "Hoje" da agência (`AAAA-MM-DD` em Recife). */
export function agencyToday(now: Date): string {
  return localDateIn(now, AGENCY_TIMEZONE);
}

/** Ano da agência (o da numeração dos documentos). */
export function agencyYear(now: Date): number {
  return Number(agencyToday(now).slice(0, 4));
}

/** Fim do dia (23:59:59.999 em Recife) de uma data da agência — validade "até o fim do dia". */
export function endOfAgencyDay(date: string): Date {
  return endOfLocalDay(date, AGENCY_TIMEZONE);
}
