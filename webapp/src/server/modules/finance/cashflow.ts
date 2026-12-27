import 'server-only';
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { z } from 'zod';
import type { RequestContext } from '@/server/authz/context';
import { financeAccountPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  clients,
  financeAccounts,
  financeCategories,
  financeEntries,
  financePayments,
  financeRecurrenceAmounts,
  financeRecurrences,
} from '@/server/db/schema';
import { isUlid } from '@/server/lib/ulid';
import {
  FinanceCategoryKind,
  FinanceDirection,
  FinanceEntryStatus,
  FinanceRecurrenceStatus,
  FinanceTaxRegime,
} from '@/shared/enums';
import {
  type FinanceCashflowView,
  type FinanceClientOption,
  type FinanceMarginView,
  realizedMonthViews,
} from '@/shared/finance-view';
import { addCalendarDays, agencyToday } from '@/shared/rules/agency-time';
import { addMonthsToCompetence, FINANCE_LIMITS, monthOf } from '@/shared/rules/finance';
import * as cash from '@/shared/rules/finance-cashflow';
import { recurrencePlan } from '@/shared/rules/finance-recurrence';
import { assertCents } from '@/shared/rules/money';
import { getFinanceSettings } from './settings';

/**
 * Fluxo de caixa e margem (ESPEC-FASES-2-4, H.5, H.1 E7/E8 e F-D17; passo F4-7): o servidor lê o
 * banco **somado** (índices `(account_id, paid_on)`, `paid_on`, `(due_on)`) e entrega às regras
 * puras de `src/shared/rules/finance-cashflow.ts`, que decidem: cartão sem saldo próprio, conta
 * sem saldo inicial = "indisponível", resultado sem retirada nem aporte, projeção por semana com o
 * imposto no dia do DAS do mês seguinte, vencidos fora da soma, simulação de atraso, margem
 * "indisponível" sem despesa ligada.
 *
 * Tudo aqui é da agência inteira (H.4): `finance.view` global (owner e admin). O gestor não vê
 * caixa, fluxo nem margem (403). "Hoje" é sempre o de Recife (`agencyToday`).
 *
 * Decisões desta frente (ARQUITETURA §38, "Consultas, fluxo, margem e CSV"):
 * - Saldo, projeção e simulação deixam de fora a conta "não é da empresa" (o recebimento que caiu
 *   nela e o título planejado nela); o **realizado** e a **margem** contam tudo (é receita e custo
 *   da empresa, onde quer que o dinheiro tenha caído), e a base do imposto também.
 * - A receber anonimizado pela LGPD (cliente excluído) fica fora da projeção: ninguém mais cobra.
 * - Fee pausado, encerrado ou de cliente arquivado não entra como fee virtual.
 * - O regime do imposto (ESPEC-FASE-5, D-D6 e D-D8) só muda o nome mostrado ("DAS" no Simples,
 *   "imposto" em outro regime); a conta é a mesma. Sem alíquota, `taxConfigured` é falso e a
 *   provisão fica "indisponível" — nunca zero nem número inventado (D-D7).
 */

/** Meses do realizado mostrados por padrão (o atual e os 5 anteriores) e o teto. */
export const REALIZED_MONTHS_DEFAULT = 6;
export const REALIZED_MONTHS_MAX = 24;

function assertSeesWholeFinance(ctx: RequestContext): void {
  // "Vê o financeiro inteiro" = `finance.view` global na agência: a regra do `viewAny` das contas.
  assertCan(ctx, financeAccountPolicy, 'viewAny');
}

const centsSum = (column: SQL | typeof financePayments.cashCents) =>
  sql<number>`coalesce(sum(${column}), 0)`.mapWith(Number);

// ---------------------------------------------------------------------------
// Saldo das contas

export interface AccountBalanceRow extends cash.AccountBalanceInput {
  id: number;
  name: string;
  lockVersion: number;
  /** Saldo no fim do dia pedido; `null` = "indisponível" (cartão ou sem saldo inicial). */
  balanceCents: number | null;
}

/**
 * O saldo de cada conta e o "Saldo hoje (empresa)" no fim do dia `date`. O banco soma, por conta
 * e direção, os recebimentos e pagamentos não estornados depois da data do saldo inicial; a regra
 * (cartão, saldo inicial ausente, conta fora da empresa) é a da função pura, que recebe as somas
 * como movimentos datados do próprio dia.
 */
