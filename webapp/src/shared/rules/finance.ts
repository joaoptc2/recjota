import type { FinanceAccountKind } from '../enums/finance-account-kind';
import type { FinanceCategoryKind } from '../enums/finance-category-kind';
import type { FinanceDirection } from '../enums/finance-direction';
import { FinanceEntryStatus } from '../enums/finance-entry-status';
import { FinanceRecurrenceStatus } from '../enums/finance-recurrence-status';
import { FinanceTaxRegime } from '../enums/finance-tax-regime';
import { AGENCY_TIMEZONE, addCalendarDays, agencyToday, endOfAgencyDay } from './agency-time';
import { formatBrl, splitWithDownPayment } from './money';
import { dueReminderStage, type ReminderStage } from './reminders';
import { whatsAppUrl } from './whatsapp';

/**
 * Regras puras do financeiro (ESPEC-FASES-2-4, Parte H §3 a §6; passo F4-1). Código puro
 * (servidor e navegador): limites, categorias, competência e vencimentos (fee, parcelas, cartão),
 * situação mostrada, recebimento, estorno, cancelamento, link de cobrança, régua de lembretes,
 * boleto, WhatsApp e os textos (`FINANCE_MESSAGES`).
 *
 * Datas de calendário são `AAAA-MM-DD` (a coluna `date` do banco) no calendário de Recife:
 * "hoje" é sempre `agencyToday(now)` (A.8). Competência é sempre o dia 1 do mês. Dinheiro em
 * centavos (A.9).
 */

// ---------------------------------------------------------------------------
// Limites (H.3.2 e H.2)

export const FINANCE_LIMITS = Object.freeze({
  /** Teto por título: R$ 9.999.999,99 (CHECK `finance_entries_amount_range_check`). */
  amountMaxCents: 999_999_999,
  /** Parcelamento: 1 a 36. */
  installmentsMax: 36,
  descriptionMax: 140,
  /** Observação interna (nunca no portal nem no link). */
  notesMax: 2000,
  jobLabelMax: 80,
  counterpartyNameMax: 120,
  accountNameMax: 60,
  bankNameMax: 60,
  categoryNameMax: 60,
  paymentNoteMax: 500,
  reasonMin: 3,
  reasonMax: 300,
  collectionMessageMax: 500,
  payerMessageMax: 500,
  invoiceNumberMax: 30,
  invoiceAccessKeyMax: 60,
  invoiceTaxesNoteMax: 300,
  invoiceEntriesMax: 100,
  contactNameMax: 120,
  contactEmailMax: 254,
  /** Fee: dia 1 a 31 (31 = último dia), 0 a 6 meses à frente (padrão 2). */
  dueDayMax: 31,
  monthsAheadMax: 6,
  monthsAheadDefault: 2,
  /** Imposto: o DAS vence no dia 20 por padrão. */
  dasDueDayDefault: 20,
  /** Simulação "e se {cliente} atrasar N dias": 0 a 90. */
  delaySimulationMaxDays: 90,
  /** Link de cobrança vale até `max(vencimento, hoje) + 60 dias`. */
  chargeLinkExtraDays: 60,
  /** "Já paguei" pausa a régua até hoje + 3 dias. */
  payerSnoozeDays: 3,
  /** Exportação: período de até 5 anos. */
  exportMaxDays: 366 * 5,
  /** Aviso de reajuste e de fim do fee: 30 dias antes. */
  recurrenceAlertDays: 30,
});

// ---------------------------------------------------------------------------
// Datas de calendário e competência

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH = /^(\d{4})-(\d{2})$/;

/** Data `AAAA-MM-DD` que existe no calendário (de 2000 a 9999). */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const match = DATE.exec(value);
  if (match === null) {
    return false;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 2000 || month < 1 || month > 12 || day < 1) {
    return false;
  }
  return day <= daysInMonth(year, month);
}

