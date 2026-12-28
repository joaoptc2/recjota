import 'server-only';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type {
  FinanceEntryRecord,
  FinanceFileRecord,
  FinanceInvoiceRecord,
  FinancePaymentRecord,
} from '@/server/authz/policies/records';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  financeAccounts,
  financeCategories,
  financeEntries,
  financeFiles,
  financeInvoices,
  financePayments,
} from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';

/**
 * Carregar os registros do financeiro por ULID **sem escopo de tenant** (a negativa vem da policy,
 * 403) e travar na ordem global do módulo (ESPEC-FASES-2-4, A.14 e H.9): fee → título → (pagamento
 * | nota | link | arquivo) → evento de cobrança → cliente. ULID malformado ou inexistente → 404,
 * sem consultar o banco no primeiro caso.
 *
 * O título é travado com `FOR UPDATE` (H.5): recebimento, estorno, edição, cancelamento e nota no
 * mesmo título ficam em fila. Várias linhas (nota com vários títulos) travam em ordem de `id`.
 */

export type FinanceEntryRow = typeof financeEntries.$inferSelect;
export type FinanceAccountRow = typeof financeAccounts.$inferSelect;
export type FinanceCategoryRow = typeof financeCategories.$inferSelect;
export type FinancePaymentRow = typeof financePayments.$inferSelect;
export type FinanceInvoiceRow = typeof financeInvoices.$inferSelect;
export type FinanceFileRow = typeof financeFiles.$inferSelect;

export interface LoadOptions {
  forUpdate?: boolean;
}

/** O registro que `financeEntryPolicy` recebe. */
export function entryRecordOf(entry: FinanceEntryRow): FinanceEntryRecord {
  return {
    direction: entry.direction,
    clientId: entry.clientId,
    status: entry.status,
    clientVisible: entry.clientVisible,
    anonymizedAt: entry.anonymizedAt,
  };
}

/** O registro que `financeInvoicePolicy` recebe. */
export function invoiceRecordOf(invoice: FinanceInvoiceRow): FinanceInvoiceRecord {
  return {
    clientId: invoice.clientId,
    status: invoice.status,
    visibleToClient: invoice.visibleToClient,
  };
}

/** Título por ULID (sem escopo). */
export async function findEntryByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
  options: LoadOptions = {},
): Promise<FinanceEntryRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.entryNotFound);
  }
  const query = db.select().from(financeEntries).where(eq(financeEntries.ulid, ulid)).limit(1);
  const [entry] = options.forUpdate ? await query.for('update') : await query;
  if (entry === undefined) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.entryNotFound);
  }
  return entry;
}

/** Título por id (relido dentro da transação, travado). */
export async function lockEntryById(db: DbOrTx, id: number): Promise<FinanceEntryRow> {
  const [entry] = await db
    .select()
    .from(financeEntries)
    .where(eq(financeEntries.id, id))
    .for('update')
    .limit(1);
  if (entry === undefined) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.entryNotFound);
  }
  return entry;
}

/** Vários títulos por ULID, travados em ordem de `id`. Faltou algum → 404. */
export async function lockEntriesByUlids(
  db: DbOrTx,
  ulids: readonly string[],
): Promise<FinanceEntryRow[]> {
  if (ulids.length === 0) {
    return [];
  }
  if (ulids.some((ulid) => !isUlid(ulid))) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.entryNotFound);
  }
  const rows = await db
    .select()
    .from(financeEntries)
    .where(inArray(financeEntries.ulid, [...ulids]))
    .orderBy(asc(financeEntries.id))
    .for('update');
  if (rows.length !== new Set(ulids).size) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.entryNotFound);
  }
  return rows;
}

/** Conta por ULID (sem escopo: é da agência). */
export async function findAccountByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
  options: LoadOptions = {},
): Promise<FinanceAccountRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.accountNotFound);
  }
  const query = db.select().from(financeAccounts).where(eq(financeAccounts.ulid, ulid)).limit(1);
  const [account] = options.forUpdate ? await query.for('update') : await query;
  if (account === undefined) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.accountNotFound);
  }
  return account;
}

