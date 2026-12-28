import { TZDate } from '@date-fns/tz';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';

/**
 * Datas no fuso do cliente — código puro (servidor e navegador), com o fuso
 * sempre explícito. O banco guarda UTC; a conversão acontece só na
 * apresentação e na entrada (`App\Support\Display` do Laravel). O
 * `src/server/lib/dates.ts` usa estas funções e acrescenta o fuso padrão da
 * agência (que vem do `.env`, só no servidor).
 *
 * Nada aqui depende do fuso da máquina: os testes rodam com
 * `TZ=America/Manaus` justamente para pegar isso.
 */

export const DATETIME_PATTERN = 'dd/MM/yyyy HH:mm';
/** Formato do `<input type="datetime-local">` (só minutos). */
export const LOCAL_INPUT_PATTERN = "yyyy-MM-dd'T'HH:mm";
/** Texto exibido quando a data não existe. */
export const NO_DATE = '—';
export const BRASILIA_TIMEZONE = 'America/Sao_Paulo';

const LOCAL_INPUT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Instantes que o banco grava como data de agendamento: de 1000-01-01 a
 * 9999-12-31 em UTC (a faixa do DATETIME do MySQL do Laravel). Acima de
 * 9999 o node-pg serializa o ano com seis dígitos ("+010000-…") e o
 * Postgres recusa com erro de banco (era um 500 "Algo deu errado" ao
 * digitar 31/12/9999 21:00 em São Paulo); abaixo de 1000 não é data de
 * agendamento.
 */
export const STORABLE_INSTANT_RANGE = Object.freeze({
  min: Date.UTC(1000, 0, 1),
  max: Date.UTC(9999, 11, 31, 23, 59, 59, 999),
});

/** Data válida (não `Invalid Date`) dentro de `STORABLE_INSTANT_RANGE`. */
export function isStorableInstant(date: Date): boolean {
  const time = date.getTime();
  return (
    Number.isFinite(time) &&
    time >= STORABLE_INSTANT_RANGE.min &&
    time <= STORABLE_INSTANT_RANGE.max
  );
}

/** Formata o instante no fuso informado com um padrão do date-fns, em pt-BR. */
export function formatIn(date: Date, pattern: string, timeZone: string): string {
  return format(new TZDate(date.getTime(), timeZone), pattern, { locale: ptBR });
}

/** "15/03/2026 18:00" no fuso informado; sem data, "—". */
export function formatDateTimeIn(date: Date | null, timeZone: string): string {
  return date === null ? NO_DATE : formatIn(date, DATETIME_PATTERN, timeZone);
}

/** Rótulo amigável do fuso: "horário de Brasília" para America/Sao_Paulo, senão o nome sem "_". */
export function timezoneLabel(timeZone: string): string {
  return timeZone === BRASILIA_TIMEZONE ? 'horário de Brasília' : timeZone.replaceAll('_', ' ');
}

/**
 * Texto "local e UTC" (`Display::localWithUtc`, POSTS-064, TELAS-058):
 * "15/03/2026 18:00 (horário de Brasília) — 15/03/2026 21:00 UTC". Sem data, "—".
 */
export function formatLocalWithUtcIn(date: Date | null, timeZone: string): string {
  if (date === null) {
    return NO_DATE;
  }
  return `${formatDateTimeIn(date, timeZone)} (${timezoneLabel(timeZone)}) — ${formatDateTimeIn(date, 'UTC')} UTC`;
}

/** Valor para preencher um `<input type="datetime-local">` no fuso informado. */
export function toLocalInputIn(date: Date | null, timeZone: string): string {
  return date === null ? '' : formatIn(date, LOCAL_INPUT_PATTERN, timeZone);
}

/**
 * Converte "AAAA-MM-DDTHH:mm" digitado no fuso do cliente para o instante
 * UTC (`Display::toUtc`). Devolve `null` quando o texto não está nesse
 * formato ou a data não existe no calendário (31/02, 25:00).
 *
 * Diferenças do Laravel (POSTS-333): lá o `Carbon::parse` aceitava qualquer
 * texto ("next monday", "2026-03") e um valor com fuso explícito ("…Z")
 * ignorava o fuso do cliente; aqui só o formato do campo `datetime-local`
 * passa. Mudança de horário de verão do fuso do cliente, com regra fixa e
 * testada: horário que não existe (o relógio pula de 02:00 para 03:00)
 * avança pelo tamanho do salto (02:30 vira 03:30); horário que se repete (o
 * relógio volta de 02:00 para 01:00) fica com a primeira ocorrência (a do
 * horário de verão). O texto "local e UTC" mostra o resultado na hora.
 * Fora de `STORABLE_INSTANT_RANGE` (ano de cinco dígitos em UTC) também é
 * `null`: "data não é válida" no campo, nunca erro de banco.
 */