function assertDate(value: string): [number, number, number] {
  if (!isCalendarDate(value)) {
    throw new RangeError(`"${value}" não é uma data AAAA-MM-DD válida.`);
  }
  return [Number(value.slice(0, 4)), Number(value.slice(5, 7)), Number(value.slice(8, 10))];
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function dateOf(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

/** Dias do mês (fevereiro bissexto incluso). */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Competência (dia 1) do mês da data: "2027-01-10" → "2027-01-01". */
export function monthOf(date: string): string {
  const [year, month] = assertDate(date);
  return dateOf(year, month, 1);
}

/** É o dia 1 do mês (a forma da competência)? */
export function isFirstOfMonth(date: string): boolean {
  return isCalendarDate(date) && date.endsWith('-01');
}

/** "2027-01" (o `<input type="month">`) → "2027-01-01"; outra forma → `null`. */
export function competenceFromMonthInput(value: string): string | null {
  const match = MONTH.exec(value.trim());
  if (match === null) {
    return null;
  }
  const date = `${match[1]}-${match[2]}-01`;
  return isCalendarDate(date) ? date : null;
}

/** Soma meses a uma competência (dia 1): "2027-11-01" + 3 → "2028-02-01". */
export function addMonthsToCompetence(competence: string, months: number): string {
  const [year, month] = assertDate(competence);
  const index = year * 12 + (month - 1) + months;
  return dateOf(Math.floor(index / 12), (index % 12) + 1, 1);
}

/** Último dia do mês da data: "2028-02-10" → "2028-02-29". */
export function lastDayOfMonthOf(date: string): string {
  const [year, month] = assertDate(date);
  return dateOf(year, month, daysInMonth(year, month));
}

/** O dia `day` (1 a 31) do mês da data, preso ao último dia do mês (31 em fevereiro = 28/29). */
export function dayInMonthOf(date: string, day: number): string {
  const [year, month] = assertDate(date);
  if (!Number.isSafeInteger(day) || day < 1 || day > 31) {
    throw new RangeError(`"${String(day)}" não é um dia do mês (1 a 31).`);
  }
  return dateOf(year, month, Math.min(day, daysInMonth(year, month)));
}

/** Dias de calendário de `from` até `to` (negativo se `to` vem antes). */
export function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = assertDate(from);
  const [ty, tm, td] = assertDate(to);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

/** A maior de duas datas `AAAA-MM-DD`. */
export function maxDate(a: string, b: string): string {
  return a >= b ? a : b;
}

/** A menor de duas datas `AAAA-MM-DD`. */
export function minDate(a: string, b: string): string {
  return a <= b ? a : b;
}

/** Segunda-feira da semana da data (a semana do financeiro vai de segunda a domingo). */
export function weekStartOf(date: string): string {
  const [year, month, day] = assertDate(date);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay(); // 0 = domingo
  return addCalendarDays(date, weekday === 0 ? -6 : 1 - weekday);
}

/** Domingo da semana da data ("A receber até domingo"). */
export function weekEndOf(date: string): string {
  return addCalendarDays(weekStartOf(date), 6);
}

// ---------------------------------------------------------------------------
// Categorias (H.3.2)

/** Tipos de categoria aceitos em cada direção. */
const KINDS_BY_DIRECTION: Readonly<Record<FinanceDirection, readonly FinanceCategoryKind[]>> =
  Object.freeze({
    receivable: Object.freeze<FinanceCategoryKind[]>(['income', 'owner_contribution']),
    payable: Object.freeze<FinanceCategoryKind[]>([
      'expense',
      'tax',
      'owner_draw',
      'income_refund',
    ]),
  });

/** A categoria deste tipo pode ir num título desta direção? */
export function categoryAllowedFor(
  direction: FinanceDirection,
  kind: FinanceCategoryKind,
): boolean {
  return KINDS_BY_DIRECTION[direction].includes(kind);
}

/** Os tipos de categoria de uma direção (para o seletor do formulário). */
export function categoryKindsFor(direction: FinanceDirection): readonly FinanceCategoryKind[] {
  return KINDS_BY_DIRECTION[direction];
}

export interface DefaultFinanceCategory {
  systemKey: string;
  kind: FinanceCategoryKind;
  name: string;
}

/**
 * Categorias-modelo para foto, vídeo e social (H.3.2), criadas por `ensureFinanceDefaults(tx)`
 * (`INSERT … ON CONFLICT (system_key) DO NOTHING`, F4-3). Categoria de sistema só renomeia.
 * "Pró-labore" e "Distribuição de lucros" são retirada dos sócios, nunca despesa.
 */
export const FINANCE_DEFAULT_CATEGORIES: readonly DefaultFinanceCategory[] = Object.freeze([
  { systemKey: 'fee_mensal', kind: 'income', name: 'Fee mensal' },
  { systemKey: 'producao_foto', kind: 'income', name: 'Produção de fotos' },
  { systemKey: 'producao_video', kind: 'income', name: 'Produção de vídeo' },
  { systemKey: 'projeto', kind: 'income', name: 'Projeto' },
  { systemKey: 'outras_receitas', kind: 'income', name: 'Outras receitas' },
  { systemKey: 'devolucao_cliente', kind: 'income_refund', name: 'Devolução a cliente' },
  { systemKey: 'freelancer', kind: 'expense', name: 'Freelancer' },
  { systemKey: 'locacao_equipamento', kind: 'expense', name: 'Locação de equipamento' },
  { systemKey: 'deslocamento', kind: 'expense', name: 'Deslocamento' },
  { systemKey: 'musica_banco_imagens', kind: 'expense', name: 'Música e banco de imagens' },
  { systemKey: 'ferramentas', kind: 'expense', name: 'Ferramentas e assinaturas' },
  { systemKey: 'escritorio', kind: 'expense', name: 'Escritório' },
  { systemKey: 'contabilidade', kind: 'expense', name: 'Contabilidade' },
  { systemKey: 'tarifas_bancarias', kind: 'expense', name: 'Tarifas bancárias' },
  { systemKey: 'folha', kind: 'expense', name: 'Folha de pagamento' },
  { systemKey: 'impostos_das', kind: 'tax', name: 'Impostos (DAS)' },
  { systemKey: 'pro_labore', kind: 'owner_draw', name: 'Pró-labore' },
  { systemKey: 'distribuicao_lucros', kind: 'owner_draw', name: 'Distribuição de lucros' },
  { systemKey: 'aporte_socios', kind: 'owner_contribution', name: 'Aporte dos sócios' },
  // ESPEC-FASE-5, G.4 (trilha G2): a cobrança das fotos extras da galeria nasce com esta categoria.
  { systemKey: 'fotos_extras', kind: 'income', name: 'Fotos extras' },
]);

/** A categoria da cobrança das fotos extras de uma galeria (ESPEC-FASE-5, G.4). */
export const GALLERY_EXTRAS_CATEGORY_SYSTEM_KEY = 'fotos_extras';

/** A categoria do fee mensal (o fee de um orçamento aceito nasce com ela, F4-8). */
export const FEE_CATEGORY_SYSTEM_KEY = 'fee_mensal';

/** Nome do tipo no meio da frase ("de despesa", "de receita"). */
const KIND_PHRASE: Readonly<Record<FinanceCategoryKind, string>> = Object.freeze({
  income: 'de receita',
  income_refund: 'de devolução a cliente',
  expense: 'de despesa',
  tax: 'de imposto',
  owner_draw: 'de retirada dos sócios',
  owner_contribution: 'de aporte dos sócios',
});

/**
 * "A categoria "Freelancer" é de despesa e não pode ser usada num a receber. Escolha uma
 * categoria de receita." (H.2.2-C)
 */
export function categoryMismatchMessage(
  categoryName: string,
  kind: FinanceCategoryKind,
  direction: FinanceDirection,
): string {
  const where = direction === 'receivable' ? 'num a receber' : 'num a pagar';
  const choose =
    direction === 'receivable'
      ? 'Escolha uma categoria de receita.'
      : 'Escolha uma categoria de despesa, imposto, retirada ou devolução.';
  return `A categoria "${categoryName}" é ${KIND_PHRASE[kind]} e não pode ser usada ${where}. ${choose}`;
}

// ---------------------------------------------------------------------------
// Vencimentos: fee, parcelas e cartão

/**
 * Vencimento da parcela do fee (F-D16): o dia `dueDay` do mês da competência (offset 0, "vence
 * no mês do serviço") ou do mês seguinte (offset 1); 29 a 31 nos meses mais curtos = último dia
 * do mês. Sem ajuste de fim de semana (F-D22: Pix 24/7).
 */
export function recurrenceDueDate(
  competence: string,
  dueDay: number,
  dueMonthOffset: number,
): string {
  if (dueMonthOffset !== 0 && dueMonthOffset !== 1) {
    throw new RangeError(`"${String(dueMonthOffset)}" não é um deslocamento de mês (0 ou 1).`);
  }
  return dayInMonthOf(addMonthsToCompetence(monthOf(competence), dueMonthOffset), dueDay);
}

/** A forma de dividir as parcelas de um lançamento (H.2.2-C, "Intervalo"). */
export const FINANCE_INSTALLMENT_INTERVALS = Object.freeze([
  'monthly',
  'every_15_days',
  'weekly',
] as const);
export type FinanceInstallmentInterval = (typeof FINANCE_INSTALLMENT_INTERVALS)[number];

export const FINANCE_INSTALLMENT_INTERVAL_LABELS: Readonly<
  Record<FinanceInstallmentInterval, string>
> = Object.freeze({
  monthly: 'Todo mês',
  every_15_days: 'A cada 15 dias',
  weekly: 'Toda semana',
});

/**
 * Vencimentos das parcelas a partir do 1º: todo mês no mesmo dia do 1º (31 vira o último dia nos
 * meses curtos e volta a 31 nos longos), a cada 15 dias ou toda semana.
 */
export function installmentDueDates(
  firstDueOn: string,
  count: number,
  interval: FinanceInstallmentInterval = 'monthly',
): string[] {
  const [, , firstDay] = assertDate(firstDueOn);
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new RangeError(`"${String(count)}" não é uma quantidade de parcelas.`);
  }
  return Array.from({ length: count }, (_, index) => {
    switch (interval) {
      case 'every_15_days':
        return addCalendarDays(firstDueOn, 15 * index);
      case 'weekly':
        return addCalendarDays(firstDueOn, 7 * index);
      default:
        return dayInMonthOf(addMonthsToCompetence(monthOf(firstDueOn), index), firstDay);
    }
  });
}

/**
 * Vencimento de uma despesa no cartão (F-D14): a compra até o dia do fechamento (inclusive) entra
 * na fatura que fecha naquele mês; depois dele, na do mês seguinte. A fatura vence no `dueDay`
 * do mesmo mês do fechamento quando ele vem depois do fechamento, senão no mês seguinte. Dias
 * além do fim do mês caem no último dia.
 */
export function cardDueDate(spentOn: string, closingDay: number, dueDay: number): string {
  const closingThisMonth = dayInMonthOf(spentOn, closingDay);
  const closingMonth =
    spentOn <= closingThisMonth ? monthOf(spentOn) : addMonthsToCompetence(monthOf(spentOn), 1);
  const dueMonth = dueDay > closingDay ? closingMonth : addMonthsToCompetence(closingMonth, 1);
  return dayInMonthOf(dueMonth, dueDay);
}

// ---------------------------------------------------------------------------
// Fee mensal: valor vigente, meses a gerar, reajuste e avisos

export interface RecurrenceAmount {
  /** Dia 1 do mês a partir do qual o valor vale. */
  validFrom: string;
  amountCents: number;
}

/**
 * O valor do fee numa competência: o da linha com o maior `validFrom` ≤ competência (H.3.2);
 * antes da primeira linha, `null`.
 */
export function amountFor(amounts: readonly RecurrenceAmount[], competence: string): number | null {
  let best: RecurrenceAmount | null = null;
  for (const amount of amounts) {
    if (amount.validFrom <= competence && (best === null || amount.validFrom > best.validFrom)) {
      best = amount;
    }
  }
  return best === null ? null : best.amountCents;
}

export interface RecurrenceWindowInput {
  status: FinanceRecurrenceStatus;
  /** Cursor: a próxima competência ainda não gerada (dia 1). */
  nextCompetence: string;
  /** Última competência (dia 1) ou sem fim. */
  endsOn: string | null;
  monthsAhead: number;
  today: string;
}

/**
 * As competências que a rotina gera agora (H.5): do cursor até `min(mês de hoje + meses à
 * frente, último mês)`, só com o fee ativo. A mesma função monta a prévia do formulário.
 */
export function recurrenceCompetencesDue(input: RecurrenceWindowInput): string[] {
  if (!FinanceRecurrenceStatus.generates(input.status)) {
    return [];
  }
  const horizon = addMonthsToCompetence(monthOf(input.today), input.monthsAhead);
  const limit = input.endsOn === null ? horizon : minDate(input.endsOn, horizon);
  const result: string[] = [];
  for (
    let competence = monthOf(input.nextCompetence);
    competence <= limit;
    competence = addMonthsToCompetence(competence, 1)
  ) {
    result.push(competence);
  }
  return result;
}

/** Ao retomar um fee pausado, o cursor pula para o mês atual: pausa não gera retroativo. */
export function resumedNextCompetence(nextCompetence: string, today: string): string {
  return maxDate(monthOf(nextCompetence), monthOf(today));
}

/**
 * Valor reajustado por percentual (pontos-base, > 0), meio para cima: R$ 3.000,00 com 4,62% =
 * R$ 3.138,60. Reajuste para baixo entra como valor novo, não como percentual.
 */
export function adjustedAmount(amountCents: number, percentBps: number): number {
  if (!Number.isSafeInteger(percentBps) || percentBps <= 0) {
    throw new RangeError(`"${String(percentBps)}" não é um reajuste em pontos-base (> 0).`);
  }
  const scaled = BigInt(amountCents) * BigInt(percentBps);
  const increase = Number((scaled * 2n + 10_000n) / 20_000n);
  const result = amountCents + increase;
  if (!Number.isSafeInteger(result)) {
    throw new RangeError('O valor reajustado passou do maior inteiro seguro.');
  }
  return result;
}

/**
 * A próxima competência de reajuste: o mês `adjustmentMonth` (1 a 12) depois do mês de início
 * do fee e a partir do mês de hoje (um fee que começa em março com reajuste em março reajusta no
 * março seguinte).
 */
export function nextAdjustmentCompetence(input: {
  adjustmentMonth: number;
  startsOn: string;
  today: string;
}): string {
  const { adjustmentMonth } = input;
  if (!Number.isSafeInteger(adjustmentMonth) || adjustmentMonth < 1 || adjustmentMonth > 12) {
    throw new RangeError(`"${String(adjustmentMonth)}" não é um mês (1 a 12).`);
  }
  const floor = maxDate(addMonthsToCompetence(monthOf(input.startsOn), 1), monthOf(input.today));
  const year = Number(floor.slice(0, 4));
  const candidate = dateOf(year, adjustmentMonth, 1);
  return candidate >= floor ? candidate : dateOf(year + 1, adjustmentMonth, 1);
}

export interface RecurrenceAlertInput {
  status: FinanceRecurrenceStatus;
  startsOn: string;
  endsOn: string | null;
  adjustmentMonth: number | null;
  /** `none` não avisa reajuste. */
  hasAdjustmentIndex: boolean;
  adjustmentAlertedFor: string | null;
  endAlertedFor: string | null;
  today: string;
}

/**
 * Os avisos do fee que a rotina diária manda hoje (H.8, passo 3): reajuste e fim, cada um 30 dias
 * antes e uma vez só por competência (a rotina reivindica com `UPDATE … IS DISTINCT FROM …`).
 * Fee encerrado não avisa; reajuste depois do último mês também não.
 */
export function recurrenceAlertsDue(input: RecurrenceAlertInput): {
  adjustment: string | null;
  end: string | null;
} {
  if (input.status === 'ended') {
    return { adjustment: null, end: null };
  }
  let adjustment: string | null = null;
  if (input.hasAdjustmentIndex && input.adjustmentMonth !== null) {
    const competence = nextAdjustmentCompetence({
      adjustmentMonth: input.adjustmentMonth,
      startsOn: input.startsOn,
      today: input.today,
    });
    const inWindow =
      input.today >= addCalendarDays(competence, -FINANCE_LIMITS.recurrenceAlertDays) &&
      (input.endsOn === null || competence <= input.endsOn);
    if (inWindow && input.adjustmentAlertedFor !== competence) {
      adjustment = competence;
    }
  }
  let end: string | null = null;
  if (
    input.endsOn !== null &&
    input.today >= addCalendarDays(input.endsOn, -FINANCE_LIMITS.recurrenceAlertDays) &&
    input.today <= lastDayOfMonthOf(input.endsOn) &&
    input.endAlertedFor !== input.endsOn
  ) {
    end = input.endsOn;
  }
  return { adjustment, end };
}

// ---------------------------------------------------------------------------
// Situação do título

/** Situação gravada depois de um recebimento ou estorno (`paid_cents` contra `amount_cents`). */
export function statusForPaidAmount(amountCents: number, paidCents: number): 'open' | 'paid' {
  return paidCents >= amountCents ? 'paid' : 'open';
}

/** Situação mostrada (H.3.1), calculada e nunca gravada. */
export const FINANCE_DISPLAY_STATUSES = Object.freeze([
  'canceled',
  'paid',
  'overdue_partial',
  'overdue',
  'partial',
  'open',
] as const);
export type FinanceDisplayStatus = (typeof FINANCE_DISPLAY_STATUSES)[number];

export const FINANCE_DISPLAY_STATUS_LABELS: Readonly<Record<FinanceDisplayStatus, string>> =
  Object.freeze({
    canceled: 'Cancelado',
    paid: 'Pago',
    overdue_partial: 'Vencido · pago em parte',
    overdue: 'Vencido',
    partial: 'Pago em parte',
    open: 'Em aberto',
  });

/**
 * Cancelado; Pago; Vencido (vencimento antes de hoje; "Vencido · pago em parte" com algo já
 * recebido); Pago em parte; Em aberto. O dia do vencimento ainda não é atraso.
 */
export function displayStatus(
  entry: { status: FinanceEntryStatus; dueOn: string; paidCents: number },
  today: string,
): FinanceDisplayStatus {
  if (entry.status === 'canceled') {
    return 'canceled';
  }
  if (entry.status === 'paid') {
    return 'paid';
  }
  if (entry.dueOn < today) {
    return entry.paidCents > 0 ? 'overdue_partial' : 'overdue';
  }
  return entry.paidCents > 0 ? 'partial' : 'open';
}

/** Dias de atraso (0 até o dia do vencimento). */
export function daysOverdue(dueOn: string, today: string): number {
  return Math.max(0, daysBetween(dueOn, today));
}

/** Saldo em aberto do título (o valor do Pix e do link); pago ou cancelado → `null`. */
export function collectibleBalance(entry: {
  status: FinanceEntryStatus;
  amountCents: number;
  paidCents: number;
}): number | null {
  if (!FinanceEntryStatus.isCollectible(entry.status)) {
    return null;
  }
  const balance = entry.amountCents - entry.paidCents;
  return balance > 0 ? balance : null;
}

// ---------------------------------------------------------------------------
// Parcelamento (H.2.2-C)

/**
 * O que impede o parcelamento, ou `null`: de 1 a 36 parcelas; sinal de 100% só com uma parcela;
 * nenhuma parcela zerada (o valor tem de dar pelo menos R$ 0,01 em cada uma).
 */
export function installmentPlanProblem(
  totalCents: number,
  count: number,
  downPaymentBps: number,
): string | null {
  if (!Number.isSafeInteger(count) || count < 1 || count > FINANCE_LIMITS.installmentsMax) {
    return FINANCE_MESSAGES.installmentsRange;
  }
  if (count > 1 && downPaymentBps >= 10_000) {
    return FINANCE_MESSAGES.downPaymentFull;
  }
  if (splitWithDownPayment(totalCents, count, downPaymentBps).some((part) => part <= 0)) {
    return FINANCE_MESSAGES.installmentsTooSmall(count);
  }
  return null;
}

export interface InstallmentPreview {
  number: number;
  count: number;
  amountCents: number;
  dueOn: string;
  /** A primeira parcela com sinal. */
  isDownPayment: boolean;
}

/** As parcelas que o "Criar N parcelas" vai gravar (a prévia é a mesma conta do caso de uso). */
export function installmentPlan(input: {
  totalCents: number;
  count: number;
  downPaymentBps: number;
  firstDueOn: string;
  interval: FinanceInstallmentInterval;
}): InstallmentPreview[] {
  const amounts = splitWithDownPayment(input.totalCents, input.count, input.downPaymentBps);
  const dates = installmentDueDates(input.firstDueOn, input.count, input.interval);
  return amounts.map((amountCents, index) => ({
    number: index + 1,
    count: input.count,
    amountCents,
    dueOn: dates[index] as string,
    isDownPayment: index === 0 && input.count > 1 && input.downPaymentBps > 0,
  }));
}

// ---------------------------------------------------------------------------
// Recebimento, estorno, cancelamento e edição (H.5)

export interface PaymentPlanInput {
  status: FinanceEntryStatus;
  amountCents: number;
  paidCents: number;
  /** O que entrou na conta (> 0). */
  cashCents: number;
  /** Juros e multa (≥ 0). */
  chargesCents: number;
  /** Desconto (≥ 0). */
  discountCents: number;
  paidOn: string;
  today: string;
}

export type PaymentPlanProblem =
  | 'canceled'
  | 'already_paid'
  | 'cash_not_positive'
  | 'nothing_abated'
  | 'above_balance'
  | 'future_date';

export type PaymentPlan =
  | {
      ok: true;
      principalCents: number;
      newPaidCents: number;
      newStatus: 'open' | 'paid';
      remainingCents: number;
    }
  | { ok: false; problem: PaymentPlanProblem; message: string };

/**
 * O recebimento (H.5): `principal = recebido − juros + desconto`, que abate do título; o principal
 * não passa do saldo em aberto; a data do crédito não é depois de hoje. Título cancelado devolve o
 * problema `canceled` — a mensagem com a data e quem cancelou é do caso de uso
 * (`FINANCE_MESSAGES.canceledEntry`).
 */
export function planPayment(input: PaymentPlanInput): PaymentPlan {
  const balance = input.amountCents - input.paidCents;
  if (input.status === 'canceled') {
    return { ok: false, problem: 'canceled', message: FINANCE_MESSAGES.canceledEntryShort };
  }
  if (input.status === 'paid' || balance <= 0) {
    return { ok: false, problem: 'already_paid', message: FINANCE_MESSAGES.alreadyPaid };
  }
  if (input.cashCents <= 0) {
    return { ok: false, problem: 'cash_not_positive', message: FINANCE_MESSAGES.cashRequired };
  }
  const principal = input.cashCents - input.chargesCents + input.discountCents;
  if (principal <= 0) {
    return { ok: false, problem: 'nothing_abated', message: FINANCE_MESSAGES.nothingAbated };
  }
  if (principal > balance) {
    return {
      ok: false,
      problem: 'above_balance',
      message: FINANCE_MESSAGES.aboveBalance(principal, balance),
    };
  }
  if (input.paidOn > input.today) {
    return { ok: false, problem: 'future_date', message: FINANCE_MESSAGES.futurePaymentDate };
  }
  const newPaidCents = input.paidCents + principal;
  return {
    ok: true,
    principalCents: principal,
    newPaidCents,
    newStatus: statusForPaidAmount(input.amountCents, newPaidCents),
    remainingCents: input.amountCents - newPaidCents,
  };
}

/** O estorno (H.5): devolve o principal ao saldo; título pago volta a "Em aberto". */
export function planVoid(input: {
  status: FinanceEntryStatus;
  amountCents: number;
  paidCents: number;
  principalCents: number;
  alreadyVoided: boolean;
}):
  | { ok: true; newPaidCents: number; newStatus: FinanceEntryStatus }
  | { ok: false; message: string } {
  if (input.alreadyVoided) {
    return { ok: false, message: FINANCE_MESSAGES.alreadyVoided };
  }
  const newPaidCents = input.paidCents - input.principalCents;
  if (newPaidCents < 0) {
    throw new RangeError('O estorno passaria o recebido do título para negativo.');
  }
  return {
    ok: true,
    newPaidCents,
    newStatus: input.status === 'paid' ? 'open' : input.status,
  };
}

/** O cancelamento (H.3.1): pago recusa; com recebimento parcial, cancela o saldo. */
export function planCancel(input: {
  status: FinanceEntryStatus;
  amountCents: number;
  paidCents: number;
}): { ok: true; canceledBalanceCents: number; partial: boolean } | { ok: false; message: string } {
  if (input.status === 'paid') {
    return { ok: false, message: FINANCE_MESSAGES.paidCannotCancel };
  }
  if (input.status === 'canceled') {
    return { ok: false, message: FINANCE_MESSAGES.alreadyCanceled };
  }
  return {
    ok: true,
    canceledBalanceCents: input.amountCents - input.paidCents,
    partial: input.paidCents > 0,
  };
}

/** Valor novo de um título: só em aberto e acima do que já entrou (H.5). */
export function amountChangeProblem(input: {
  status: FinanceEntryStatus;
  paidCents: number;
  newAmountCents: number;
}): string | null {
  if (input.status !== 'open') {
    return FINANCE_MESSAGES.amountOnlyWhenOpen;
  }
  if (input.newAmountCents <= input.paidCents) {
    return FINANCE_MESSAGES.amountBelowPaid(input.paidCents);
  }
  return null;
}

/** Aviso (não bloqueia) quando a soma dos títulos cobertos difere do valor da nota (H.5). */
export function invoiceCoverageWarning(invoiceCents: number, entriesCents: number): string | null {
  return invoiceCents === entriesCents
    ? null
    : `A soma dos títulos (${formatBrl(entriesCents)}) é diferente do valor da nota (${formatBrl(invoiceCents)}). Confira antes de salvar; a nota fica registrada assim mesmo.`;
}

// ---------------------------------------------------------------------------
// Link de cobrança e régua de lembretes (H.8 e H.9)

/** Último dia em que o link de cobrança vale: `max(vencimento, hoje) + 60 dias`. */
export function chargeLinkExpiresOn(dueOn: string, today: string): string {
  return addCalendarDays(maxDate(dueOn, today), FINANCE_LIMITS.chargeLinkExtraDays);
}

/** O instante (fim do dia em Recife) em que o link de cobrança deixa de valer. */
export function chargeLinkExpiresAt(dueOn: string, now: Date): Date {
  return endOfAgencyDay(chargeLinkExpiresOn(dueOn, agencyToday(now)));
}

/** Até quando o "Já paguei" pausa a régua (inclusive): hoje + 3 dias. */
export function payerSnoozedUntil(today: string): string {
  return addCalendarDays(today, FINANCE_LIMITS.payerSnoozeDays);
}

/** Os lembretes estão pausados hoje? `snoozedUntil` é o último dia sem lembrete (inclusive). */
export function remindersSnoozed(snoozedUntil: string | null, today: string): boolean {
  return snoozedUntil !== null && today <= snoozedUntil;
}

/** A régua (F-D20): 3 dias antes, no dia, 3 e 10 dias depois. */
export const FINANCE_REMINDER_OFFSETS = Object.freeze([-3, 0, 3, 10] as const);
export type FinanceReminderOffset = (typeof FINANCE_REMINDER_OFFSETS)[number];
/** Às 09:10 de Recife (o agendador `lembrar-cobrancas` roda em `10 12 * * *` UTC). */
export const FINANCE_REMINDER_TIME = '09:10';
/** Atraso aceito: uma fila parada não manda lembrete velho nem dois de uma vez. */
export const FINANCE_REMINDER_CATCH_UP_DAYS = 2;

export const FINANCE_REMINDER_OFFSET_LABELS: Readonly<Record<FinanceReminderOffset, string>> =
  Object.freeze({
    [-3]: '3 dias antes',
    0: 'No dia',
    3: '3 dias depois',
    10: '10 dias depois',
  });

/** É um dos dias da régua? */
export function isFinanceReminderOffset(value: unknown): value is FinanceReminderOffset {
  return (FINANCE_REMINDER_OFFSETS as readonly unknown[]).includes(value);
}

/** Os dias ligados nas configurações, sem repetir e em ordem (os desconhecidos saem). */
export function normalizeReminderOffsets(offsets: readonly number[]): FinanceReminderOffset[] {
  return FINANCE_REMINDER_OFFSETS.filter((offset) => offsets.includes(offset));
}

/** Os estágios da régua para `dueReminderStage`, às 09:10. */
export function financeReminderStages(offsets: readonly number[]): ReminderStage[] {
  return normalizeReminderOffsets(offsets).map((offsetDays) => ({
    offsetDays,
    notBeforeLocal: FINANCE_REMINDER_TIME,
  }));
}

export interface DueFinanceReminder {
  /** O dia da régua (−3, 0, 3 ou 10). */
  offsetDays: FinanceReminderOffset;
  /** O vencimento a que o estágio se refere (entra na chave única do evento de cobrança). */
  stageDueOn: string;
}

/**
 * O lembrete devido agora para um título (A.11 e H.8), sobre `dueReminderStage`: estágios
 * contados do vencimento no calendário de Recife, a partir das 09:10, com 2 dias de atraso
 * aceito; o prazo é o fim do dia do vencimento (o lembrete "no dia" sai no próprio dia). Só o
 * estágio mais adiantado já começado sai; `sentOffsets` são os já reivindicados para este
 * vencimento (mudar o vencimento reabre a régua). `null` = nada a mandar.
 */
export function dueFinanceReminder(input: {
  now: Date;
  dueOn: string;
  offsets: readonly number[];
  sentOffsets: readonly number[];
}): DueFinanceReminder | null {
  const stages = financeReminderStages(input.offsets);
  if (stages.length === 0) {
    return null;
  }
  let currentStage = 0;
  stages.forEach((stage, index) => {
    if (input.sentOffsets.includes(stage.offsetDays)) {
      currentStage = index + 1;
    }
  });
  const stage = dueReminderStage({
    now: input.now,
    dueAt: endOfAgencyDay(input.dueOn),
    stages,
    currentStage,
    timeZone: AGENCY_TIMEZONE,
    catchUpDays: FINANCE_REMINDER_CATCH_UP_DAYS,
  });
  if (stage === null) {
    return null;
  }
  return {
    offsetDays: (stages[stage - 1] as ReminderStage).offsetDays as FinanceReminderOffset,
    stageDueOn: input.dueOn,
  };
}

export type FinanceReminderSkip =
  | 'not_receivable'
  | 'not_open'
  | 'client_inactive'
  | 'reminders_off'
  | 'no_email'
  | 'profile_off'
  | 'paused'
  | 'snoozed';

/**
 * Por que um título fica fora da régua hoje (H.8), ou `null`: só a receber em aberto, de cliente
 * ativo, com a régua ligada, perfil com e-mail e lembretes ligados, sem pausa no título e fora
 * da pausa por data.
 */
export function financeReminderSkip(input: {
  direction: FinanceDirection;
  status: FinanceEntryStatus;
  clientActive: boolean;
  remindersEnabled: boolean;
  contactEmail: string | null;
  profileRemindersEnabled: boolean;
  remindersPaused: boolean;
  snoozedUntil: string | null;
  today: string;
}): FinanceReminderSkip | null {
  if (input.direction !== 'receivable') return 'not_receivable';
  if (input.status !== 'open') return 'not_open';
  if (!input.clientActive) return 'client_inactive';
  if (!input.remindersEnabled) return 'reminders_off';
  if (input.contactEmail === null || input.contactEmail.trim() === '') return 'no_email';
  if (!input.profileRemindersEnabled) return 'profile_off';
  if (input.remindersPaused) return 'paused';
  if (remindersSnoozed(input.snoozedUntil, input.today)) return 'snoozed';
  return null;
}

// ---------------------------------------------------------------------------
// Boleto (H.9)

/** Linha digitável: só os dígitos; vale com 47 (boleto) ou 48 (arrecadação). */
export function normalizeBoletoLine(text: string): string {
  return text.replace(/\D+/g, '');
}

export function isValidBoletoLine(digits: string): boolean {
  return /^\d{47}$/.test(digits) || /^\d{48}$/.test(digits);
}

/** URL `https:` com host (só o boleto do banco, aberto em aba nova). */
export function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname !== '' && url.username === '';
  } catch {
    return false;
  }
}

