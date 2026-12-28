import type { FinanceAccountKind } from '../enums/finance-account-kind';
import type { FinanceCategoryKind } from '../enums/finance-category-kind';
import { FinanceDirection } from '../enums/finance-direction';
import { addCalendarDays } from './agency-time';
import {
  addMonthsToCompetence,
  dayInMonthOf,
  FINANCE_LIMITS,
  FINANCE_MESSAGES,
  maxDate,
  minDate,
  monthOf,
  weekEndOf,
} from './finance';
import { assertCents } from './money';

/**
 * Regras puras do caixa (ESPEC-FASES-2-4, H.5 e H.1 E7/E8; passo F4-1): saldo das contas,
 * realizado por mês, projeção 30/60/90 por semana, provisão de imposto no dia do DAS, simulação
 * de atraso e margem por cliente. As consultas (`src/server/modules/finance/cashflow.ts`, F4-7)
 * leem o banco e chamam estas funções; aqui nada lê o relógio — "hoje" chega como
 * `agencyToday(now)` (A.8).
 *
 * Regime de caixa: vale a data do crédito (`paid_on`) e o que entrou na conta (`cash_cents`).
 * Sem dado, o resultado é `null` ("indisponível"), nunca zero.
 */

// ---------------------------------------------------------------------------
// Movimentos e saldo das contas

/** Um recebimento ou pagamento **não estornado** (quem chama filtra os estornados). */
export interface CashMovement {
  direction: FinanceDirection;
  categoryKind: FinanceCategoryKind;
  /** Data do crédito ou do débito (`AAAA-MM-DD`). */
  paidOn: string;
  /** O que entrou ou saiu da conta (> 0). */
  cashCents: number;
  accountUlid: string;
  /** Cliente do título (nulo no a pagar sem cliente). */
  clientUlid: string | null;
}

export interface AccountBalanceInput {
  ulid: string;
  kind: FinanceAccountKind;
  isBusiness: boolean;
  archived: boolean;
  /** Saldo inicial (pode ser negativo) e a data dele; os dois juntos ou nenhum. */
  openingBalanceCents: number | null;
  openingBalanceOn: string | null;
}

function signedCash(movement: CashMovement): number {
  assertCents(movement.cashCents);
  return FinanceDirection.cashSign(movement.direction) * movement.cashCents;
}

/**
 * Saldo da conta no fim do dia `date` (H.5): saldo inicial + recebimentos − pagamentos da conta
 * com data depois da do saldo inicial e até `date`. Sem saldo inicial, ou antes da data dele,
 * `null` ("indisponível"). Cartão não tem saldo próprio (F-D14): `null`.
 */
export function accountBalanceAt(
  account: AccountBalanceInput,
  movements: readonly CashMovement[],
  date: string,
): number | null {
  if (account.kind === 'card') {
    return null;
  }
  if (account.openingBalanceCents === null || account.openingBalanceOn === null) {
    return null;
  }
  if (date < account.openingBalanceOn) {
    return null;
  }
  let balance = account.openingBalanceCents;
  for (const movement of movements) {
    if (
      movement.accountUlid === account.ulid &&
      movement.paidOn > account.openingBalanceOn &&
      movement.paidOn <= date
    ) {
      balance += signedCash(movement);
    }
  }
  return balance;
}

/**
 * "Saldo hoje (empresa)" (H.2.2-A): a soma das contas bancárias e de caixa da empresa, não
 * arquivadas. Sem nenhuma conta assim, ou com uma delas sem saldo inicial, `null` — o cartão do
 * Resumo mostra "indisponível" e o botão **Informar saldos das contas**.
 */
export function companyBalanceAt(
  accounts: readonly AccountBalanceInput[],
  movements: readonly CashMovement[],
  date: string,
): number | null {
  const counted = accounts.filter(
    (account) => account.kind !== 'card' && account.isBusiness && !account.archived,
  );
  if (counted.length === 0) {
    return null;
  }
  let total = 0;
  for (const account of counted) {
    const balance = accountBalanceAt(account, movements, date);
    if (balance === null) {
      return null;
    }
    total += balance;
  }
  return total;
}

// ---------------------------------------------------------------------------
// Realizado por mês (regime de caixa)

