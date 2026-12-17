import { formatIn } from './datetime';
import {
  addMonths,
  addUtcDays,
  type DailyPoint,
  localMonthOf,
  METRIC_UNAVAILABLE,
  phpNumberFormat,
  sumOrNull,
} from './metrics';

/**
 * Relatório mensal em PDF — código puro (servidor e navegador): o mês do relatório, os rótulos
 * ("Setembro/2026"), o tamanho do arquivo, as opções de "Mês do PDF", as semanas do PDF e os
 * textos (`Report`, `Agency\ReportController::generate`, `MonthlyReportBuilder`,
 * `reports/monthly.blade.php` e a seção "Relatórios em PDF" do painel do Laravel; ARQUITETURA,
 * seção 28).
 *
 * **Mês do relatório = mês do calendário do cliente** (decisão, METRICAS-191, METRICAS-229,
 * METRICAS-298): o mesmo critério no PDF, no envio mensal, no "Mês do PDF", no "Mês a mês" do
 * painel e no `mes` do CSV. Os dias são os do calendário (as linhas diárias de 1 ao último dia,
 * cada uma o dia UTC de mesma data, como em toda tela), os posts entram pelas bordas locais do
 * mês. "Mês corrente" é o do fuso do cliente (`currentLocalMonth`).
 */