/** O host mostrado no botão: "Abrir boleto (bb.com.br)" (sem o "www."). */
export function boletoHost(url: string): string {
  return new URL(url).hostname.replace(/^www\./, '');
}

// ---------------------------------------------------------------------------
// WhatsApp (A.10): o texto leva o link, nunca o código Pix (que vai separado)

export interface WhatsAppChargeInput {
  /** Primeiro nome do contato de cobrança (vazio = "Olá!"). */
  name: string | null;
  description: string;
  amountCents: number;
  dueOn: string;
  url: string;
  agencyName: string;
}

/** "10/01/2027" de uma data `AAAA-MM-DD`. */
export function formatCalendarDate(date: string): string {
  const [year, month, day] = assertDate(date);
  return `${pad2(day)}/${pad2(month)}/${year}`;
}

/**
 * "Olá, {nome}! Segue a cobrança {descrição} de {valor}, com vencimento em {data}. Pague pelo Pix
 * ou pelo boleto neste link: {link}. Qualquer dúvida, é só responder. — {agência}" (H.7).
 */
export function whatsAppChargeText(input: WhatsAppChargeInput): string {
  const name = (input.name ?? '').trim().split(/\s+/)[0] ?? '';
  const greeting = name === '' ? 'Olá!' : `Olá, ${name}!`;
  return (
    `${greeting} Segue a cobrança ${input.description.trim()} de ${formatBrl(input.amountCents)}, ` +
    `com vencimento em ${formatCalendarDate(input.dueOn)}. ` +
    `Pague pelo Pix ou pelo boleto neste link: ${input.url}. ` +
    `Qualquer dúvida, é só responder. — ${input.agencyName.trim()}`
  );
}

