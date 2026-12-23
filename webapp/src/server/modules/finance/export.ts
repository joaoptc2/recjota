import 'server-only';
import { and, asc, eq, gte, isNull, lte } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { financeAccountPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  clients,
  financeAccounts,
  financeCategories,
  financeEntries,
  financeInvoices,
  financePayments,
} from '@/server/db/schema';
import { parseInput } from '@/server/lib/validation';
import { FinanceInvoiceStatus } from '@/shared/enums';
import { FINANCE_ERASED_CLIENT_LABEL } from '@/shared/finance-view';
import { agencyToday } from '@/shared/rules/agency-time';
import { monthOf } from '@/shared/rules/finance';
import {
  entriesCsv,
  type FinanceEntryCsvRow,
  type FinanceMovementCsvRow,
  financeCsvFilename,
  movementsCsv,
} from '@/shared/rules/finance-export';
import {
  type FinanceExportKind,
  type FinanceExportQuery,
  financeExportQuerySchema,
} from '@/shared/schemas/finance';

/**
 * CSV para o contador (ESPEC-FASES-2-4, H.1 E10, H.7 e H.9; passo F4-7): `GET
 * /api/financeiro/exportar?de=&ate=&tipo=movimentos|titulos` e `cli finance:export`.
 *
 * - **Movimentos**: recebimentos e pagamentos **não estornados** com a data do crédito no período
 *   (regime de caixa), em ordem de data.
 * - **Títulos**: a receber e a pagar com a **competência** no período (o mês de `de` até `ate`; a
 *   competência é guardada para o contador, H.12), cancelados inclusive, com a observação interna.
 * - Da agência inteira: `finance.view` global (owner e admin); o gestor recebe 403. O cliente
 *   excluído pela LGPD sai como "Cliente excluído".
 * - Período de até 5 anos, `de` ≤ `ate` (`financeExportQuerySchema`): fora disso, 422 com o texto
 *   de `FINANCE_MESSAGES.exportRange`.
 *
 * O formato (BOM, `;`, vírgula decimal, datas `DD/MM/AAAA`, texto sem fórmula) é o das regras
 * puras de `src/shared/rules/finance-export.ts`.
 */

export interface FinanceCsvFile {
  kind: FinanceExportKind;
  filename: string;
  content: string;
  /** Linhas de dados (sem o cabeçalho). */
  rows: number;
}

function assertSeesWholeFinance(ctx: RequestContext): void {
  // "Vê o financeiro inteiro" = `finance.view` global na agência: a regra do `viewAny` das contas.
  assertCan(ctx, financeAccountPolicy, 'viewAny');
}

async function invoiceNumbers(db: DbOrTx): Promise<Map<number, string>> {
  const rows = await db
    .select({ id: financeInvoices.id, number: financeInvoices.number })
    .from(financeInvoices)
    .where(eq(financeInvoices.status, FinanceInvoiceStatus.Issued));
  return new Map(rows.map((row) => [row.id, row.number]));
}

async function movementRows(
  db: DbOrTx,
  query: FinanceExportQuery,
): Promise<FinanceMovementCsvRow[]> {
  const rows = await db
    .select({
      payment: financePayments,
      entry: financeEntries,
      categoryName: financeCategories.name,
      categoryKind: financeCategories.kind,
      accountName: financeAccounts.name,
      clientName: clients.name,
    })
    .from(financePayments)
    .innerJoin(financeEntries, eq(financeEntries.id, financePayments.entryId))
    .innerJoin(financeCategories, eq(financeCategories.id, financeEntries.categoryId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financePayments.accountId))
    .leftJoin(clients, eq(clients.id, financeEntries.clientId))
    .where(
      and(
        isNull(financePayments.voidedAt),
        gte(financePayments.paidOn, query.de),
        lte(financePayments.paidOn, query.ate),
      ),
    )
    .orderBy(asc(financePayments.paidOn), asc(financePayments.id));
  const numbers = await invoiceNumbers(db);
  return rows.map((row) => ({
    paidOn: row.payment.paidOn,
    direction: row.entry.direction,
    categoryName: row.categoryName,
    categoryKind: row.categoryKind,
    description: row.entry.description,
    partyName: row.clientName ?? row.entry.counterpartyName ?? FINANCE_ERASED_CLIENT_LABEL,
    code: row.entry.code,
    accountName: row.accountName,
    method: row.payment.method,
    principalCents: row.payment.principalCents,
    chargesCents: row.payment.chargesCents,
    discountCents: row.payment.discountCents,
    cashCents: row.payment.cashCents,
    competence: row.entry.competence,
    invoiceNumber: row.entry.invoiceId === null ? null : (numbers.get(row.entry.invoiceId) ?? null),
  }));
}

