import { TZDate } from '@date-fns/tz';
import { PostType } from '../enums/post-type';
import { formatIn } from './datetime';
import { limitText } from './text';

/**
 * Métricas e relatórios — código puro (servidor e navegador): arredondamento e formatação do
 * PHP, variações, taxa de engajamento, agregações do resumo do período, gráfico, períodos do
 * painel e do CSV e montagem do CSV (`MetricsSummary`, `MetricsPeriodSummary`, `MediaInsights`,
 * `MetricsDashboard` e `CsvExporter` do Laravel; ARQUITETURA, seção 27).
 *
 * Regra que atravessa tudo: número que a API não informou é `null` e aparece como
 * "indisponível" (no CSV, célula vazia), nunca como zero; zero de verdade da API é zero.
 * Nada aqui depende do fuso da máquina: o fuso é sempre explícito (os testes rodam com
 * `TZ=America/Manaus`).
 */

// ---------------------------------------------------------------------------
// Arredondamento e formatação (METRICAS-285)

/**
 * `round($valor, $casas)` do PHP 8.2/8.3: pré-arredonda a 15 algarismos significativos e
 * arredonda a metade para longe do zero (`round(1.005, 2)` = 1,01; `round(-12.25, 1)` = −12,3),
 * onde o `Math.round` do JavaScript daria −12,2 e o `toFixed`, 1,00. Nunca devolve −0.
 */
export function phpRound(value: number, decimals = 0): number {
  if (!Number.isFinite(value)) {
    return value;
  }
  const factor = 10 ** decimals;
  const pre = Number(Math.abs(value).toPrecision(15));
  const scaled = Number((pre * factor).toPrecision(15));
  const rounded = Math.round(scaled) / factor;
  const result = value < 0 ? -rounded : rounded;
  return result === 0 ? 0 : result;
}

/**
 * `number_format($valor, $casas, ',', $milhar)` do PHP: arredonda com `phpRound`, separa a
 * parte decimal com vírgula e o milhar com `thousands` (ponto; vazio no CSV). Nunca escreve
 * "-0" (−0,04 com 1 casa sai "0,0", como o PHP; o `Intl.NumberFormat` escreveria "-0,0").
 */
export function phpNumberFormat(value: number, decimals: number, thousands = '.'): string {
  const rounded = phpRound(value, decimals);
  const [integer = '0', fraction] = Math.abs(rounded).toFixed(decimals).split('.');
  const grouped = thousands === '' ? integer : integer.replace(/\B(?=(\d{3})+(?!\d))/g, thousands);
  const sign = rounded < 0 ? '-' : '';
  return fraction === undefined ? `${sign}${grouped}` : `${sign}${grouped},${fraction}`;
}

/** Texto de dado ausente em toda tela de métricas (METRICAS-084). */
export const METRIC_UNAVAILABLE = 'indisponível';

/** `formatNumber`: "indisponível" ou o número com milhar em ponto, sem casas ("4.290"). */
export function formatMetricNumber(value: number | null): string {
  return value === null ? METRIC_UNAVAILABLE : phpNumberFormat(value, 0);
}

/**
 * `formatPercent`: "indisponível" ou 1 casa com vírgula e "%" ("7,5%"); com `withSign`, "+" à
 * frente só quando o valor é maior que zero (o zero sai "0,0%", METRICAS-202).
 */
export function formatMetricPercent(value: number | null, withSign = false): string {
  if (value === null) {
    return METRIC_UNAVAILABLE;
  }
  return `${withSign && value > 0 ? '+' : ''}${phpNumberFormat(value, 1)}%`;
}

// ---------------------------------------------------------------------------
// Variações e taxa de engajamento (METRICAS-018, METRICAS-043 a METRICAS-045)

/** Seguidores no fim − no início; nula se faltar uma das pontas. */
export function followersDelta(start: number | null, end: number | null): number | null {
  return start === null || end === null ? null : end - start;
}