/** `https://wa.me/<telefone>?text=…` com o texto da cobrança. */
export function chargeWhatsAppUrl(phone: string | null, input: WhatsAppChargeInput): string {
  return whatsAppUrl(phone, whatsAppChargeText(input));
}

// ---------------------------------------------------------------------------
// Regime, imposto e primeira conta (ESPEC-FASE-5, D-D6 a D-D10; decisão 8 do dono, "Regime
// simples nacional, banco sicob")

/** O imposto da agência como as telas o leem: regime resolvido, alíquota opcional e dia. */
export interface FinanceTaxView {
  regime: FinanceTaxRegime;
  /** `null` = "não informada": a provisão do imposto fica "indisponível" (D-D7), nunca zero. */
  effectiveRateBps: number | null;
  dasDueDay: number;
}

/** "DAS" ou "Imposto": o nome do imposto no começo de uma frase ou numa coluna (D-D8). */
export function taxNameTitle(regime: FinanceTaxRegime): 'DAS' | 'Imposto' {
  return FinanceTaxRegime.taxName(regime) === 'DAS' ? 'DAS' : 'Imposto';
}

/**
 * A primeira conta sugerida (D-D10): só com a base **sem nenhuma conta**, nem arquivada. Nome, tipo
 * e banco vêm preenchidos e editáveis; agência e número da conta nunca (o sistema não inventa
 * dado bancário). Conta que já existe nunca muda. A cobrança Pix não muda (BR Code estático).
 */