async function entryRows(db: DbOrTx, query: FinanceExportQuery): Promise<FinanceEntryCsvRow[]> {
  const rows = await db
    .select({
      entry: financeEntries,
      categoryName: financeCategories.name,
      categoryKind: financeCategories.kind,
      clientName: clients.name,
    })
    .from(financeEntries)
    .innerJoin(financeCategories, eq(financeCategories.id, financeEntries.categoryId))
    .leftJoin(clients, eq(clients.id, financeEntries.clientId))
    .where(
      and(
        gte(financeEntries.competence, monthOf(query.de)),
        lte(financeEntries.competence, query.ate),
      ),
    )
    .orderBy(
      asc(financeEntries.competence),
      asc(financeEntries.direction),
      asc(financeEntries.dueOn),
      asc(financeEntries.id),
    );
  const numbers = await invoiceNumbers(db);
  return rows.map(({ entry, categoryName, categoryKind, clientName }) => ({
    code: entry.code,
    direction: entry.direction,
    status: entry.status,
    partyName:
      entry.direction === 'receivable'
        ? (clientName ?? entry.counterpartyName ?? FINANCE_ERASED_CLIENT_LABEL)
        : (entry.counterpartyName ?? clientName ?? null),
    categoryName,
    categoryKind,
    description: entry.description,
    jobLabel: entry.jobLabel,
    competence: entry.competence,
    dueOn: entry.dueOn,
    amountCents: entry.amountCents,
    paidCents: entry.paidCents,
    paidOn: entry.paidOn,
    invoiceNumber: entry.invoiceId === null ? null : (numbers.get(entry.invoiceId) ?? null),
    invoiceWaivedReason: entry.invoiceWaivedReason,
    canceledOn: entry.canceledAt === null ? null : agencyToday(entry.canceledAt),
    cancelReason: entry.cancelReason,
    notes: entry.notes,
  }));
}

/**
 * O CSV pedido (`{ de, ate, tipo }` da query string ou da CLI). Entrada inválida → 422
 * (`ValidationError`); sem `finance.view` → 403.
 */
export async function exportFinanceCsv(
  ctx: RequestContext,
  input: unknown,
): Promise<FinanceCsvFile> {
  assertSeesWholeFinance(ctx);
  const query = parseInput(financeExportQuerySchema, input);
  return query.tipo === 'movimentos'
    ? exportMovementsCsv(ctx, query)
    : exportEntriesCsv(ctx, query);
}

/** Movimentos (regime de caixa) do período. */
export async function exportMovementsCsv(
  ctx: RequestContext,
  query: FinanceExportQuery,
): Promise<FinanceCsvFile> {
  assertSeesWholeFinance(ctx);
  const rows = await movementRows(getDb(), query);
  return {
    kind: 'movimentos',
    filename: financeCsvFilename('movimentos', query.de, query.ate),
    content: movementsCsv(rows),
    rows: rows.length,
  };
}

/** Títulos com a competência no período. */
export async function exportEntriesCsv(
  ctx: RequestContext,
  query: FinanceExportQuery,
): Promise<FinanceCsvFile> {
  assertSeesWholeFinance(ctx);
  const rows = await entryRows(getDb(), query);
  return {
    kind: 'titulos',
    filename: financeCsvFilename('titulos', query.de, query.ate),
    content: entriesCsv(rows),
    rows: rows.length,
  };
}
