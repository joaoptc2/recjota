import { formatDateTimeIn, formatIn, localInputToUtc } from './datetime';
import { limitText } from './text';

/**
 * Calendário editorial — código puro (servidor e navegador), com o fuso
 * sempre explícito (`../app/Livewire/Calendar/EditorialCalendar.php`).
 *
 * As visões navegam por **datas civis** (ano, mês e dia, sem hora nem fuso):
 * somar um mês ou uma semana a uma data civil não depende do fuso de
 * ninguém. O fuso só entra em dois lugares: "hoje" (a data civil de agora no
 * fuso do calendário) e o dia em que cada post cai (a data civil do
 * `scheduled_at` no fuso do cliente do post). Assim a virada do horário de
 * verão (dia de 23 ou 25 horas, meia-noite que não existe) não muda a grade
 * nem o agrupamento, e nada depende do fuso da máquina (os testes rodam com
 * `TZ=America/Manaus`).
 *
 * Diferenças do Laravel (docs/ARQUITETURA.md, seção 19):
 *
 * - a semana começa na **segunda-feira**, como diz o cabeçalho "Seg … Dom"
 *   (no Laravel o `startOfWeek()` do Carbon seguia a localidade `pt_BR` e
 *   começava no domingo, POSTS-233);
 * - a Lista anda um mês **sem** transbordo, como Mês e Grade (no Laravel
 *   31/01 + 1 mês na Lista ia para 03/03 e pulava fevereiro, POSTS-235);
 * - a Grade mostra os 6 meses civis que terminam no mês da âncora, e as setas
 *   andam por ela (no Laravel o rótulo dizia "Últimos 6 meses", a consulta
 *   trazia tudo o que já foi publicado e as setas não mudavam nada,
 *   POSTS-234, POSTS-316).
 */

export const CALENDAR_VIEWS = ['mes', 'semana', 'lista', 'grade'] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];
export const DEFAULT_CALENDAR_VIEW: CalendarView = 'mes';

export const CALENDAR_VIEW_LABELS: Readonly<Record<CalendarView, string>> = Object.freeze({
  mes: 'Mês',
  semana: 'Semana',
  lista: 'Lista',
  grade: 'Grade',
});

export function isCalendarView(value: unknown): value is CalendarView {
  return typeof value === 'string' && (CALENDAR_VIEWS as readonly string[]).includes(value);
}

/** Valor dos filtros de status e de tipo que não filtra nada. */
export const CALENDAR_FILTER_ALL = 'todos';

/** Cabeçalho da grade do mês e da semana (POSTS-191): a semana vai de segunda a domingo. */
export const WEEKDAY_HEADERS = Object.freeze(['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom']);

/** Quantos meses civis a Grade de feed mostra, terminando no mês da âncora. */
export const FEED_GRID_MONTHS = 6;

const MONTHS = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
] as const;
/** Os nomes curtos do Carbon em `pt_BR` (`translatedFormat('M')`). */
const MONTHS_SHORT = [
  'jan',
  'fev',
  'mar',
  'abr',
  'mai',
  'jun',
  'jul',
  'ago',
  'set',
  'out',
  'nov',
  'dez',
] as const;
/** Índice = `getUTCDay()` (0 = domingo); os nomes curtos do Carbon em `pt_BR` (`D`). */
const WEEKDAYS_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'] as const;
const WEEKDAYS = [
  'domingo',
  'segunda-feira',
  'terça-feira',
  'quarta-feira',
  'quinta-feira',
  'sexta-feira',
  'sábado',
] as const;

// ---------------------------------------------------------------------------
// Datas civis

/** Uma data do calendário, sem hora e sem fuso (mês de 1 a 12). */
export interface CivilDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/**
 * Faixa de datas que o calendário aceita na âncora e no "mover para o dia":
 * de 1900 a 9998. Fora dela a grade do mês (que transborda para as semanas
 * das pontas) cairia num ano de cinco dígitos, que o banco não grava.
 */
export const CIVIL_DATE_RANGE = Object.freeze({ minYear: 1900, maxYear: 9998 });

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