export async function accountBalancesAt(
  db: DbOrTx,
  date: string,
): Promise<{ accounts: AccountBalanceRow[]; companyBalanceCents: number | null }> {
  const accountRows = await db
    .select()
    .from(financeAccounts)
    .orderBy(asc(financeAccounts.sortOrder), asc(financeAccounts.name), asc(financeAccounts.id));
  const sums = await db
    .select({
      accountId: financePayments.accountId,
      direction: financeEntries.direction,
      cents: centsSum(financePayments.cashCents),
    })
    .from(financePayments)
    .innerJoin(financeEntries, eq(financeEntries.id, financePayments.entryId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financePayments.accountId))
    .where(
      and(
        isNull(financePayments.voidedAt),
        isNotNull(financeAccounts.openingBalanceOn),
        gt(financePayments.paidOn, financeAccounts.openingBalanceOn),
        lte(financePayments.paidOn, date),
      ),
    )
    .groupBy(financePayments.accountId, financeEntries.direction);
  const ulidById = new Map(accountRows.map((row) => [row.id, row.ulid]));
  const movements: cash.CashMovement[] = sums.map((sum) => ({
    direction: sum.direction,
    categoryKind:
      sum.direction === FinanceDirection.Receivable
        ? FinanceCategoryKind.Income
        : FinanceCategoryKind.Expense,
    paidOn: date,
    cashCents: assertCents(sum.cents),
    accountUlid: ulidById.get(sum.accountId) ?? '',
    clientUlid: null,
  }));
  const inputs: AccountBalanceRow[] = accountRows.map((row) => {
    const input: cash.AccountBalanceInput = {
      ulid: row.ulid,
      kind: row.kind,
      isBusiness: row.isBusiness,
      archived: row.archivedAt !== null,
      openingBalanceCents: row.openingBalanceCents,
      openingBalanceOn: row.openingBalanceOn,
    };
    return {
      ...input,
      id: row.id,
      name: row.name,
      lockVersion: row.lockVersion,
      balanceCents: cash.accountBalanceAt(input, movements, date),
    };
  });
  return { accounts: inputs, companyBalanceCents: cash.companyBalanceAt(inputs, movements, date) };
}

// ---------------------------------------------------------------------------
// Realizado por mês (regime de caixa)

async function realizedRows(db: DbOrTx, fromMonth: string, to: string) {
  const month = sql<string>`to_char(date_trunc('month', ${financePayments.paidOn}), 'YYYY-MM-DD')`;
  return db
    .select({
      month,
      direction: financeEntries.direction,
      kind: financeCategories.kind,
      cents: centsSum(financePayments.cashCents),
    })
    .from(financePayments)
    .innerJoin(financeEntries, eq(financeEntries.id, financePayments.entryId))
    .innerJoin(financeCategories, eq(financeCategories.id, financeEntries.categoryId))
    .where(
      and(
        isNull(financePayments.voidedAt),
        sql`${financePayments.paidOn} >= ${fromMonth}`,
        lte(financePayments.paidOn, to),
      ),
    )
    .groupBy(month, financeEntries.direction, financeCategories.kind);
}

function movementsOf(
  rows: Array<{
    month: string;
    direction: FinanceDirection;
    kind: FinanceCategoryKind;
    cents: number;
  }>,
): cash.CashMovement[] {
  return rows.map((row) => ({
    direction: row.direction,
    categoryKind: row.kind,
    paidOn: row.month,
    cashCents: assertCents(row.cents),
    accountUlid: '',
    clientUlid: null,
  }));
}

/**
 * Realizado de cada mês (do mais antigo ao atual), com o aviso das retiradas dos últimos 3 meses
 * acima do resultado. Mês sem movimento sai com zeros (aqui zero é dado, não ausência).
 */
export async function realizedByMonth(
  ctx: RequestContext,
  options: { months?: number; now?: Date } = {},
): Promise<{ months: cash.RealizedMonth[]; drawsWarning: string | null }> {
  assertSeesWholeFinance(ctx);
  const today = agencyToday(options.now ?? new Date());
  const count = Math.min(
    Math.max(Math.trunc(options.months ?? REALIZED_MONTHS_DEFAULT), 1),
    REALIZED_MONTHS_MAX,
  );
  const toMonth = monthOf(today);
  const fromMonth = addMonthsToCompetence(toMonth, -(count - 1));
  const months = cash.realizedByMonth(
    movementsOf(await realizedRows(getDb(), fromMonth, today)),
    fromMonth,
    toMonth,
  );
  return { months, drawsWarning: cash.drawsAboveResultWarning(months) };
}

// ---------------------------------------------------------------------------
// Projeção 30/60/90, imposto no dia do DAS e simulação