export interface RealizedMonth {
  /** Dia 1 do mês. */
  month: string;
  incomeCents: number;
  refundCents: number;
  expenseCents: number;
  taxCents: number;
  drawCents: number;
  contributionCents: number;
  /** Receitas − devoluções − despesas − impostos (retirada e aporte ficam fora). */
  resultCents: number;
}

function emptyMonth(month: string): RealizedMonth {
  return {
    month,
    incomeCents: 0,
    refundCents: 0,
    expenseCents: 0,
    taxCents: 0,
    drawCents: 0,
    contributionCents: 0,
    resultCents: 0,
  };
}

/** Os meses (dia 1) de `fromMonth` a `toMonth`, inclusive. */
export function monthsBetween(fromMonth: string, toMonth: string): string[] {
  const months: string[] = [];
  for (
    let month = monthOf(fromMonth);
    month <= monthOf(toMonth);
    month = addMonthsToCompetence(month, 1)
  ) {
    months.push(month);
  }
  return months;
}

/**
 * Realizado de cada mês de `fromMonth` a `toMonth` (H.5), mesmo os sem movimento (zeros: aqui
 * zero é dado, não ausência). A classificação vem do tipo da categoria do título.
 */
export function realizedByMonth(
  movements: readonly CashMovement[],
  fromMonth: string,
  toMonth: string,
): RealizedMonth[] {
  const months = new Map(monthsBetween(fromMonth, toMonth).map((m) => [m, emptyMonth(m)]));
  for (const movement of movements) {
    const row = months.get(monthOf(movement.paidOn));
    if (row === undefined) {
      continue;
    }
    const cents = assertCents(movement.cashCents);
    switch (movement.categoryKind) {
      case 'income':
        row.incomeCents += cents;
        break;
      case 'income_refund':
        row.refundCents += cents;
        break;
      case 'expense':
        row.expenseCents += cents;
        break;
      case 'tax':
        row.taxCents += cents;
        break;
      case 'owner_draw':
        row.drawCents += cents;
        break;
      case 'owner_contribution':
        row.contributionCents += cents;
        break;
    }
  }
  return [...months.values()].map((row) => ({
    ...row,
    resultCents: row.incomeCents - row.refundCents - row.expenseCents - row.taxCents,
  }));
}

/**
 * O aviso das retiradas (H.5): quando as retiradas dos 3 últimos meses da lista passam do
 * resultado dos mesmos meses. Sem retirada, nada a avisar.
 */
export function drawsAboveResultWarning(months: readonly RealizedMonth[]): string | null {
  const last = months.slice(-3);
  const draws = last.reduce((sum, row) => sum + row.drawCents, 0);
  const result = last.reduce((sum, row) => sum + row.resultCents, 0);
  return draws > 0 && draws > result ? FINANCE_MESSAGES.drawsAboveResult(draws, result) : null;
}

// ---------------------------------------------------------------------------
// Projeção 30/60/90 por semana

export const PROJECTION_HORIZONS = Object.freeze([30, 60, 90] as const);
export type ProjectionHorizon = (typeof PROJECTION_HORIZONS)[number];

/** Título em aberto, pelo saldo (`amount − paid`) e pelo vencimento. */
export interface ProjectionEntry {
  direction: FinanceDirection;
  categoryKind: FinanceCategoryKind;
  dueOn: string;
  balanceCents: number;
  clientUlid: string | null;
}

/** Parcela de fee que ainda não foi gerada (virtual), pelo valor vigente. */
export interface ProjectionVirtualFee {
  dueOn: string;
  amountCents: number;
  clientUlid: string;
}

export interface ProjectionTaxSettings {
  /** Alíquota efetiva em pontos-base (600 = 6%). */
  effectiveRateBps: number;
  /** Dia do vencimento do DAS no mês seguinte (31 = último dia). */
  dasDueDay: number;
}