/** Variação % do alcance contra o período anterior (1 casa); nula sem base ou com o anterior 0. */
export function reachChangePercent(reach: number | null, previous: number | null): number | null {
  if (reach === null || previous === null || previous === 0) {
    return null;
  }
  return phpRound(((reach - previous) / previous) * 100, 1);
}

/** Diferença em pontos percentuais (2 casas); nula se faltar um dos lados. */
export function engagementChangePoints(
  rate: number | null,
  previous: number | null,
): number | null {
  return rate === null || previous === null ? null : phpRound(rate - previous, 2);
}

/** Maior valor que cabe em `engagement_rate` (`numeric(8,4)`, como o `decimal(8,4)` do Laravel). */
export const ENGAGEMENT_RATE_MAX = 9999.9999;

export interface EngagementInput {
  reach: number | null;
  likes: number | null;
  comments: number | null;
  saves: number | null;
  shares: number | null;
}

/**
 * `(curtidas + comentários + salvos + compartilhamentos) / alcance × 100`, 4 casas; componente
 * nulo conta 0; alcance nulo ou ≤ 0 → nula ("indisponível"). Divergência (METRICAS-290): uma
 * taxa que não cabe em `numeric(8,4)` (interações acima de ~100× o alcance) também vira nula,
 * em vez de derrubar a gravação com erro do banco.
 */
export function engagementRateOf(input: EngagementInput): number | null {
  if (input.reach === null || input.reach <= 0) {
    return null;
  }
  const interactions =
    (input.likes ?? 0) + (input.comments ?? 0) + (input.saves ?? 0) + (input.shares ?? 0);
  const rate = phpRound((interactions / input.reach) * 100, 4);
  return rate > ENGAGEMENT_RATE_MAX ? null : rate;
}

// ---------------------------------------------------------------------------
// Agregações do resumo do período (METRICAS-034 a METRICAS-042)

/** Soma dos valores informados; nula quando nenhum informou (nunca 0, METRICAS-034). */
export function sumOrNull(values: ReadonlyArray<number | null>): number | null {
  let total = 0;
  let any = false;
  for (const value of values) {
    if (value !== null) {
      total += value;
      any = true;
    }
  }
  return any ? total : null;
}

/** Média simples das taxas informadas, 2 casas; nula sem nenhuma (METRICAS-037). */
export function averageEngagement(rates: ReadonlyArray<number | null>): number | null {
  const known = rates.filter((rate): rate is number => rate !== null);
  if (known.length === 0) {
    return null;
  }
  return phpRound(known.reduce((sum, rate) => sum + rate, 0) / known.length, 2);
}

export interface DailyRow {
  /** Dia UTC, 'AAAA-MM-DD'. */
  date: string;
  followers: number | null;
  reach: number | null;
}

/**
 * Seguidores na ponta inicial (`first`) ou final do período: soma das contas no primeiro (ou
 * último) dia do período que tem algum `followers`; `undefined` quando o período não tem
 * nenhum — quem chama procura então o último dia conhecido antes da ponta (METRICAS-035).
 */
export function followersAtEdge(
  rows: readonly DailyRow[],
  first: boolean,
): number | null | undefined {
  const withFollowers = rows.filter((row) => row.followers !== null);
  if (withFollowers.length === 0) {
    return undefined;
  }
  const days = withFollowers.map((row) => row.date).sort();
  const day = first ? days[0] : days[days.length - 1];
  return withFollowers
    .filter((row) => row.date === day)
    .reduce((sum, row) => sum + (row.followers ?? 0), 0);
}

export interface DailyPoint {
  date: string;
  reach: number | null;
  followers: number | null;
}

/** Um ponto por dia UTC de `fromDay` a `toDay` (inclusive); dia sem coleta, os dois nulos (METRICAS-040). */
export function dailySeries(
  rows: readonly DailyRow[],
  fromDay: string,
  toDay: string,
): DailyPoint[] {
  const byDay = new Map<string, DailyRow[]>();
  for (const row of rows) {
    byDay.set(row.date, [...(byDay.get(row.date) ?? []), row]);
  }
  const series: DailyPoint[] = [];
  for (let day = fromDay; day <= toDay; day = addUtcDays(day, 1)) {
    const list = byDay.get(day) ?? [];
    series.push({
      date: day,
      reach: sumOrNull(list.map((row) => row.reach)),
      followers: sumOrNull(list.map((row) => row.followers)),
    });
  }
  return series;
}