const MONTH_NAMES = [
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

const MONTH_PARAM = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** Anos aceitos no mês do PDF (o mesmo teto do CSV, `CSV_MONTH_YEARS`). */
export const REPORT_MONTH_YEARS = Object.freeze({ min: 2000, max: 2100 });

function monthName(month: string): string {
  const [, number] = month.split('-');
  return MONTH_NAMES[Number(number) - 1] ?? number ?? '';
}

function capitalize(text: string): string {
  return text === '' ? text : `${text.charAt(0).toLocaleUpperCase('pt-BR')}${text.slice(1)}`;
}

/** 'AAAA-MM' válido (mês 01–12, ano em `REPORT_MONTH_YEARS`), ou `null`. */
export function parseReportMonth(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const match = MONTH_PARAM.exec(value);
  const year = Number(match?.[1]);
  return match !== null && year >= REPORT_MONTH_YEARS.min && year <= REPORT_MONTH_YEARS.max
    ? value
    : null;
}

/** "Setembro/2026" (`Report::periodLabel`, METRICAS-008): listas, e-mail, retorno. */
export function reportMonthLabel(month: string): string {
  return `${capitalize(monthName(month))}/${month.slice(0, 4)}`;
}

/** "Setembro de 2026": subtítulo do PDF (`ucfirst(translatedFormat('F \d\e Y'))`). */
export function reportLongMonthLabel(month: string): string {
  return `${capitalize(monthName(month))} de ${month.slice(0, 4)}`;
}

/** "setembro/2026": título do documento (`translatedFormat('F/Y')`, METRICAS-142). */
export function reportTitleMonth(month: string): string {
  return `${monthName(month)}/${month.slice(0, 4)}`;
}

/** 'AAAA-MM' do `period_start` ('AAAA-MM-DD'). */
export function reportMonthOf(periodStart: string): string {
  return periodStart.slice(0, 7);
}

/**
 * Tamanho do PDF no retorno (`humanSize` do controller, METRICAS-073): a partir de 1.048.576
 * bytes, MB com uma casa e vírgula ("1,2 MB"); abaixo, KB arredondado, sem casas, com ponto de
 * milhar ("48 KB", "1.024 KB"); sem tamanho, "tamanho indisponível".
 */
export function humanReportSize(bytes: number | null): string {
  if (bytes === null) {
    return 'tamanho indisponível';
  }
  return bytes >= 1_048_576
    ? `${phpNumberFormat(bytes / 1_048_576, 1)} MB`
    : `${phpNumberFormat(bytes / 1024, 0)} KB`;
}

export interface ReportMonthOption {
  value: string;
  label: string;
}

/**
 * "Mês do PDF": o mês corrente **no fuso do cliente** e os 11 anteriores (METRICAS-067), do mais
 * recente ao mais antigo, com o rótulo "Setembro/2026".
 */
export function reportMonthOptions(now: Date, timeZone: string, count = 12): ReportMonthOption[] {
  const current = localMonthOf(now, timeZone);
  return Array.from({ length: count }, (_, index) => {
    const value = addMonths(current, -index);
    return { value, label: reportMonthLabel(value) };
  });
}

/** O mês ainda não começou no calendário do cliente (METRICAS-077, METRICAS-189, METRICAS-298). */
export function isFutureReportMonth(month: string, now: Date, timeZone: string): boolean {
  return month > localMonthOf(now, timeZone);
}

/**
 * Mês do envio do dia 1 (`reports:monthly` sem `--mes`, METRICAS-163): o anterior ao mês UTC
 * corrente. Às 09:00 UTC do dia 1 ele é o mês que acabou de terminar no calendário de qualquer
 * cliente de UTC−9 a UTC+14 (em UTC−10 a UTC−12 o mês local ainda tem até 3 h; registrado na
 * ARQUITETURA §28).
 */
export function previousReportMonth(now: Date): string {
  return addMonths(formatIn(now, 'yyyy-MM', 'UTC'), -1);
}

export interface ReportWeek {
  /** "01/09 a 07/09". */
  label: string;
  reach: number | null;
  followersEnd: number | null;
}

function dayMonth(day: string): string {
  return `${day.slice(8, 10)}/${day.slice(5, 7)}`;
}

/**
 * "Alcance semana a semana" (METRICAS-150): a série diária em blocos de 7 dias a partir do dia 1
 * (o último pode ser menor); alcance = soma dos dias com dado (nulo se nenhum informou);
 * seguidores no fim = o último valor não nulo do bloco.
 */
export function weeklyReach(daily: readonly DailyPoint[]): ReportWeek[] {
  const weeks: ReportWeek[] = [];
  for (let start = 0; start < daily.length; start += 7) {
    const block = daily.slice(start, start + 7);
    const first = block[0];
    const last = block[block.length - 1];
    if (first === undefined || last === undefined) {
      continue;
    }
    const followers = block.map((point) => point.followers).filter((value) => value !== null);
    weeks.push({
      label: `${dayMonth(first.date)} a ${dayMonth(last.date)}`,
      reach: sumOrNull(block.map((point) => point.reach)),
      followersEnd: followers.length === 0 ? null : (followers[followers.length - 1] ?? null),
    });
  }
  return weeks;
}

/**
 * Situação de envio na lista (METRICAS-138, METRICAS-281): " · enviado por e-mail" quando o
 * arquivo atual é o que foi enviado; regerado depois do envio, diz isso — no Laravel a linha
 * continuava "enviado por e-mail" com outro PDF.
 */
export function reportSentNote(sentAt: Date | null, generatedAt: Date): string {
  if (sentAt === null) {
    return '';
  }
  return sentAt.getTime() >= generatedAt.getTime()
    ? ' · enviado por e-mail'
    : ' · regerado depois do envio por e-mail';
}

/** Primeiro dia ('AAAA-MM-DD') do mês e o último, para `period_start`/`period_end`. */
export function reportPeriodOf(month: string): { periodStart: string; periodEnd: string } {
  const next = addMonths(month, 1);
  return { periodStart: `${month}-01`, periodEnd: addUtcDays(`${next}-01`, -1) };
}

/** Tempo para um pedido pendente que nunca começou virar falho (fila parada, job perdido). */
export const REPORT_QUEUED_STALE_MS = 30 * 60_000;
/** Tempo para um pedido que começou e não terminou virar falho (worker morto no meio). */
export const REPORT_RUNNING_STALE_MS = 5 * 60_000;

/** O pedido pendente ficou velho demais: a geração foi interrompida. */
export function isStaleReportRequest(
  request: { createdAt: Date; startedAt: Date | null },
  now: Date,
): boolean {
  return request.startedAt === null
    ? now.getTime() - request.createdAt.getTime() > REPORT_QUEUED_STALE_MS
    : now.getTime() - request.startedAt.getTime() > REPORT_RUNNING_STALE_MS;
}

/** Falhas antigas deixam de aparecer na lista depois disto. */
export const REPORT_FAILURE_VISIBLE_MS = 7 * 24 * 3600_000;

/** Quantos relatórios a lista mostra (METRICAS-066). */
export const REPORT_LIST_LIMIT = 12;

export const REPORT_MESSAGES = Object.freeze({
  sectionTitle: 'Relatórios em PDF',
  monthLabel: 'Mês do PDF',
  generate: 'Gerar PDF',
  generatePending: 'Pedindo…',
  download: 'Baixar PDF',
  generating: 'Gerando…',
  emptyTitle: 'Nenhum relatório gerado ainda',
  emptyAgency:
    'Escolha o mês acima e clique em "Gerar PDF". No dia 1 de cada mês o sistema gera e envia sozinho.',
  emptyPortal: 'O relatório do mês chega por e-mail no dia 1 e fica guardado aqui.',
  /** Quem não recebe o e-mail (o visualizador do cliente): nada de prometer e-mail. */
  emptyPortalNoEmail: 'O relatório do mês fica guardado aqui a partir do dia 1.',
  monthRequired: 'Escolha o mês do PDF na lista.',
  monthInvalid: 'Esse mês não é válido. Escolha um mês da lista e tente de novo.',
  futureMonth: 'Esse mês ainda não começou. Escolha o mês atual ou um anterior.',
  generateFailed:
    'Não foi possível gerar o PDF agora. Tente de novo; se persistir, fale com o suporte.',
  interrupted:
    'A geração deste PDF foi interrompida. Clique em "Gerar PDF" de novo; se persistir, fale com o suporte.',
  clientArchived:
    'O cliente foi arquivado durante a geração e o PDF não foi guardado. Reative o cliente para gerar de novo.',
  fileMissing: 'O arquivo deste relatório não está mais no servidor. Gere-o de novo.',
  /** No portal, sem o "Gere-o de novo" (quem é do cliente não gera). */
  fileMissingPortal: 'O arquivo deste relatório não está mais no servidor.',
  fileMissingTodo: 'Volte a Relatórios e gere o PDF deste mês de novo.',
  fileMissingTodoPortal:
    'Peça à agência para gerar o PDF deste mês de novo; ele volta a aparecer em Relatórios.',
  listUpdateLost:
    'Não deu para atualizar a lista agora (sem conexão?). Recarregue a página para ver se o PDF já ficou pronto.',
  listUpdateStopped:
    'A lista parou de se atualizar depois de várias tentativas sem resposta. Recarregue a página para ver se o PDF já ficou pronto.',
  listSessionExpired:
    'Sua sessão expirou e a lista parou de se atualizar. Entre de novo para ver se o PDF ficou pronto.',
  listUnavailable:
    'A lista parou de se atualizar: este cliente não está mais disponível para você (acesso removido ou cliente arquivado). Recarregue a página.',
  generated: (label: string, size: string) => `Relatório de ${label} gerado (${size}).`,
  queued: (label: string) =>
    `Gerando o PDF de ${label}. Ele aparece na lista em instantes; você pode continuar usando a página.`,
  alreadyPending: (label: string) =>
    `O PDF de ${label} já está sendo gerado. Ele aparece na lista assim que ficar pronto.`,
  failedFor: (label: string) =>
    `Não foi possível gerar o PDF de ${label}. Tente de novo; se persistir, fale com o suporte.`,
  rateLimited: (wait: string) =>
    `Muitos PDFs pedidos em pouco tempo. Aguarde ${wait} e tente de novo.`,
  generatedAt: (when: string) => `gerado ${when}`,
});

/** "indisponível" para número ausente (o mesmo texto do painel). */
export const REPORT_UNAVAILABLE = METRIC_UNAVAILABLE;

/**
 * A conferência da lista enquanto um PDF é gerado (a seção da agência): a cada 2 s; depois de 3
 * falhas seguidas, a cada 10 s com o aviso de sem conexão; depois de 20 falhas seguidas (uns 3 min)
 * ela para com o aviso de recarregar. Resposta que não melhora tentando de novo para na hora:
 * sessão expirada (401) ou cliente fora do alcance (403, ou 404 do cliente arquivado).
 */
export const REPORT_POLL = Object.freeze({
  intervalMs: 2_000,
  backoffMs: 10_000,
  backoffAfter: 3,
  maxFailures: 20,
});

export type ReportPollFailureStep =
  | { stop: true; notice: string }
  | { stop: false; delayMs: number; notice: string | null };

/**
 * O que fazer depois de uma conferência que falhou: `status` é o HTTP da resposta (`null` sem
 * resposta: rede, JSON inválido) e `failures`, as falhas seguidas contando esta.
 */
export function reportPollAfterFailure(
  status: number | null,
  failures: number,
): ReportPollFailureStep {
  if (status === 401) {
    return { stop: true, notice: REPORT_MESSAGES.listSessionExpired };
  }
  if (status === 403 || status === 404) {
    return { stop: true, notice: REPORT_MESSAGES.listUnavailable };
  }
  if (failures >= REPORT_POLL.maxFailures) {
    return { stop: true, notice: REPORT_MESSAGES.listUpdateStopped };
  }
  return {
    stop: false,
    delayMs: failures >= REPORT_POLL.backoffAfter ? REPORT_POLL.backoffMs : REPORT_POLL.intervalMs,
    notice: failures === REPORT_POLL.backoffAfter ? REPORT_MESSAGES.listUpdateLost : null,
  };
}