export interface ProjectionInput {
  today: string;
  horizonDays: ProjectionHorizon;
  /** "Saldo hoje (empresa)"; sem ele não há projeção (`null` → "indisponível"). */
  startBalanceCents: number | null;
  entries: readonly ProjectionEntry[];
  virtualFees: readonly ProjectionVirtualFee[];
  /** Sem alíquota informada, sem provisão. */
  tax: ProjectionTaxSettings | null;
  /** Receitas já recebidas por mês (dia 1 → centavos), do mês passado e do atual. */
  receivedIncomeByMonth: Readonly<Record<string, number>>;
  /**
   * Meses (dia 1) do vencimento de DAS que já têm título de imposto lançado (aberto ou pago):
   * a provisão desse mês sai, para não contar o imposto duas vezes.
   */
  taxRecordedDueMonths: readonly string[];
  /** "Contar vencidos na projeção" (desligado por padrão). */
  countOverdue: boolean;
}

export interface TaxProvision {
  /** Mês das receitas (dia 1). */
  incomeMonth: string;
  /** Dia do DAS no mês seguinte. */
  dueOn: string;
  incomeCents: number;
  taxCents: number;
}

export interface ProjectionWeek {
  /** Segunda-feira (ou hoje, na primeira semana). */
  start: string;
  /** Domingo (ou o fim do horizonte, na última). */
  end: string;
  inCents: number;
  outCents: number;
  taxCents: number;
  /** Saldo no fim da semana. */
  endBalanceCents: number;
  /** Saldo negativo: REC RED com texto na tela. */
  negative: boolean;
}

export interface Projection {
  start: string;
  end: string;
  startBalanceCents: number;
  /** Vencidos, numa linha própria; só entram na soma com `countOverdue`. */
  overdue: { receivableCents: number; payableCents: number; counted: boolean };
  weeks: ProjectionWeek[];
  provisions: TaxProvision[];
  endBalanceCents: number;
  lowestBalanceCents: number;
}

/** Imposto de um mês: alíquota × receitas, meio para cima. */
export function taxFor(incomeCents: number, effectiveRateBps: number): number {
  assertCents(incomeCents);
  if (!Number.isSafeInteger(effectiveRateBps) || effectiveRateBps < 0) {
    throw new RangeError(`"${String(effectiveRateBps)}" não é uma alíquota em pontos-base.`);
  }
  return Number((BigInt(incomeCents) * BigInt(effectiveRateBps) * 2n + 10_000n) / 20_000n);
}

/** O dia do DAS das receitas de um mês: o `dasDueDay` do mês seguinte. */
export function dasDueDateFor(incomeMonth: string, dasDueDay: number): string {
  return dayInMonthOf(addMonthsToCompetence(monthOf(incomeMonth), 1), dasDueDay);
}

/**
 * As provisões de imposto que vencem dentro do horizonte (H.5): alíquota efetiva × receitas do
 * mês, no dia do DAS do mês seguinte. Mês passado usa o recebido; o mês atual, o recebido mais o
 * previsto; os futuros, o previsto (títulos de receita em aberto + fees virtuais; vencidos só com
 * `countOverdue`).
 */
export function taxProvisions(input: ProjectionInput, end: string): TaxProvision[] {
  const tax = input.tax;
  if (tax === null || tax.effectiveRateBps === 0) {
    return [];
  }
  const currentMonth = monthOf(input.today);
  const forecast = new Map<string, number>();
  const add = (dueOn: string, cents: number) => {
    const month = monthOf(dueOn < input.today ? input.today : dueOn);
    forecast.set(month, (forecast.get(month) ?? 0) + cents);
  };
  for (const entry of input.entries) {
    if (entry.direction !== 'receivable' || entry.categoryKind !== 'income') continue;
    if (entry.dueOn < input.today && !input.countOverdue) continue;
    add(entry.dueOn, entry.balanceCents);
  }
  for (const fee of input.virtualFees) {
    if (fee.dueOn < input.today && !input.countOverdue) continue;
    add(fee.dueOn, fee.amountCents);
  }
  const provisions: TaxProvision[] = [];
  for (
    let month = addMonthsToCompetence(currentMonth, -1);
    dasDueDateFor(month, tax.dasDueDay) <= end;
    month = addMonthsToCompetence(month, 1)
  ) {
    const dueOn = dasDueDateFor(month, tax.dasDueDay);
    if (dueOn < input.today) continue;
    if (input.taxRecordedDueMonths.includes(monthOf(dueOn))) continue;
    const received = input.receivedIncomeByMonth[month] ?? 0;
    const incomeCents =
      month < currentMonth
        ? received
        : month === currentMonth
          ? received + (forecast.get(month) ?? 0)
          : (forecast.get(month) ?? 0);
    const taxCents = taxFor(incomeCents, tax.effectiveRateBps);
    if (taxCents > 0) {
      provisions.push({ incomeMonth: month, dueOn, incomeCents, taxCents });
    }
  }
  return provisions;
}