/** Os 5 melhores posts do período (`TOP_POSTS`, METRICAS-039). */
export const TOP_POSTS = 5;

/**
 * Ordem dos melhores posts: taxa decrescente (nula vale −1, depois de qualquer taxa, inclusive
 * 0), alcance decrescente no empate (nulo vale 0) e, no empate dos dois, a ordem de entrada
 * — o publicado mais recentemente primeiro (METRICAS-039, METRICAS-200, METRICAS-260).
 */
export function sortTopPosts<T extends { engagementRate: number | null; reach: number | null }>(
  posts: readonly T[],
  limit = TOP_POSTS,
): T[] {
  return posts
    .map((post, index) => ({ post, index }))
    .sort(
      (a, b) =>
        (b.post.engagementRate ?? -1) - (a.post.engagementRate ?? -1) ||
        (b.post.reach ?? 0) - (a.post.reach ?? 0) ||
        a.index - b.index,
    )
    .slice(0, limit)
    .map(({ post }) => post);
}

const MONTHS_SHORT = [
  'Jan',
  'Fev',
  'Mar',
  'Abr',
  'Mai',
  'Jun',
  'Jul',
  'Ago',
  'Set',
  'Out',
  'Nov',
  'Dez',
] as const;

/** "Set/2026" a partir de 'AAAA-MM' (o `translatedFormat('M/Y')` em pt-BR, METRICAS-041). */
export function shortMonthLabel(month: string): string {
  const [year, number] = month.split('-');
  return `${MONTHS_SHORT[Number(number) - 1] ?? number}/${year}`;
}

/** Os 6 meses ('AAAA-MM') que terminam no mês UTC de `toDay`, do mais antigo ao mais recente. */
export function lastSixMonths(toDay: string): string[] {
  const [year = 0, month = 1] = toDay.split('-').map(Number);
  const months: string[] = [];
  for (let i = 5; i >= 0; i -= 1) {
    const date = new Date(Date.UTC(year, month - 1 - i, 1));
    months.push(date.toISOString().slice(0, 7));
  }
  return months;
}

/** Último dia ('AAAA-MM-DD') do mês 'AAAA-MM'. */
export function lastDayOfMonth(month: string): string {
  const [year = 0, number = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Dias UTC

/** 'AAAA-MM-DD' do instante em UTC. */
export function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Soma `days` a um dia 'AAAA-MM-DD' (calendário UTC). */
export function addUtcDays(day: string, days: number): string {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date + days)).toISOString().slice(0, 10);
}