async function projectionInput(
  db: DbOrTx,
  today: string,
  horizonDays: cash.ProjectionHorizon,
  countOverdue: boolean,
): Promise<{
  input: cash.ProjectionInput;
  taxConfigured: boolean;
  taxRegime: FinanceTaxRegime;
}> {
  const end = addCalendarDays(today, horizonDays);
  const { companyBalanceCents } = await accountBalancesAt(db, today);

  // Títulos em aberto até o fim do horizonte (vencidos incluídos: linha própria), pelo saldo; fora
  // a conta que não é da empresa e o a receber anonimizado (cliente excluído).
  const open = await db
    .select({
      direction: financeEntries.direction,
      kind: financeCategories.kind,
      dueOn: financeEntries.dueOn,
      balance: sql<number>`(${financeEntries.amountCents} - ${financeEntries.paidCents})`.mapWith(
        Number,
      ),
      clientUlid: clients.ulid,
    })
    .from(financeEntries)
    .innerJoin(financeCategories, eq(financeCategories.id, financeEntries.categoryId))
    .leftJoin(clients, eq(clients.id, financeEntries.clientId))
    .leftJoin(financeAccounts, eq(financeAccounts.id, financeEntries.accountId))
    .where(
      and(
        eq(financeEntries.status, FinanceEntryStatus.Open),
        lte(financeEntries.dueOn, end),
        or(
          eq(financeEntries.direction, FinanceDirection.Payable),
          isNull(financeEntries.anonymizedAt),
        ),
        or(isNull(financeEntries.accountId), eq(financeAccounts.isBusiness, true)),
      ),
    );
  const entries: cash.ProjectionEntry[] = open
    .filter((row) => row.balance > 0)
    .map((row) => ({
      direction: row.direction,
      categoryKind: row.kind,
      dueOn: row.dueOn,
      balanceCents: assertCents(row.balance),
      clientUlid: row.clientUlid ?? null,
    }));

  // Fees ativos de clientes não arquivados: os meses ainda não gerados (do cursor em diante) que
  // vencem até o fim do horizonte, pelo valor vigente em cada mês.
  const fees = await db
    .select({ recurrence: financeRecurrences, clientUlid: clients.ulid })
    .from(financeRecurrences)
    .innerJoin(clients, eq(clients.id, financeRecurrences.clientId))
    .leftJoin(financeAccounts, eq(financeAccounts.id, financeRecurrences.accountId))
    .where(
      and(
        eq(financeRecurrences.status, FinanceRecurrenceStatus.Active),
        isNull(clients.deletedAt),
        or(isNull(financeRecurrences.accountId), eq(financeAccounts.isBusiness, true)),
      ),
    );
  const amountRows =
    fees.length === 0
      ? []
      : await db
          .select()
          .from(financeRecurrenceAmounts)
          .where(
            inArray(
              financeRecurrenceAmounts.recurrenceId,
              fees.map((fee) => fee.recurrence.id),
            ),
          );
  const virtualFees: cash.ProjectionVirtualFee[] = [];
  for (const { recurrence, clientUlid } of fees) {
    const plan = recurrencePlan({
      status: recurrence.status,
      nextCompetence: recurrence.nextCompetence,
      endsOn: recurrence.endsOn,
      monthsAhead: recurrence.monthsAhead,
      dueDay: recurrence.dueDay,
      dueMonthOffset: recurrence.dueMonthOffset,
      amounts: amountRows
        .filter((row) => row.recurrenceId === recurrence.id)
        .map((row) => ({ validFrom: row.validFrom, amountCents: row.amountCents })),
      today,
      until: monthOf(end),
    });
    for (const item of plan.items) {
      if (item.dueOn <= end) {
        virtualFees.push({ dueOn: item.dueOn, amountCents: item.amountCents, clientUlid });
      }
    }
  }

  // Base do imposto: receitas já recebidas no mês passado e no atual (regime de caixa).
  const previousMonth = addMonthsToCompetence(monthOf(today), -1);
  const receivedIncomeByMonth: Record<string, number> = {};
  for (const row of await realizedRows(db, previousMonth, today)) {
    if (row.direction === FinanceDirection.Receivable && row.kind === FinanceCategoryKind.Income) {
      receivedIncomeByMonth[row.month] = (receivedIncomeByMonth[row.month] ?? 0) + row.cents;
    }
  }
  // Mês do DAS que já tem título de imposto lançado (aberto ou pago): a provisão dele sai.
  const dueMonth = sql<string>`to_char(date_trunc('month', ${financeEntries.dueOn}), 'YYYY-MM-DD')`;
  const taxRows = await db
    .selectDistinct({ month: dueMonth })
    .from(financeEntries)
    .innerJoin(financeCategories, eq(financeCategories.id, financeEntries.categoryId))
    .where(
      and(
        eq(financeCategories.kind, FinanceCategoryKind.Tax),
        ne(financeEntries.status, FinanceEntryStatus.Canceled),
        sql`${financeEntries.dueOn} >= ${previousMonth}`,
      ),
    );
  const settings = await getFinanceSettings(db);
  const rate = settings.tax.effectiveRateBps;
  return {
    taxConfigured: rate !== null,
    taxRegime: settings.tax.regime,
    input: {
      today,
      horizonDays,
      startBalanceCents: companyBalanceCents,
      entries,
      virtualFees,
      tax: rate === null ? null : { effectiveRateBps: rate, dasDueDay: settings.tax.dasDueDay },
      receivedIncomeByMonth,
      taxRecordedDueMonths: taxRows.map((row) => row.month),
      countOverdue,
    },
  };
}