/**
 * Projeção do caixa (H.5): do hoje até hoje + 30, 60 ou 90 dias, em semanas de segunda a domingo
 * (a primeira começa hoje). Entra: a receber em aberto pelo vencimento, fees ainda não gerados;
 * sai: a pagar em aberto e a provisão do imposto no dia do DAS. Vencidos ficam numa linha
 * própria, fora da soma, a menos de "Contar vencidos na projeção" (aí entram na primeira semana).
 * Sem o saldo de hoje, `null`.
 */
export function projection(input: ProjectionInput): Projection | null {
  if (input.startBalanceCents === null) {
    return null;
  }
  if (!(PROJECTION_HORIZONS as readonly number[]).includes(input.horizonDays)) {
    throw new RangeError(`Horizonte "${String(input.horizonDays)}" fora de 30, 60 ou 90 dias.`);
  }
  const start = input.today;
  const end = addCalendarDays(start, input.horizonDays);
  const overdue = { receivableCents: 0, payableCents: 0, counted: input.countOverdue };

  const weeks: ProjectionWeek[] = [];
  for (let weekStart = start; weekStart <= end; ) {
    const sunday = weekEndOf(weekStart);
    const weekEnd = minDate(sunday, end);
    weeks.push({
      start: weekStart,
      end: weekEnd,
      inCents: 0,
      outCents: 0,
      taxCents: 0,
      endBalanceCents: 0,
      negative: false,
    });
    weekStart = addCalendarDays(weekEnd, 1);
  }
  const weekOf = (date: string): ProjectionWeek | undefined =>
    weeks.find((week) => date >= week.start && date <= week.end);

  for (const entry of input.entries) {
    assertCents(entry.balanceCents);
    if (entry.dueOn < start) {
      if (entry.direction === 'receivable') overdue.receivableCents += entry.balanceCents;
      else overdue.payableCents += entry.balanceCents;
      if (!input.countOverdue) continue;
    }
    const week = weekOf(maxDate(entry.dueOn, start));
    if (week === undefined) continue;
    if (entry.direction === 'receivable') week.inCents += entry.balanceCents;
    else week.outCents += entry.balanceCents;
  }
  for (const fee of input.virtualFees) {
    assertCents(fee.amountCents);
    if (fee.dueOn < start && !input.countOverdue) continue;
    const week = weekOf(maxDate(fee.dueOn, start));
    if (week !== undefined) week.inCents += fee.amountCents;
  }
  const provisions = taxProvisions(input, end);
  for (const provision of provisions) {
    const week = weekOf(provision.dueOn);
    if (week !== undefined) week.taxCents += provision.taxCents;
  }

  let balance = input.startBalanceCents;
  let lowest = balance;
  for (const week of weeks) {
    balance += week.inCents - week.outCents - week.taxCents;
    week.endBalanceCents = balance;
    week.negative = balance < 0;
    lowest = Math.min(lowest, balance);
  }
  return {
    start,
    end,
    startBalanceCents: input.startBalanceCents,
    overdue,
    weeks,
    provisions,
    endBalanceCents: balance,
    lowestBalanceCents: lowest,
  };
}

/**
 * "E se {cliente} atrasar N dias" (0 a 90, H.5): desloca só os títulos a receber e os fees
 * virtuais desse cliente e projeta de novo. Nada é gravado.
 */
export function simulateDelay(
  input: ProjectionInput,
  clientUlid: string,
  days: number,
): Projection | null {
  if (!Number.isSafeInteger(days) || days < 0 || days > FINANCE_LIMITS.delaySimulationMaxDays) {
    throw new RangeError(
      `Atraso "${String(days)}" fora de 0 a ${FINANCE_LIMITS.delaySimulationMaxDays} dias.`,
    );
  }
  return projection({
    ...input,
    entries: input.entries.map((entry) =>
      entry.direction === 'receivable' && entry.clientUlid === clientUlid
        ? { ...entry, dueOn: addCalendarDays(entry.dueOn, days) }
        : entry,
    ),
    virtualFees: input.virtualFees.map((fee) =>
      fee.clientUlid === clientUlid ? { ...fee, dueOn: addCalendarDays(fee.dueOn, days) } : fee,
    ),
  });
}