/** Categoria por ULID. */
export async function findCategoryByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
  options: LoadOptions = {},
): Promise<FinanceCategoryRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.categoryNotFound);
  }
  const query = db
    .select()
    .from(financeCategories)
    .where(eq(financeCategories.ulid, ulid))
    .limit(1);
  const [category] = options.forUpdate ? await query.for('update') : await query;
  if (category === undefined) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.categoryNotFound);
  }
  return category;
}

/** Recebimento por ULID, com o título dele. */
export async function findPaymentByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<{ payment: FinancePaymentRow; entry: FinanceEntryRow }> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.paymentNotFound);
  }
  const [row] = await db
    .select({ payment: financePayments, entry: financeEntries })
    .from(financePayments)
    .innerJoin(financeEntries, eq(financeEntries.id, financePayments.entryId))
    .where(eq(financePayments.ulid, ulid))
    .limit(1);
  if (row === undefined) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.paymentNotFound);
  }
  return row;
}

/** O registro que `financePaymentPolicy` recebe. */
export function paymentRecordOf(
  payment: FinancePaymentRow,
  entry: FinanceEntryRow,
): FinancePaymentRecord {
  return { entry: entryRecordOf(entry), voidedAt: payment.voidedAt };
}

/** Nota por ULID (sem escopo). */
export async function findInvoiceByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
  options: LoadOptions = {},
): Promise<FinanceInvoiceRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.invoiceNotFound);
  }
  const query = db.select().from(financeInvoices).where(eq(financeInvoices.ulid, ulid)).limit(1);
  const [invoice] = options.forUpdate ? await query.for('update') : await query;
  if (invoice === undefined) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.invoiceNotFound);
  }
  return invoice;
}

/** Arquivo por ULID, com o dono (título ou nota). */
export async function findFileByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<{
  file: FinanceFileRow;
  entry: FinanceEntryRow | null;
  invoice: FinanceInvoiceRow | null;
}> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.fileNotFound);
  }
  const [file] = await db.select().from(financeFiles).where(eq(financeFiles.ulid, ulid)).limit(1);
  if (file === undefined) {
    throw new NotFoundError(FINANCE_CORE_MESSAGES.fileNotFound);
  }
  const [entry] =
    file.entryId === null
      ? [undefined]
      : await db.select().from(financeEntries).where(eq(financeEntries.id, file.entryId)).limit(1);
  const [invoice] =
    file.invoiceId === null
      ? [undefined]
      : await db
          .select()
          .from(financeInvoices)
          .where(eq(financeInvoices.id, file.invoiceId))
          .limit(1);
  return { file, entry: entry ?? null, invoice: invoice ?? null };
}

/** O registro que `financeFilePolicy` recebe. */
export function fileRecordOf(
  file: FinanceFileRow,
  entry: FinanceEntryRow | null,
  invoice: FinanceInvoiceRow | null,
): FinanceFileRecord {
  return {
    entry: entry === null ? null : entryRecordOf(entry),
    invoice: invoice === null ? null : invoiceRecordOf(invoice),
    visibleToClient: file.visibleToClient,
  };
}

/** Os recebimentos não estornados do título (para a data do último e a conferência). */
export async function activePaymentsOf(
  db: DbOrTx,
  entryId: number,
): Promise<Array<{ paidOn: string; principalCents: number }>> {
  const rows = await db
    .select({
      paidOn: financePayments.paidOn,
      principalCents: financePayments.principalCents,
      voidedAt: financePayments.voidedAt,
    })
    .from(financePayments)
    .where(and(eq(financePayments.entryId, entryId)));
  return rows
    .filter((row) => row.voidedAt === null)
    .map((row) => ({ paidOn: row.paidOn, principalCents: Number(row.principalCents) }));
}