export const FIRST_ACCOUNT_SUGGESTION = Object.freeze({
  name: 'Sicoob PJ',
  kind: 'bank' as FinanceAccountKind,
  bankName: 'Sicoob',
});

// ---------------------------------------------------------------------------
// Textos (H.2): o que aconteceu e o que fazer

export const FINANCE_MESSAGES = Object.freeze({
  // Formulários
  invalidChoice: 'Escolha uma das opções da lista.',
  invalidDate: 'Informe uma data válida, como 10/01/2027.',
  invalidMonth: 'Informe o mês, como jan/2027.',
  staleForm:
    'Esta página ficou desatualizada. Atualize a página para ver os dados de agora e tente de novo.',
  descriptionRequired: 'Escreva uma descrição, como "Gestão de redes — jan/2027".',
  descriptionTooLong: `Use até ${FINANCE_LIMITS.descriptionMax} caracteres na descrição.`,
  notesTooLong: `Use até ${FINANCE_LIMITS.notesMax} caracteres na observação.`,
  jobLabelTooLong: `Use até ${FINANCE_LIMITS.jobLabelMax} caracteres no rótulo do job.`,
  counterpartyTooLong: `Use até ${FINANCE_LIMITS.counterpartyNameMax} caracteres no nome.`,
  amountRequired: 'Informe o valor, como 1.500,00.',
  amountTooHigh: 'O valor passa do limite de R$ 9.999.999,99 por título. Confira os números.',
  amountZero: 'O valor precisa ser maior que zero.',
  clientRequired: 'Escolha o cliente. Todo a receber precisa de um cliente.',
  categoryRequired: 'Escolha a categoria.',
  accountRequired: 'Escolha a conta em que o dinheiro entrou ou saiu.',
  reasonRequired: `Escreva o motivo (de ${FINANCE_LIMITS.reasonMin} a ${FINANCE_LIMITS.reasonMax} caracteres). Ele fica no histórico.`,

  // Contas e categorias (H.2.1)
  accountSaved: 'Conta salva. O saldo de hoje já entra no fluxo de caixa.',
  accountNameRequired: 'Dê um nome à conta, como "Sicoob PJ".',
  accountNameTooLong: `Use até ${FINANCE_LIMITS.accountNameMax} caracteres no nome da conta.`,
  openingBalancePair:
    'Informe o saldo e a data dele juntos (ou deixe os dois em branco para informar depois).',
  cardDaysRequired: 'No cartão, informe o dia em que a fatura fecha e o dia em que ela vence.',
  dayRange: 'Escolha um dia de 1 a 31.',
  categoryNameRequired: 'Dê um nome à categoria.',
  categoryNameTooLong: `Use até ${FINANCE_LIMITS.categoryNameMax} caracteres no nome da categoria.`,
  systemCategoryOnlyRename: 'Esta categoria é do sistema: dá para mudar o nome, mas não arquivar.',

  // Pix, imposto e régua (H.2.1)
  pixSaved: 'Chave Pix salva. Mandamos um aviso por e-mail a todos os proprietários.',
  wrongPassword: 'Senha incorreta. Digite a senha que você usa para entrar.',
  passwordRequired: 'Digite sua senha para confirmar a troca da chave Pix.',
  // Exemplo neutro (D-D7): nunca a alíquota de uma faixa do Simples, para não parecer sugestão.
  taxRateInvalid:
    'Escreva a alíquota em %, com vírgula e até duas casas (como 12,34), ou deixe em branco até o contador informar.',
  taxHelp:
    'Serve só para estimar o imposto no fluxo de caixa. Não é o cálculo oficial: confirme com seu contador.',
  taxHelpSimples:
    'No Simples Nacional, a agência fica no Anexo III ou no V, conforme o Fator R. A alíquota efetiva é a que o contador calcula e pode mudar ao longo do ano. Serve só para estimar o DAS no fluxo de caixa; não é o cálculo oficial.',
  remindersNoneChosen: 'Escolha pelo menos um dia de lembrete ou desligue os lembretes.',

  // Lançamento e parcelas (H.2.2-C)
  installmentsRange: `Escolha de 1 a ${FINANCE_LIMITS.installmentsMax} parcelas.`,
  downPaymentFull:
    'Com sinal de 100%, não sobra nada para as outras parcelas. Diminua o sinal ou escolha 1 parcela.',
  installmentsTooSmall: (count: number) =>
    `O valor é pequeno demais para ${count} parcelas: cada uma precisa ter pelo menos R$ 0,01. Diminua o número de parcelas.`,
  installmentsCentsNote: 'A diferença de centavos fica nas primeiras parcelas.',
  boletoWithInstallments:
    'Com mais de uma parcela, cadastre o boleto em cada parcela depois de criar.',
  boletoUrlInvalid:
    'O link do boleto precisa começar com https:// e ser do site do banco. Copie o link direto do app ou do site do banco.',
  boletoLineInvalid:
    'A linha digitável tem 47 ou 48 números. Copie a linha direto do boleto e tente de novo.',
  competenceFirstDay: 'A competência é sempre um mês inteiro, como jan/2027.',

  // Recebimento (H.2.2-D)
  paymentRecorded: (cents: number) => `Recebimento de ${formatBrl(cents)} registrado. Título pago.`,
  partialPaymentRecorded: (cents: number, remaining: number) =>
    `Recebimento de ${formatBrl(cents)} registrado. Faltam ${formatBrl(remaining)}.`,
  noInvoiceYet: 'Registre a nota quando emitir no Emissor Nacional.',
  alreadyRecorded: 'Este recebimento já estava registrado.',
  paymentConflict: (paid: number, amount: number) =>
    `Este título mudou enquanto você registrava (agora: ${formatBrl(paid)} de ${formatBrl(amount)} recebidos). Confira antes de registrar de novo.`,
  aboveBalance: (principal: number, balance: number) =>
    `O valor abatido (${formatBrl(principal)}) passa do saldo em aberto (${formatBrl(balance)}). Confira o valor ou lance a diferença em "Juros e multa".`,
  futurePaymentDate:
    'A data do crédito não pode ser depois de hoje. Registre no dia em que o dinheiro entrou.',
  canceledEntry: (date: string, who: string) =>
    `Este título foi cancelado em ${date} por ${who}. Reabra o título antes de registrar.`,
  canceledEntryShort: 'Este título foi cancelado. Reabra o título antes de registrar.',
  alreadyPaid:
    'Este título já está pago. Se um recebimento foi registrado por engano, estorne-o antes de registrar outro.',
  cashRequired: 'Informe o valor recebido, maior que zero.',
  nothingAbated:
    'Com esses juros e esse desconto, nada seria abatido do título. Confira o valor recebido, os juros e o desconto.',
  managerCannotRegister:
    'Quem registra o recebimento é o financeiro da agência. Avise pelo canal interno quando o cliente mandar o comprovante.',

  // Estorno, cancelamento e reabertura (H.2.2-E e F)
  voidConfirm:
    'Estornar este recebimento? Use só para corrigir um registro feito por engano. O título volta a ficar em aberto e o estorno fica no histórico.',
  voidWithInvoice: (number: string) =>
    `Este título tem a NFS-e ${number} registrada. Se o recebimento não aconteceu, cancele a nota no Emissor Nacional.`,
  alreadyVoided: 'Este recebimento já foi estornado. Atualize a página para ver o histórico.',
  cancelHelp: 'O título sai das cobranças e dos lembretes, mas continua no histórico.',
  cancelPartial: (paid: number, balance: number) =>
    `Já entraram ${formatBrl(paid)}. O saldo de ${formatBrl(balance)} será cancelado.`,
  paidCannotCancel: 'Este título já está pago. Estorne o recebimento antes de cancelar.',
  alreadyCanceled: 'Este título já está cancelado. Atualize a página para ver a situação atual.',
  onlyCanceledReopens: 'Só um título cancelado pode ser reaberto.',
  amountOnlyWhenOpen:
    'Só dá para mudar o valor de um título em aberto. Estorne o recebimento ou reabra o título antes.',
  amountBelowPaid: (paid: number) =>
    `O novo valor precisa ser maior que o que já entrou (${formatBrl(paid)}). Para encerrar o título com o que já entrou, cancele o saldo.`,

  // Fee mensal (H.2.2-B)
  recurrenceCreated: (count: number) =>
    count === 0
      ? 'Fee criado. As parcelas saem sozinhas, nos meses certos.'
      : count === 1
        ? 'Fee criado. 1 parcela já está em A receber.'
        : `Fee criado. ${count} parcelas já estão em A receber.`,
  recurrenceShortMonths: 'Nos meses sem esse dia, o vencimento fica no último dia do mês.',
  recurrenceEndBeforeStart: 'O último mês não pode vir antes do primeiro.',
  adjustmentRequired: 'Informe o percentual do reajuste ou o valor novo.',
  adjustmentApplied: (month: string) =>
    `Reajuste aplicado. As parcelas em aberto a partir de ${month} foram atualizadas; as pagas não mudam.`,
  adjustmentMonthRequired: 'Escolha o mês do reajuste ou marque "Sem reajuste".',
  adjustmentAlert: (client: string, month: string) =>
    `Reajuste do fee de ${client} em ${month}: confira o índice do período e aplique em Financeiro → Fee mensal.`,
  endAlert: (client: string, month: string) =>
    `O fee de ${client} termina em ${month} (última parcela). Renove ou encerre.`,

  // Notas (H.2.2-G)
  invoiceRegistered: (number: string) =>
    `Nota ${number} registrada. O cliente vê o PDF em Pagamentos.`,
  invoiceNumberRequired: 'Informe o número da nota, como aparece no Emissor Nacional.',
  invoiceEntriesRequired: 'Escolha pelo menos um título que esta nota cobre.',
  invoiceUrlInvalid: 'O link de verificação precisa começar com https://.',

  // Cobrança (H.7)
  noChargeContact:
    'Cadastre o e-mail ou o WhatsApp de cobrança deste cliente para enviar lembretes.',
  chargeSent: (email: string) => `Cobrança enviada para ${email}.`,
  pixCopied: 'Código copiado. Abra o app do banco, escolha Pix copia e cola e cole.',
  pixCopyFailed: 'Não deu para copiar automaticamente. Toque e segure no código acima para copiar.',
  confirmationTime: 'Depois de pagar, a RecJota confirma o recebimento em até 1 dia útil.',
  payerNotified:
    'Pronto, avisamos a RecJota. A confirmação sai em até 1 dia útil. Se tiver o comprovante, mande pelo WhatsApp.',
  linkPaid: (date: string) => `Pago em ${date}. Obrigado!`,
  linkCanceled:
    'Esta cobrança foi cancelada pela RecJota. Se você já pagou, avise pelo WhatsApp para a gente conferir.',
  linkUnavailable:
    'Este link de cobrança não vale mais. Peça um link novo à RecJota pelo WhatsApp.',
  rateLimited: 'Muitas tentativas em pouco tempo. Espere até uma hora e abra o link de novo.',
  /**
   * O CNPJ é o de Configurações → Comercial (`contractor_document`, formatado), só quando
   * cadastrado: em branco, a linha mostra só o nome (nunca o CNPJ de `SITE`).
   */
  receiverCheck: (name: string, cnpj: string | null) =>
    (cnpj ?? '').trim() === ''
      ? `Recebedor: ${name}. Confira o nome no app do banco antes de confirmar.`
      : `Recebedor: ${name} · CNPJ ${cnpj}. Confira o nome no app do banco antes de confirmar.`,
  lgpdRetention:
    'Os recebimentos e as notas fiscais deste cliente ficam guardados sem o nome por 5 anos, por obrigação fiscal. O resto do financeiro dele será apagado.',

  // Fluxo e margem (H.5)
  drawsAboveResult: (draws: number, result: number) =>
    `As retiradas dos últimos 3 meses (${formatBrl(draws)}) passaram do resultado (${formatBrl(result)}). Confira com seu contador.`,
  marginNeedsExpenses: 'Ligue as despesas de freelancer e locação ao cliente para ver a margem.',
  exportRange: 'Escolha um período de até 5 anos, com a data inicial antes da final.',
});