/** 00:00:00.000 UTC do dia. */
export function startOfUtcDay(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

/** 23:59:59.999 UTC do dia. */
export function endOfUtcDay(day: string): Date {
  return new Date(`${day}T23:59:59.999Z`);
}

export interface UtcDayRange {
  fromDay: string;
  toDay: string;
  /** 00:00:00.000 UTC do primeiro dia. */
  from: Date;
  /** 23:59:59.999 UTC do último dia. */
  to: Date;
}

/** O período em dias UTC inteiros (METRICAS-030, METRICAS-057): o dia UTC de `from` ao de `to`. */
export function utcDayRange(from: Date, to: Date): UtcDayRange {
  const fromDay = utcDay(from);
  const toDay = utcDay(to);
  return { fromDay, toDay, from: startOfUtcDay(fromDay), to: endOfUtcDay(toDay) };
}

/**
 * Período anterior de mesma quantidade de dias UTC, terminando no dia anterior ao início
 * (METRICAS-038, METRICAS-261).
 */
export function previousUtcDayRange(range: UtcDayRange): UtcDayRange {
  const days =
    Math.round((startOfUtcDay(range.toDay).getTime() - range.from.getTime()) / 86_400_000) + 1;
  const toDay = addUtcDays(range.fromDay, -1);
  const fromDay = addUtcDays(toDay, -(days - 1));
  return { fromDay, toDay, from: startOfUtcDay(fromDay), to: endOfUtcDay(toDay) };
}

// ---------------------------------------------------------------------------
// Gráfico (METRICAS-068, METRICAS-204)

/**
 * Polilinha normalizada (0–100 nos dois eixos, `viewBox="0 0 100 100"`): `y` na faixa 5–95.
 * Dia nulo **quebra** a linha (um buraco, não uma queda a zero); cada segmento é "x,y x,y …".
 * Sem nenhum valor conhecido, nenhum segmento.
 */
export function polyline(values: ReadonlyArray<number | null>): string[] {
  const known = values.filter((value): value is number => value !== null);
  if (known.length === 0) {
    return [];
  }
  const max = Math.max(...known);
  const min = Math.min(...known);
  const amplitude = Math.max(1, max - min);
  const n = Math.max(1, values.length - 1);
  const segments: string[] = [];
  let current: string[] = [];
  values.forEach((value, index) => {
    if (value === null) {
      if (current.length > 0) {
        segments.push(current.join(' '));
        current = [];
      }
      return;
    }
    const x = phpRound((index / n) * 100, 2);
    const y = phpRound(100 - ((value - min) / amplitude) * 90 - 5, 2);
    current.push(`${x},${y}`);
  });
  if (current.length > 0) {
    segments.push(current.join(' '));
  }
  return segments;
}

// ---------------------------------------------------------------------------
// Período do painel e do CSV (METRICAS-063, METRICAS-064, METRICAS-070, METRICAS-071)

export const METRICS_PERIODS = Object.freeze([
  { value: '7', label: '7 dias' },
  { value: '30', label: '30 dias' },
  { value: '90', label: '90 dias' },
  { value: 'mes', label: 'Mês atual' },
] as const);

export type MetricsPeriod = (typeof METRICS_PERIODS)[number]['value'];

export const DEFAULT_METRICS_PERIOD: MetricsPeriod = '30';

/** `?periodo=`: só os quatro valores; qualquer outro (ou ausente) vale "30" (METRICAS-083). */
export function parseMetricsPeriod(value: unknown): MetricsPeriod {
  const text = Array.isArray(value) ? value[0] : value;
  return METRICS_PERIODS.some((period) => period.value === text)
    ? (text as MetricsPeriod)
    : DEFAULT_METRICS_PERIOD;
}

export function metricsPeriodLabel(period: MetricsPeriod): string {
  return METRICS_PERIODS.find((item) => item.value === period)?.label ?? '30 dias';
}

interface LocalDate {
  year: number;
  month: number;
  day: number;
}

function localDateOf(now: Date, timeZone: string): LocalDate {
  const zoned = new TZDate(now.getTime(), timeZone);
  return { year: zoned.getFullYear(), month: zoned.getMonth() + 1, day: zoned.getDate() };
}

/**
 * Instante de `hh:mm:ss.ms` no dia local (ano/mês/dia normalizados pelo calendário). O ano entra
 * por `setUTCFullYear`/`setFullYear`, nunca pelo `Date.UTC`/`new Date(ano, …)`, que leem os anos
 * 0–99 como 1900–1999 (o "0050" viraria 1950).
 */
function localInstant(
  date: LocalDate,
  timeZone: string,
  time: [number, number, number, number],
): Date {
  const calendar = new Date(0);
  calendar.setUTCFullYear(date.year, date.month - 1, date.day);
  const year = calendar.getUTCFullYear();
  const zoned = new TZDate(
    year,
    calendar.getUTCMonth(),
    calendar.getUTCDate(),
    time[0],
    time[1],
    time[2],
    time[3],
    timeZone,
  );
  if (zoned.getFullYear() !== year) {
    // Ano 0–99: o construtor somou 1900; o resto do relógio local já está certo.
    zoned.setFullYear(year);
  }
  return new Date(zoned.getTime());
}

export interface MetricsRange {
  /** Início em UTC (00:00 local do primeiro dia). */
  from: Date;
  /** Fim em UTC (23:59:59.999 local do último dia). */
  to: Date;
}

/**
 * Intervalo do painel no fuso do cliente (METRICAS-064): "hoje" termina às 23:59:59.999 locais;
 * "Mês atual" vai do dia 1 local (00:00) ao fim de hoje; "N dias", de hoje − (N − 1) às 00:00
 * locais ao fim de hoje. Devolve os instantes em UTC; o resumo depois amplia para dias UTC
 * inteiros (METRICAS-184).
 */
export function dashboardRange(period: MetricsPeriod, now: Date, timeZone: string): MetricsRange {
  const today = localDateOf(now, timeZone);
  const to = localInstant(today, timeZone, [23, 59, 59, 999]);
  const startDate =
    period === 'mes' ? { ...today, day: 1 } : { ...today, day: today.day - (Number(period) - 1) };
  return { from: localInstant(startDate, timeZone, [0, 0, 0, 0]), to };
}

/** "dd/mm/aaaa a dd/mm/aaaa" no fuso do cliente (METRICAS-124). */
export function rangeLabel(range: MetricsRange, timeZone: string): string {
  return `${formatIn(range.from, 'dd/MM/yyyy', timeZone)} a ${formatIn(range.to, 'dd/MM/yyyy', timeZone)}`;
}

const MONTH_PARAM = /^(\d{4})-(0[1-9]|1[0-2])$/;

/**
 * Anos aceitos no `mes` do CSV. Fora da faixa o `mes` é ignorado como o mês 13: "9999-12" no fuso
 * de São Paulo terminaria no ano 10000 em UTC, que o Postgres recusa (500), e não há métrica do
 * Instagram antes de 2000 nem depois de 2100.
 */
export const CSV_MONTH_YEARS = Object.freeze({ min: 2000, max: 2100 });

export interface CsvQuery {
  days: 7 | 30 | 90;
  /** 'AAAA-MM' válido (mês 01–12, ano em `CSV_MONTH_YEARS`), ou `null`. */
  month: string | null;
}

function validCsvMonth(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const match = MONTH_PARAM.exec(value);
  const year = Number(match?.[1]);
  return match !== null && year >= CSV_MONTH_YEARS.min && year <= CSV_MONTH_YEARS.max
    ? value
    : null;
}

/**
 * Parâmetros do CSV (METRICAS-070, METRICAS-083, METRICAS-268, METRICAS-282): `dias` só 7, 30
 * ou 90 (o resto vale 30); `mes` só 'AAAA-MM' com mês 01–12 e ano de 2000 a 2100 (o resto é
 * ignorado, sem o transbordo de "2026-13" do PHP). Nada disso gera erro.
 */
export function parseCsvQuery(query: { dias?: unknown; mes?: unknown }): CsvQuery {
  const first = (value: unknown) => (Array.isArray(value) ? value[0] : value);
  const days = first(query.dias);
  return {
    days: days === '7' ? 7 : days === '90' ? 90 : 30,
    month: validCsvMonth(first(query.mes)),
  };
}

/**
 * Intervalo do CSV (METRICAS-070): com `mes`, o mês inteiro no fuso do cliente (dia 1 00:00 ao
 * último dia 23:59:59.999 locais); sem, os últimos `dias` dias até o fim de hoje no fuso do
 * cliente. O mês é lido como ano e mês, sem o transbordo do `createFromFormat` nos dias 29–31
 * (METRICAS-188).
 */
export function csvRange(query: CsvQuery, now: Date, timeZone: string): MetricsRange {
  if (query.month !== null) {
    const [year = 0, month = 1] = query.month.split('-').map(Number);
    return {
      from: localInstant({ year, month, day: 1 }, timeZone, [0, 0, 0, 0]),
      to: localInstant({ year, month: month + 1, day: 0 }, timeZone, [23, 59, 59, 999]),
    };
  }
  return dashboardRange(String(query.days) as MetricsPeriod, now, timeZone);
}

// ---------------------------------------------------------------------------
// Mês de calendário do cliente (PDF, envio mensal, "Mês do PDF", "Mês a mês" e `mes` do CSV;
// ARQUITETURA, seção 28)

/** Dia ('AAAA-MM-DD') de `now` no fuso do cliente. */
export function localDay(now: Date, timeZone: string): string {
  return formatIn(now, 'yyyy-MM-dd', timeZone);
}

/** Mês ('AAAA-MM') de um instante no fuso do cliente. */
export function localMonthOf(date: Date, timeZone: string): string {
  return formatIn(date, 'yyyy-MM', timeZone);
}

function dayParts(day: string): LocalDate {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  return { year, month, day: date };
}

/**
 * Janela de dias de calendário do cliente: as linhas diárias de `fromDay` a `toDay` (o dia da
 * métrica é o dia UTC de mesma data, como em toda tela) e os posts publicados entre 00:00 local
 * do primeiro dia e 23:59:59.999 local do último — **sem** ampliar para dias UTC inteiros.
 */
export function localDayWindow(fromDay: string, toDay: string, timeZone: string): UtcDayRange {
  return {
    fromDay,
    toDay,
    from: localInstant(dayParts(fromDay), timeZone, [0, 0, 0, 0]),
    to: localInstant(dayParts(toDay), timeZone, [23, 59, 59, 999]),
  };
}

/** O mês 'AAAA-MM' do calendário do cliente: dias 1 ao último, posts pelas bordas locais. */
export function localMonthWindow(month: string, timeZone: string): UtcDayRange {
  return localDayWindow(`${month}-01`, lastDayOfMonth(month), timeZone);
}

/** Janela anterior com a mesma quantidade de dias (METRICAS-038, METRICAS-261), no mesmo fuso. */
export function previousDayWindow(window: UtcDayRange, timeZone: string): UtcDayRange {
  const days =
    Math.round(
      (startOfUtcDay(window.toDay).getTime() - startOfUtcDay(window.fromDay).getTime()) /
        86_400_000,
    ) + 1;
  const toDay = addUtcDays(window.fromDay, -1);
  return localDayWindow(addUtcDays(toDay, -(days - 1)), toDay, timeZone);
}

/** 'AAAA-MM' somado de `months` meses (negativo volta). */
export function addMonths(month: string, months: number): string {
  const [year = 0, number = 1] = month.split('-').map(Number);
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, number - 1 + months, 1);
  return `${String(calendar.getUTCFullYear()).padStart(4, '0')}-${String(calendar.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** A série cortada no dia `lastDay` (inclusive): o portal não mostra o dia que ainda não chegou. */
export function seriesUpTo<T extends { date: string }>(points: readonly T[], lastDay: string): T[] {
  return points.filter((point) => point.date <= lastDay);
}

/** Mês corrente ('AAAA-MM') no fuso do cliente — o único critério de "mês atual" (METRICAS-298). */
export function currentLocalMonth(now: Date, timeZone: string): string {
  return formatIn(now, 'yyyy-MM', timeZone);
}

/**
 * Parâmetros do "Exportar CSV" para o período do painel (METRICAS-071): `dias` = o período (30
 * em "Mês atual") e, em "Mês atual", `mes` = o mês corrente **no fuso do cliente** (no Laravel,
 * o mês UTC, METRICAS-187/METRICAS-298): o CSV de "Mês atual" traz o mês local inteiro.
 */
export function csvParamsFor(
  period: MetricsPeriod,
  now: Date,
  timeZone: string,
): { dias: string; mes?: string } {
  return period === 'mes'
    ? { dias: '30', mes: currentLocalMonth(now, timeZone) }
    : { dias: period };
}

// ---------------------------------------------------------------------------
// Textos do painel (METRICAS-085, METRICAS-127 a METRICAS-137)

export type MetricTone = 'default' | 'good' | 'warn' | 'alert';

/** "+1.280 no período" (sinal "+" também no zero) ou "variação indisponível". */
export function followersHint(delta: number | null): string {
  if (delta === null) {
    return 'variação indisponível';
  }
  return `${delta >= 0 ? '+' : ''}${phpNumberFormat(delta, 0)} no período`;
}

/** Cor do número de seguidores: verde ≥ 0, vermelha < 0, neutra sem variação (METRICAS-129). */
export function followersTone(delta: number | null): MetricTone {
  return delta === null ? 'default' : delta >= 0 ? 'good' : 'alert';
}

/** "+12,5% vs. período anterior" ou "sem base de comparação" (METRICAS-130). */
export function reachHint(change: number | null): string {
  return change === null
    ? 'sem base de comparação'
    : `${formatMetricPercent(change, true)} vs. período anterior`;
}

/** Cor do alcance: verde ≥ 0, âmbar < 0, neutra sem base (METRICAS-130). */
export function reachTone(change: number | null): MetricTone {
  return change === null ? 'default' : change >= 0 ? 'good' : 'warn';
}

/** "{m} de {n} posts medidos" e, com variação, " · +0,25 p.p." (METRICAS-132). */
export function engagementHint(
  measured: number,
  published: number,
  changePoints: number | null,
): string {
  const base = `${measured} de ${published} posts medidos`;
  if (changePoints === null) {
    return base;
  }
  return `${base} · ${changePoints >= 0 ? '+' : ''}${phpNumberFormat(changePoints, 2)} p.p.`;
}

/** Corte da legenda nos melhores posts (70) e "Sem legenda" para vazia ou "0" (METRICAS-262). */
export const TOP_POST_CAPTION_LIMIT = 70;

export function topPostCaption(caption: string | null): string {
  const text = caption === null || caption === '' || caption === '0' ? 'Sem legenda' : caption;
  return limitText(text, TOP_POST_CAPTION_LIMIT);
}

export const METRICS_MESSAGES = Object.freeze({
  emptyTitle: 'Ainda não há métricas para este período',
  emptyAgency:
    'A coleta roda diariamente às 04:10 UTC para contas conectadas. Se a conta acabou de ser conectada, os primeiros dados aparecem amanhã; se já faz mais tempo, confira em Integrações se a conta está saudável.',
  emptyPortal:
    'Os números do Instagram chegam aqui todo dia de madrugada, a partir do primeiro dia com a conta conectada.',
  reachChartEmpty: 'Alcance diário indisponível neste período.',
  followersChartEmpty: 'Contagem de seguidores indisponível neste período.',
  topPostsEmptyTitle: 'Nenhum post medido no período',
  topPostsEmptyHint: 'Os posts publicados entram aqui no dia seguinte à coleta de métricas.',
  impressionsHint: 'soma dos dias com dado',
  /** Só na agência (o portal não vê nada técnico). */
  daysNote: 'Dias em UTC: é o dia em que o Instagram conta as métricas.',
  calculating: 'Calculando…',
  noClientTitle: 'Nenhum perfil vinculado à sua conta',
  noClientHint: 'Peça à agência para vincular seu usuário ao cliente certo.',
});

// ---------------------------------------------------------------------------
// CSV (METRICAS-057 a METRICAS-062, METRICAS-152, METRICAS-294)

export type CsvCell = string | number | null;

/** BOM UTF-8: o Excel em pt-BR abre o arquivo com acentos certos. */
export const CSV_BOM = '﻿';
export const CSV_SEPARATOR = ';';

/**
 * Um campo como o `fputcsv` do PHP com `;`, aspas `"` e sem caractere de escape: nulo vira
 * célula vazia ("indisponível"); aspas só quando o campo tem `;`, aspas, espaço, tabulação ou
 * quebra de linha, e as aspas internas são duplicadas.
 */
export function csvField(value: CsvCell): string {
  if (value === null) {
    return '';
  }
  const text = String(value);
  return /[;" \t\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Linhas com `;` e `\n`, começando pelo BOM; linha vazia (`[]`) sai só `\n`. */
export function buildCsv(rows: ReadonlyArray<ReadonlyArray<CsvCell>>): string {
  return `${CSV_BOM}${rows.map((row) => `${row.map(csvField).join(CSV_SEPARATOR)}\n`).join('')}`;
}

/**
 * Célula de texto que o Excel leria como fórmula — começa com `=`, `+`, `-`, `@` (ou as formas de
 * largura total `＝`, `＋`, `－`, `＠`, que o Excel em alguns idiomas converte), tabulação ou
 * quebra de linha — ganha um apóstrofo na frente (divergência, METRICAS-294: no Laravel a
 * legenda "=…" virava fórmula e o "@conta" aparecia como `#NOME?`). Só para texto livre (conta,
 * tipo, legenda, link); números nunca passam aqui.
 */
export function csvText(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  return /^[=+\-@\uFF1D\uFF0B\uFF0D\uFF20\t\r\n]/.test(value) ? `'${value}` : value;
}

export const CSV_ACCOUNT_HEADER = [
  'data',
  'conta',
  'seguidores',
  'alcance',
  'impressoes',
  'visitas_ao_perfil',
  'cliques_no_site',
] as const;

export const CSV_POSTS_HEADER = [
  'publicado_em',
  'conta',
  'tipo',
  'legenda',
  'link',
  'alcance',
  'curtidas',
  'comentarios',
  'salvos',
  'compartilhamentos',
  'engajamento_pct',
] as const;

export interface CsvAccountRow {
  date: string;
  account: string;
  followers: number | null;
  reach: number | null;
  impressions: number | null;
  profileViews: number | null;
  websiteClicks: number | null;
}

export interface CsvPostRow {
  /** "dd/mm/aaaa HH:mm" no fuso do cliente. */
  publishedAt: string;
  account: string | null;
  type: PostType;
  caption: string | null;
  permalink: string | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  saves: number | null;
  shares: number | null;
  engagementRate: number | null;
}

/** O CSV das duas seções (`CsvExporter::forClient`). */
export function metricsCsv(
  accountRows: readonly CsvAccountRow[],
  postRows: readonly CsvPostRow[],
): string {
  const rows: CsvCell[][] = [
    ['# Métricas da conta por dia', '', '', '', '', '', ''],
    [...CSV_ACCOUNT_HEADER],
    ...accountRows.map((row) => [
      row.date,
      csvText(row.account),
      row.followers,
      row.reach,
      row.impressions,
      row.profileViews,
      row.websiteClicks,
    ]),
    [],
    ['# Posts publicados (última coleta)', '', '', '', '', '', '', '', '', '', ''],
    [...CSV_POSTS_HEADER],
    ...postRows.map((row) => [
      row.publishedAt,
      csvText(row.account ?? ''),
      csvText(PostType.label(row.type)),
      csvText((row.caption ?? '').replace(/[\r\n]/g, ' ')),
      csvText(row.permalink),
      row.reach,
      row.likes,
      row.comments,
      row.saves,
      row.shares,
      row.engagementRate === null ? null : phpNumberFormat(row.engagementRate, 2, ''),
    ]),
  ];
  return buildCsv(rows);
}

/**
 * `metricas-{slug do cliente}-{AAAA-MM-DD}-a-{AAAA-MM-DD}.csv`, com o primeiro e o último dia
 * das linhas (METRICAS-152, METRICAS-186): os dias UTC do intervalo em `dias`, os dias 1 e o
 * último do mês em `mes`. O slug vem de quem chama (`Str::slug`); slug vazio (nome só com
 * símbolos) vira "cliente", como no nome do PDF (METRICAS-170).
 */
export function csvFilename(
  clientSlug: string,
  days: Pick<UtcDayRange, 'fromDay' | 'toDay'>,
): string {
  return `metricas-${clientSlug === '' ? 'cliente' : clientSlug}-${days.fromDay}-a-${days.toDay}.csv`;
}