export function localInputToUtc(value: string, timeZone: string): Date | null {
  const match = LOCAL_INPUT.exec(value.trim());
  if (match === null) {
    return null;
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
    return null;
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
    return null;
  }
  const zoned = new TZDate(year, month - 1, day, hour, minute, second, timeZone);
  const date = new Date(zoned.getTime());
  return isStorableInstant(date) ? date : null;
}

/**
 * Como `localInputToUtc`, mas mantém o instante já gravado (`current`)
 * quando o texto recebido é o mesmo que o campo mostrou para ele
 * (`toLocalInputIn`, no minuto). Sem isso, um post gravado na **segunda**
 * ocorrência de um horário que se repete (o relógio volta de 02:00 para
 * 01:00 no fim do horário de verão do fuso do cliente) voltava ao composer
 * como "01:30", era reconvertido para a primeira ocorrência e andava 1 h a
 * cada salvamento, sem a pessoa tocar na data — e o criador, sem
 * `posts.schedule`, nem conseguia salvar (POSTS-333, POSTS-339). Um post
 * assim nasce pelo reagendamento, por `now()` no motor ou pela importação.
 */
export function resolveLocalInput(
  value: string,
  timeZone: string,
  current: Date | null,
): Date | null {
  if (
    current !== null &&
    isStorableInstant(current) &&
    value.trim().slice(0, 16) === toLocalInputIn(current, timeZone)
  ) {
    return current;
  }
  return localInputToUtc(value, timeZone);
}

/**
 * O instante sem segundos nem milissegundos (POSTS-339): o campo
 * `datetime-local` só tem minutos, então `scheduled_at` é sempre gravado no
 * minuto, e a comparação de "mudou a data?" é feita no minuto. Assim um
 * valor com segundos (importado do Laravel, gravado por `now()`) não vira
 * "conteúdo alterado" no primeiro salvamento automático.
 */
export function truncateToMinute(date: Date): Date;
export function truncateToMinute(date: Date | null): Date | null;
export function truncateToMinute(date: Date | null): Date | null {
  if (date === null) {
    return null;
  }
  return new Date(Math.floor(date.getTime() / 60_000) * 60_000);
}

/** Mesmo minuto (nulo só é igual a nulo). */
export function sameMinute(a: Date | null, b: Date | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return truncateToMinute(a).getTime() === truncateToMinute(b).getTime();
}

/**
 * Instante no formato do `toIso8601String()` do Carbon com `APP_TIMEZONE=UTC`
 * (`2026-03-12T15:00:00+00:00`: sem milissegundos, deslocamento `+00:00`),
 * para os campos de data em `notifications.data` (APROVACAO-155,
 * APROVACAO-158): as linhas importadas do Laravel e as novas ficam no mesmo
 * formato. Os segundos fracionários são descartados, como no Carbon.
 */
export function toLaravelIso8601(date: Date): string {
  return `${date.toISOString().slice(0, 19)}+00:00`;
}

/**
 * Faixa UTC que contém o mês corrente de `now` em **qualquer** fuso (de −12 h
 * a +14 h): do início do mês UTC anterior ao início do mês UTC seguinte ao
 * próximo. O mês local de `now` pode ser o anterior ou o seguinte ao mês UTC
 * (às 23h de 31/01 em São Paulo já é fevereiro em UTC); a consulta pega esta
 * faixa e cada registro é conferido no fuso do seu cliente com
 * `isInMonthOf` ("Publicados no mês" do portal e "Volume publicado no mês"
 * do painel; no Laravel, o mês UTC, TELAS-224).
 */
export function monthWindowAround(now: Date): { start: Date; end: Date } {
  return {
    start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)),
    end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 1)),
  };
}

/** `date` cai no mesmo mês civil de `now`, ambos lidos no fuso `timeZone`. */
export function isInMonthOf(date: Date, now: Date, timeZone: string): boolean {
  return formatIn(date, 'yyyy-MM', timeZone) === formatIn(now, 'yyyy-MM', timeZone);
}