function utcMs(date: CivilDate): number {
  return Date.UTC(date.year, date.month - 1, date.day);
}

function fromUtcMs(ms: number): CivilDate {
  const date = new Date(ms);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function inRange(date: CivilDate): boolean {
  return date.year >= CIVIL_DATE_RANGE.minYear && date.year <= CIVIL_DATE_RANGE.maxYear;
}

/**
 * `AAAA-MM-DD` de uma data que existe (31/02 não passa) dentro de
 * `CIVIL_DATE_RANGE`; qualquer outro valor (texto livre como "next monday",
 * com hora, com fuso, com NUL) é `null`. No Laravel a âncora ia direto para o
 * `Carbon::parse`, que aceitava texto livre e derrubava a tela com o que não
 * entendia (POSTS-315).
 */
export function parseDayKey(value: unknown): CivilDate | null {
  if (typeof value !== 'string') {
    return null;
  }
  const match = DAY_KEY.exec(value);
  if (match === null) {
    return null;
  }
  const date = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
  const probe = fromUtcMs(utcMs(date));
  if (probe.year !== date.year || probe.month !== date.month || probe.day !== date.day) {
    return null;
  }
  return inRange(date) ? date : null;
}

/** `AAAA-MM-DD`. */
export function dayKey(date: CivilDate): string {
  return `${String(date.year).padStart(4, '0')}-${pad2(date.month)}-${pad2(date.day)}`;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function addDays(date: CivilDate, days: number): CivilDate {
  return fromUtcMs(utcMs(date) + days * DAY_MS);
}

export function compareDays(a: CivilDate, b: CivilDate): number {
  return utcMs(a) - utcMs(b);
}

export function sameDay(a: CivilDate, b: CivilDate): boolean {
  return compareDays(a, b) === 0;
}

/** Dia da semana ISO: 1 = segunda … 7 = domingo. */
export function isoWeekday(date: CivilDate): number {
  const weekday = new Date(utcMs(date)).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

/** Segunda-feira da semana da data. */
export function startOfWeek(date: CivilDate): CivilDate {
  return addDays(date, 1 - isoWeekday(date));
}

/** Domingo da semana da data. */
export function endOfWeek(date: CivilDate): CivilDate {
  return addDays(startOfWeek(date), 6);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function startOfMonth(date: CivilDate): CivilDate {
  return { year: date.year, month: date.month, day: 1 };
}

export function endOfMonth(date: CivilDate): CivilDate {
  return { year: date.year, month: date.month, day: daysInMonth(date.year, date.month) };
}

/**
 * Soma meses sem transbordar (o `addMonthsNoOverflow` do Carbon): 31/01 + 1
 * mês = 28/02 (ou 29/02 no ano bissexto), nunca 03/03.
 */
export function addMonthsNoOverflow(date: CivilDate, months: number): CivilDate {
  const total = date.year * 12 + (date.month - 1) + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12 + 1;
  return { year, month, day: Math.min(date.day, daysInMonth(year, month)) };
}

export function sameMonth(a: CivilDate, b: CivilDate): boolean {
  return a.year === b.year && a.month === b.month;
}

/** A data civil do instante no fuso informado (`AAAA-MM-DD`). */
export function dayKeyIn(instant: Date, timeZone: string): string {
  return formatIn(instant, 'yyyy-MM-dd', timeZone);
}

/** "Hoje" no fuso informado (POSTS-088). */
export function todayIn(timeZone: string, now: Date): CivilDate {
  const [year, month, day] = dayKeyIn(now, timeZone).split('-').map(Number);
  return { year: year ?? 1970, month: month ?? 1, day: day ?? 1 };
}

// ---------------------------------------------------------------------------
// Períodos de cada visão (POSTS-091, POSTS-095)

export interface CalendarPeriod {
  first: CivilDate;
  last: CivilDate;
}

/**
 * Período da visão, em datas civis: Semana = segunda a domingo da semana da
 * âncora; Mês e Lista = da segunda da semana do dia 1 ao domingo da semana
 * do último dia do mês da âncora (as semanas das pontas entram, POSTS-236);
 * Grade = do dia 1 do mês cinco meses antes ao último dia do mês da âncora.
 */
export function calendarPeriod(view: CalendarView, anchor: CivilDate): CalendarPeriod {
  switch (view) {
    case 'semana':
      return { first: startOfWeek(anchor), last: endOfWeek(anchor) };
    case 'grade':
      return {
        first: startOfMonth(addMonthsNoOverflow(anchor, 1 - FEED_GRID_MONTHS)),
        last: endOfMonth(anchor),
      };
    default:
      return {
        first: startOfWeek(startOfMonth(anchor)),
        last: endOfWeek(endOfMonth(anchor)),
      };
  }
}

/** Todos os dias do período, em ordem. */
export function periodDays(period: CalendarPeriod): CivilDate[] {
  const days: CivilDate[] = [];
  for (let day = period.first; compareDays(day, period.last) <= 0; day = addDays(day, 1)) {
    days.push(day);
  }
  return days;
}

/**
 * Faixa em UTC que **contém** o período em qualquer fuso (os deslocamentos
 * vão de −12 h a +14 h): da meia-noite UTC do dia anterior ao primeiro até a
 * meia-noite UTC de dois dias depois do último, com o fim exclusivo. A
 * consulta busca nessa faixa e cada post é conferido pelo dia em que cai no
 * fuso do **seu** cliente (`dayKeyIn`): a visão agregada mistura clientes de
 * fusos diferentes, e o dia de 25 horas da virada do horário de verão fica
 * inteiro.
 */
export function periodQueryRange(period: CalendarPeriod): { start: Date; end: Date } {
  return {
    start: new Date(utcMs(period.first) - DAY_MS),
    end: new Date(utcMs(period.last) + 2 * DAY_MS),
  };
}

/** A data civil está no período (pela chave `AAAA-MM-DD`, que ordena como data)? */
export function periodContainsKey(period: CalendarPeriod, key: string): boolean {
  return key >= dayKey(period.first) && key <= dayKey(period.last);
}

/**
 * Âncora do período anterior/seguinte (POSTS-090): Semana anda 7 dias; Mês,
 * Lista e Grade andam um mês sem transbordo. Fora de `CIVIL_DATE_RANGE` é
 * `null` (a seta fica desabilitada).
 */
export function shiftAnchor(view: CalendarView, anchor: CivilDate, step: number): CivilDate | null {
  const next = view === 'semana' ? addDays(anchor, 7 * step) : addMonthsNoOverflow(anchor, step);
  return inRange(next) ? next : null;
}

// ---------------------------------------------------------------------------
// Rótulos (POSTS-092, POSTS-193, TELAS-062)

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** "Março de 2026". */
export function monthLabel(date: CivilDate): string {
  return `${capitalize(MONTHS[date.month - 1] ?? '')} de ${date.year}`;
}

/**
 * Rótulo do período: Semana "01 mar – 07 mar 2026" (o ano só no fim, como o
 * `translatedFormat('d M – d M Y')`); Mês e Lista "Março de 2026"; Grade, os
 * seis meses ("Julho a dezembro de 2026", "Outubro de 2025 a março de 2026").
 */
export function periodLabel(view: CalendarView, anchor: CivilDate): string {
  const period = calendarPeriod(view, anchor);
  if (view === 'semana') {
    const { first, last } = period;
    return `${pad2(first.day)} ${MONTHS_SHORT[first.month - 1]} – ${pad2(last.day)} ${MONTHS_SHORT[last.month - 1]} ${last.year}`;
  }
  if (view === 'grade') {
    const { first, last } = period;
    const from = capitalize(MONTHS[first.month - 1] ?? '');
    const to = MONTHS[last.month - 1] ?? '';
    return first.year === last.year
      ? `${from} a ${to} de ${last.year}`
      : `${from} de ${first.year} a ${to} de ${last.year}`;
  }
  return monthLabel(anchor);
}

/** Cabeçalho do dia na Lista: "qua, 01 de abril" (POSTS-193; maiúsculas só pelo CSS, POSTS-327). */
export function listDayHeading(date: CivilDate): string {
  const weekday = WEEKDAYS_SHORT[new Date(utcMs(date)).getUTCDay()];
  return `${weekday}, ${pad2(date.day)} de ${MONTHS[date.month - 1]}`;
}

/** Nome completo do dia, para o leitor de tela: "quarta-feira, 1 de abril de 2026". */
export function dayAccessibleLabel(date: CivilDate): string {
  const weekday = WEEKDAYS[new Date(utcMs(date)).getUTCDay()];
  return `${weekday}, ${date.day} de ${MONTHS[date.month - 1]} de ${date.year}`;
}

/**
 * Texto do post nos cartões: a legenda, ou o rótulo do tipo quando não há
 * legenda, cortada por largura (`Str::limit`: chip do mês em 22, Lista em
 * 60, POSTS-317).
 */
export function postCardText(caption: string | null, typeLabel: string, limit: number): string {
  const text = caption !== null && caption.trim() !== '' ? caption : typeLabel;
  return limitText(text, limit);
}

// ---------------------------------------------------------------------------
// Reagendar arrastando para um dia (POSTS-097, POSTS-098)

export const CALENDAR_MESSAGES = Object.freeze({
  invalidDay: 'Escolha um dia válido (de 1900 a 9998) e tente de novo.',
  pastDate:
    'Essa data já passou: se o post estiver aprovado ou agendado, ele entra na próxima rodada de publicação.',
  /**
   * A Server Action não respondeu (rede caiu, celular sem sinal): não dá para saber se o
   * pedido chegou ao servidor, então o aviso não afirma que nada mudou.
   */
  offline:
    'Sem conexão com o servidor: não deu para confirmar se o post mudou de dia. Confira a conexão e atualize a página antes de tentar de novo.',
});

/**
 * Nova data de um post solto num dia (POSTS-097): o dia escolhido com a hora
 * e o minuto que o post já tinha no fuso **do cliente do post** (sem data, a
 * hora de agora nesse fuso), segundos zerados. A conversão segue a regra do
 * horário de verão do composer (`localInputToUtc`): horário que não existe no
 * dia escolhido avança pelo salto (02:30 vira 03:30); horário que se repete
 * fica com a primeira ocorrência.
 *
 * Soltar no mesmo dia (no fuso do cliente) mantém o instante gravado, sem
 * nada a mudar: o post das 01:30 da **segunda** ocorrência (o relógio volta
 * de 02:00 para 01:00) não vira a primeira, e um valor com segundos (vindo do
 * Laravel) não gera "Reagendado de 10/04 18:00 para 10/04 18:00" (POSTS-231,
 * POSTS-339). Fora da faixa do banco, `null`.
 */
export function movedScheduledAt(
  current: Date | null,
  target: CivilDate,
  timeZone: string,
  now: Date,
): Date | null {
  if (current !== null && dayKeyIn(current, timeZone) === dayKey(target)) {
    return current;
  }
  const time = formatIn(current ?? now, 'HH:mm', timeZone);
  return localInputToUtc(`${dayKey(target)}T${time}`, timeZone);
}

/**
 * Retorno do arrastar (POSTS-098, POSTS-145): "“{legenda, ou 'Sem legenda',
 * cortada em 30}” foi para {dd/mm/aaaa HH:MM}." no fuso do cliente. Data no
 * passado é aceita, como no Laravel (POSTS-230), mas o retorno diz o que vai
 * acontecer.
 */
export function moveSuccessMessage(
  caption: string | null,
  scheduledAt: Date,
  timeZone: string,
  now: Date,
): string {
  const text = caption !== null && caption.trim() !== '' ? caption : 'Sem legenda';
  const message = `“${limitText(text, 30)}” foi para ${formatDateTimeIn(scheduledAt, timeZone)}.`;
  return scheduledAt.getTime() < now.getTime()
    ? `${message} ${CALENDAR_MESSAGES.pastDate}`
    : message;
}