/** Projeção do caixa (H.5): `null` sem o saldo de hoje ("indisponível"). */
export async function projection(
  ctx: RequestContext,
  options: { horizon?: cash.ProjectionHorizon; countOverdue?: boolean; now?: Date } = {},
): Promise<{
  projection: cash.Projection | null;
  taxConfigured: boolean;
  taxRegime: FinanceTaxRegime;
}> {
  assertSeesWholeFinance(ctx);
  const today = agencyToday(options.now ?? new Date());
  const { input, taxConfigured, taxRegime } = await projectionInput(
    getDb(),
    today,
    options.horizon ?? 30,
    options.countOverdue ?? false,
  );
  return { projection: cash.projection(input), taxConfigured, taxRegime };
}

/**
 * "E se {cliente} atrasar N dias" (0 a 90): a mesma projeção com os títulos e fees virtuais do
 * cliente deslocados. Nada é gravado. Cliente desconhecido → `null` (a tela some com a simulação).
 */
export async function simulateDelay(
  ctx: RequestContext,
  options: {
    clientUlid: string;
    days: number;
    horizon?: cash.ProjectionHorizon;
    countOverdue?: boolean;
    now?: Date;
  },
): Promise<{ clientName: string; projection: cash.Projection | null } | null> {
  assertSeesWholeFinance(ctx);
  if (!isUlid(options.clientUlid)) {
    return null;
  }
  const db = getDb();
  const [client] = await db
    .select({ name: clients.name })
    .from(clients)
    .where(eq(clients.ulid, options.clientUlid))
    .limit(1);
  if (client === undefined) {
    return null;
  }
  const today = agencyToday(options.now ?? new Date());
  const { input } = await projectionInput(
    db,
    today,
    options.horizon ?? 30,
    options.countOverdue ?? false,
  );
  return {
    clientName: client.name,
    projection: cash.simulateDelay(input, options.clientUlid, options.days),
  };
}

/** Clientes com algo a receber em aberto ou fee ativo (o seletor da simulação), por nome. */
async function simulationClients(db: DbOrTx): Promise<FinanceClientOption[]> {
  return db
    .select({ ulid: clients.ulid, name: clients.name })
    .from(clients)
    .where(
      or(
        sql`exists (select 1 from ${financeEntries} where ${financeEntries.clientId} = ${clients.id} and ${financeEntries.direction} = 'receivable' and ${financeEntries.status} = 'open')`,
        sql`exists (select 1 from ${financeRecurrences} where ${financeRecurrences.clientId} = ${clients.id} and ${financeRecurrences.status} = 'active')`,
      ),
    )
    .orderBy(asc(clients.name), asc(clients.id));
}

/** Filtros da tela do fluxo (query string): inválido volta ao padrão, nunca quebra a página. */
const cashflowQuerySchema = z.object({
  horizonte: z.coerce
    .number()
    .refine((value) => (cash.PROJECTION_HORIZONS as readonly number[]).includes(value))
    .catch(30),
  vencidos: z
    .unknown()
    .transform((value) => value === '1' || value === 'on' || value === 'true' || value === true)
    .catch(false),
  meses: z.coerce.number().int().min(1).max(REALIZED_MONTHS_MAX).catch(REALIZED_MONTHS_DEFAULT),
  cliente: z.string().trim().optional().catch(undefined),
  atraso: z.coerce
    .number()
    .int()
    .min(0)
    .max(FINANCE_LIMITS.delaySimulationMaxDays)
    .optional()
    .catch(undefined),
});