// ---------------------------------------------------------------------------
// Margem por cliente (regime de caixa)

export const MARGIN_PERIODS = Object.freeze(['mes', 'trimestre', '12meses'] as const);
export type MarginPeriod = (typeof MARGIN_PERIODS)[number];

export const MARGIN_PERIOD_LABELS: Readonly<Record<MarginPeriod, string>> = Object.freeze({
  mes: 'Este mês',
  trimestre: 'Últimos 3 meses',
  '12meses': 'Últimos 12 meses',
});

/** O período da margem, do dia 1 do primeiro mês até hoje. */
export function marginPeriodRange(
  period: MarginPeriod,
  today: string,
): { from: string; to: string } {
  const back = period === 'mes' ? 0 : period === 'trimestre' ? 2 : 11;
  return { from: addMonthsToCompetence(monthOf(today), -back), to: today };
}

export interface ClientMargin {
  clientUlid: string;
  receivedCents: number;
  refundCents: number;
  expenseCents: number;
  /** Recebido − devoluções − despesas ligadas; `null` = "indisponível". */
  marginCents: number | null;
  /** Margem sobre a receita líquida, em pontos-base; `null` = "indisponível". */
  marginBps: number | null;
  /** Por que está indisponível (o que fazer), ou `null`. */
  hint: string | null;
}

/**
 * Margem de um cliente (H.5): recebido − devoluções − despesas pagas ligadas ao cliente. Sem
 * receita no período, ou sem nenhuma despesa ligada, "indisponível" (nunca 100%).
 */
export function clientMargin(input: {
  clientUlid: string;
  receivedCents: number;
  refundCents: number;
  expenseCents: number;
}): ClientMargin {
  const base = { ...input, marginCents: null, marginBps: null };
  if (input.receivedCents <= 0) {
    return { ...base, hint: null };
  }
  if (input.expenseCents <= 0) {
    return { ...base, hint: FINANCE_MESSAGES.marginNeedsExpenses };
  }
  const net = input.receivedCents - input.refundCents;
  const marginCents = net - input.expenseCents;
  let marginBps: number | null = null;
  if (net > 0) {
    const scaled = BigInt(marginCents) * 10_000n;
    const divisor = BigInt(net);
    // Meio para longe do zero, com o sinal da margem.
    const rounded =
      scaled >= 0n
        ? (scaled * 2n + divisor) / (divisor * 2n)
        : -((-scaled * 2n + divisor) / (divisor * 2n));
    marginBps = Number(rounded);
  }
  return { ...input, marginCents, marginBps, hint: null };
}

/**
 * Margem de cada cliente com movimento no período (os movimentos já filtrados pelo período):
 * receitas recebidas, devoluções e despesas pagas ligadas a ele; em ordem de recebido.
 */
export function marginByClient(movements: readonly CashMovement[]): ClientMargin[] {
  const totals = new Map<string, { received: number; refund: number; expense: number }>();
  for (const movement of movements) {
    if (movement.clientUlid === null) continue;
    const row = totals.get(movement.clientUlid) ?? { received: 0, refund: 0, expense: 0 };
    const cents = assertCents(movement.cashCents);
    if (movement.direction === 'receivable' && movement.categoryKind === 'income') {
      row.received += cents;
    } else if (movement.direction === 'payable' && movement.categoryKind === 'income_refund') {
      row.refund += cents;
    } else if (movement.direction === 'payable' && movement.categoryKind === 'expense') {
      row.expense += cents;
    } else {
      continue;
    }
    totals.set(movement.clientUlid, row);
  }
  return [...totals.entries()]
    .map(([clientUlid, row]) =>
      clientMargin({
        clientUlid,
        receivedCents: row.received,
        refundCents: row.refund,
        expenseCents: row.expense,
      }),
    )
    .sort((a, b) => b.receivedCents - a.receivedCents || a.clientUlid.localeCompare(b.clientUlid));
}