/**
 * A tela inteira do fluxo (`/painel/financeiro/fluxo`): realizado, projeção, provisão do imposto e
 * a simulação pedida (`?cliente=<ULID>&atraso=<dias>`).
 */
export async function getCashflow(
  ctx: RequestContext,
  query: Record<string, unknown> = {},
  now: Date = new Date(),
): Promise<FinanceCashflowView> {
  assertSeesWholeFinance(ctx);
  const filters = cashflowQuerySchema.parse({
    horizonte: query.horizonte,
    vencidos: query.vencidos,
    meses: query.meses,
    cliente: query.cliente,
    atraso: query.atraso,
  });
  const horizon = filters.horizonte as cash.ProjectionHorizon;
  const db = getDb();
  const today = agencyToday(now);
  const realized = await realizedByMonth(ctx, { months: filters.meses, now });
  const { input, taxConfigured, taxRegime } = await projectionInput(
    db,
    today,
    horizon,
    filters.vencidos,
  );
  let simulation: FinanceCashflowView['simulation'] = null;
  if (filters.cliente !== undefined && filters.cliente !== '' && isUlid(filters.cliente)) {
    const [client] = await db
      .select({ name: clients.name })
      .from(clients)
      .where(eq(clients.ulid, filters.cliente))
      .limit(1);
    if (client !== undefined) {
      const days = filters.atraso ?? 0;
      simulation = {
        clientUlid: filters.cliente,
        clientName: client.name,
        days,
        projection: cash.simulateDelay(input, filters.cliente, days),
      };
    }
  }
  return {
    today,
    realized: realizedMonthViews(realized.months),
    drawsWarning: realized.drawsWarning,
    horizon,
    countOverdue: filters.vencidos,
    startBalanceCents: input.startBalanceCents,
    projection: cash.projection(input),
    taxConfigured,
    taxRegime,
    taxName: FinanceTaxRegime.taxName(taxRegime),
    simulation,
    simulationClients: await simulationClients(db),
  };
}

// ---------------------------------------------------------------------------
// Margem por cliente

const marginPeriodSchema = z.enum(cash.MARGIN_PERIODS).catch('mes');

/**
 * Margem por cliente no período (mês, trimestre, 12 meses; regime de caixa): recebido −
 * devoluções − despesas pagas ligadas ao cliente. Sem despesa ligada ou sem receita,
 * "indisponível" (nunca 100%). O cliente arquivado aparece pelo nome; o excluído (LGPD) não tem
 * mais cliente no título e sai da conta por cliente.
 */
export async function marginByClient(
  ctx: RequestContext,
  options: { period?: unknown; now?: Date } = {},
): Promise<FinanceMarginView> {
  assertSeesWholeFinance(ctx);
  const period = marginPeriodSchema.parse(options.period);
  const today = agencyToday(options.now ?? new Date());
  const range = cash.marginPeriodRange(period, today);
  const db = getDb();
  const rows = await db
    .select({
      clientUlid: clients.ulid,
      clientName: clients.name,
      direction: financeEntries.direction,
      kind: financeCategories.kind,
      cents: centsSum(financePayments.cashCents),
    })
    .from(financePayments)
    .innerJoin(financeEntries, eq(financeEntries.id, financePayments.entryId))
    .innerJoin(financeCategories, eq(financeCategories.id, financeEntries.categoryId))
    .innerJoin(clients, eq(clients.id, financeEntries.clientId))
    .where(
      and(
        isNull(financePayments.voidedAt),
        sql`${financePayments.paidOn} >= ${range.from}`,
        lte(financePayments.paidOn, range.to),
      ),
    )
    .groupBy(clients.ulid, clients.name, financeEntries.direction, financeCategories.kind);
  const names = new Map(rows.map((row) => [row.clientUlid, row.clientName]));
  const margins = cash.marginByClient(
    rows.map((row) => ({
      direction: row.direction,
      categoryKind: row.kind,
      paidOn: range.to,
      cashCents: assertCents(row.cents),
      accountUlid: '',
      clientUlid: row.clientUlid,
    })),
  );
  return {
    period,
    periodLabel: cash.MARGIN_PERIOD_LABELS[period],
    from: range.from,
    to: range.to,
    rows: margins.map((margin) => ({
      ...margin,
      clientName: names.get(margin.clientUlid) ?? '',
    })),
    hasReceipts: margins.some((margin) => margin.receivedCents > 0),
  };
}
