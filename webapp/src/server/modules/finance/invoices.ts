import 'server-only';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { financeEntryPolicy, financeInvoicePolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, withTransaction } from '@/server/db/client';
import { financeEntries, financeInvoices } from '@/server/db/schema';
import { ConflictError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { findClientByUlid } from '@/server/modules/clients/queries';
import {
  FinanceEntryStatus,
  FinanceEventEntity,
  FinanceEventType,
  FinanceInvoiceStatus,
} from '@/shared/enums';
import { FINANCE_MESSAGES, invoiceCoverageWarning } from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import {
  financeInvoiceCancelSchema,
  financeInvoiceClearWaiverSchema,
  financeInvoiceSchema,
  financeInvoiceWaiveSchema,
} from '@/shared/schemas/finance';
import { financeActor, recordFinanceEvent } from './events';
import {
  entryRecordOf,
  type FinanceEntryRow,
  type FinanceInvoiceRow,
  findEntryByUlid,
  findInvoiceByUlid,
  invoiceRecordOf,
  lockEntriesByUlids,
  lockEntryById,
} from './records';
import { assertManagesEntry, assertSeesEntry, clientUlidOf, isUniqueViolation } from './shared';

/**
 * Notas fiscais (NFS-e do Emissor Nacional, que o webapp não emite; ESPEC-FASES-2-4, H.2.2-G e
 * H.5; passo F4-3): **Registrar nota emitida** (uma nota cobre um ou vários títulos a receber do
 * mesmo cliente), cancelar a nota, **Nota não exigida** (com motivo) e desfazer. Só
 * `finance.manage` (owner e admin).
 *
 * - O número é único entre as notas emitidas (`finance_invoices_number_issued_unique`) e a chave de
 *   acesso também; a cancelada libera os dois. Conferidos antes e pela violação do índice.
 * - Soma dos títulos diferente do valor da nota só avisa (`invoiceCoverageWarning`).
 * - Ordem das travas (A.14): os títulos (em ordem de `id`) e depois a nota.
 * - O PDF e o XML da nota entram depois, pelo envio de arquivos (`files.ts`, alvo `finance_invoice`).
 */

const NUMBER_UNIQUE = 'finance_invoices_number_issued_unique';
const ACCESS_KEY_UNIQUE = 'finance_invoices_access_key_issued_unique';

async function withUniqueGuard<T>(number: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isUniqueViolation(error, NUMBER_UNIQUE)) {
      throw ValidationError.field('number', FINANCE_CORE_MESSAGES.invoiceNumberTaken(number));
    }
    if (isUniqueViolation(error, ACCESS_KEY_UNIQUE)) {
      throw ValidationError.field('accessKey', FINANCE_CORE_MESSAGES.invoiceAccessKeyTaken);
    }
    throw error;
  }
}

async function assertNumberFree(db: DbOrTx, number: string, accessKey: string | null) {
  const [byNumber] = await db
    .select({ id: financeInvoices.id })
    .from(financeInvoices)
    .where(
      and(
        eq(financeInvoices.number, number),
        eq(financeInvoices.status, FinanceInvoiceStatus.Issued),
      ),
    )
    .limit(1);
  if (byNumber !== undefined) {
    throw ValidationError.field('number', FINANCE_CORE_MESSAGES.invoiceNumberTaken(number));
  }
  if (accessKey !== null) {
    const [byKey] = await db
      .select({ id: financeInvoices.id })
      .from(financeInvoices)
      .where(
        and(
          eq(financeInvoices.accessKey, accessKey),
          eq(financeInvoices.status, FinanceInvoiceStatus.Issued),
        ),
      )
      .limit(1);
    if (byKey !== undefined) {
      throw ValidationError.field('accessKey', FINANCE_CORE_MESSAGES.invoiceAccessKeyTaken);
    }
  }
}

function codeOf(entry: FinanceEntryRow): string {
  return entry.code ?? entry.description;
}

async function numbersByInvoice(
  db: DbOrTx,
  entries: readonly FinanceEntryRow[],
): Promise<Map<number, string>> {
  const ids = [...new Set(entries.map((entry) => entry.invoiceId).filter((id) => id !== null))];
  if (ids.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({ id: financeInvoices.id, number: financeInvoices.number })
    .from(financeInvoices)
    .where(inArray(financeInvoices.id, ids as number[]));
  return new Map(rows.map((row) => [row.id, row.number]));
}

export interface RegisteredInvoice {
  invoice: FinanceInvoiceRow;
  message: string;
  /** Soma dos títulos ≠ valor da nota (não bloqueia). */
  warning: string | null;
}

/** **Registrar nota emitida**. */
export async function registerInvoice(
  ctx: RequestContext,
  input: unknown,
): Promise<RegisteredInvoice> {
  assertCan(ctx, financeInvoicePolicy, 'create');
  const actor = requireContextUser(ctx);
  const data = parseInput(financeInvoiceSchema, input);
  let client: Awaited<ReturnType<typeof findClientByUlid>>;
  try {
    client = await findClientByUlid(data.clientUlid);
  } catch (error) {
    if (error instanceof NotFoundError) {
      throw ValidationError.field('clientUlid', FINANCE_CORE_MESSAGES.clientNotFound);
    }
    throw error;
  }
  return withUniqueGuard(data.number, () =>
    withTransaction(async (tx) => {
      let entries: FinanceEntryRow[];
      try {
        entries = await lockEntriesByUlids(tx, data.entryUlids);
      } catch (error) {
        if (error instanceof NotFoundError) {
          throw ValidationError.field('entryUlids', FINANCE_MESSAGES.staleForm);
        }
        throw error;
      }
      for (const entry of entries) {
        assertCan(ctx, financeEntryPolicy, 'view', entryRecordOf(entry));
        if (entry.direction !== 'receivable') {
          throw ValidationError.field(
            'entryUlids',
            FINANCE_CORE_MESSAGES.invoiceEntryNotReceivable,
          );
        }
        if (entry.clientId !== client.id) {
          throw ValidationError.field('entryUlids', FINANCE_CORE_MESSAGES.invoiceEntryOtherClient);
        }
        assertManagesEntry(ctx, entry);
        if (entry.status === FinanceEntryStatus.Canceled) {
          throw ValidationError.field(
            'entryUlids',
            FINANCE_CORE_MESSAGES.invoiceEntryCanceled(codeOf(entry)),
          );
        }
      }
      const taken = await numbersByInvoice(tx, entries);
      for (const entry of entries) {
        if (entry.invoiceId !== null) {
          throw new ConflictError(
            FINANCE_CORE_MESSAGES.invoiceEntryTaken(
              codeOf(entry),
              taken.get(entry.invoiceId) ?? '',
            ),
          );
        }
      }
      await assertNumberFree(tx, data.number, data.accessKey);
      const [invoice] = await tx
        .insert(financeInvoices)
        .values({
          clientId: client.id,
          number: data.number,
          accessKey: data.accessKey,
          verificationUrl: data.verificationUrl,
          issuedOn: data.issuedOn,
          amountCents: data.amount,
          taxesNote: data.taxesNote,
          visibleToClient: data.visibleToClient,
          recordedBy: actor.id,
        })
        .returning();
      if (invoice === undefined) {
        throw new Error('Não foi possível gravar a nota.');
      }
      await tx
        .update(financeEntries)
        .set({ invoiceId: invoice.id, invoiceWaivedReason: null, updatedBy: actor.id })
        .where(
          inArray(
            financeEntries.id,
            entries.map((entry) => entry.id),
          ),
        );
      const actorInfo = financeActor(ctx);
      await recordFinanceEvent(tx, {
        entity: FinanceEventEntity.Invoice,
        entityUlid: invoice.ulid,
        clientUlid: client.ulid,
        event: FinanceEventType.InvoiceRegistered,
        actor: actorInfo,
        after: {
          number: invoice.number,
          issuedOn: invoice.issuedOn,
          amountCents: Number(invoice.amountCents),
          entryUlids: entries.map((entry) => entry.ulid).join(','),
        },
      });
      for (const entry of entries) {
        await recordFinanceEvent(tx, {
          entity: FinanceEventEntity.Entry,
          entityUlid: entry.ulid,
          clientUlid: client.ulid,
          event: FinanceEventType.InvoiceRegistered,
          actor: actorInfo,
          after: { invoiceUlid: invoice.ulid, number: invoice.number },
        });
      }
      const entriesCents = entries.reduce((sum, entry) => sum + Number(entry.amountCents), 0);
      return {
        invoice,
        message: FINANCE_MESSAGES.invoiceRegistered(invoice.number),
        warning: invoiceCoverageWarning(data.amount, entriesCents),
      };
    }),
  );
}

/** Cancelar a nota (motivo obrigatório): os títulos dela voltam para "sem nota". */
export async function cancelInvoice(
  ctx: RequestContext,
  input: unknown,
): Promise<{ invoice: FinanceInvoiceRow; message: string }> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financeInvoiceCancelSchema, input);
  const found = await findInvoiceByUlid(data.invoiceUlid);
  assertCan(ctx, financeInvoicePolicy, 'view', invoiceRecordOf(found));
  if (found.status === FinanceInvoiceStatus.Canceled) {
    throw new ConflictError(FINANCE_CORE_MESSAGES.invoiceAlreadyCanceled);
  }
  assertCan(ctx, financeInvoicePolicy, 'cancel', invoiceRecordOf(found));
  return withTransaction(async (tx) => {
    const covered = await tx
      .select()
      .from(financeEntries)
      .where(eq(financeEntries.invoiceId, found.id))
      .orderBy(asc(financeEntries.id))
      .for('update');
    const invoice = await findInvoiceByUlid(data.invoiceUlid, tx, { forUpdate: true });
    if (invoice.status === FinanceInvoiceStatus.Canceled) {
      throw new ConflictError(FINANCE_CORE_MESSAGES.invoiceAlreadyCanceled);
    }
    const [canceled] = await tx
      .update(financeInvoices)
      .set({
        status: FinanceInvoiceStatus.Canceled,
        canceledAt: new Date(),
        cancelReason: data.reason,
      })
      .where(eq(financeInvoices.id, invoice.id))
      .returning();
    if (canceled === undefined) {
      throw new Error('Não foi possível cancelar a nota.');
    }
    if (covered.length > 0) {
      await tx
        .update(financeEntries)
        .set({ invoiceId: null, updatedBy: actor.id })
        .where(eq(financeEntries.invoiceId, invoice.id));
    }
    const clientUlid = await clientUlidOf(tx, invoice.clientId);
    const actorInfo = financeActor(ctx);
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Invoice,
      entityUlid: invoice.ulid,
      clientUlid,
      event: FinanceEventType.InvoiceCanceled,
      actor: actorInfo,
      before: { status: invoice.status },
      after: { status: canceled.status, number: canceled.number },
      reason: data.reason,
    });
    for (const entry of covered) {
      await recordFinanceEvent(tx, {
        entity: FinanceEventEntity.Entry,
        entityUlid: entry.ulid,
        clientUlid,
        event: FinanceEventType.InvoiceCanceled,
        actor: actorInfo,
        before: { invoiceUlid: invoice.ulid, number: invoice.number },
        after: { invoiceUlid: null },
        reason: data.reason,
      });
    }
    return { invoice: canceled, message: FINANCE_CORE_MESSAGES.invoiceCanceled(canceled.number) };
  });
}

/** **Nota não exigida** (motivo obrigatório), só no a receber sem nota. */
export async function waiveInvoice(
  ctx: RequestContext,
  input: unknown,
): Promise<{ entry: FinanceEntryRow; message: string }> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financeInvoiceWaiveSchema, input);
  const found = await findEntryByUlid(data.entryUlid);
  assertSeesEntry(ctx, found);
  return withTransaction(async (tx) => {
    const entry = await lockEntryById(tx, found.id);
    assertManagesEntry(ctx, entry);
    if (entry.direction !== 'receivable') {
      throw new ConflictError(FINANCE_CORE_MESSAGES.invoiceNeedsReceivable);
    }
    if (entry.invoiceId !== null) {
      const numbers = await numbersByInvoice(tx, [entry]);
      throw new ConflictError(
        FINANCE_CORE_MESSAGES.invoiceWaiveHasInvoice(numbers.get(entry.invoiceId) ?? ''),
      );
    }
    const [after] = await tx
      .update(financeEntries)
      .set({ invoiceWaivedReason: data.reason, updatedBy: actor.id })
      .where(eq(financeEntries.id, entry.id))
      .returning();
    if (after === undefined) {
      throw new Error('Não foi possível gravar.');
    }
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Entry,
      entityUlid: after.ulid,
      clientUlid: await clientUlidOf(tx, after.clientId),
      event: FinanceEventType.InvoiceWaived,
      actor: financeActor(ctx),
      after: { invoiceWaived: true },
      reason: data.reason,
    });
    return { entry: after, message: FINANCE_CORE_MESSAGES.invoiceWaived };
  });
}

/** Desfazer o "Nota não exigida" (volta para "Recebimentos sem nota"). */
export async function clearInvoiceWaiver(
  ctx: RequestContext,
  input: unknown,
): Promise<{ entry: FinanceEntryRow; message: string }> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financeInvoiceClearWaiverSchema, input);
  const found = await findEntryByUlid(data.entryUlid);
  assertSeesEntry(ctx, found);
  return withTransaction(async (tx) => {
    const entry = await lockEntryById(tx, found.id);
    assertManagesEntry(ctx, entry);
    if (entry.invoiceWaivedReason === null) {
      return { entry, message: FINANCE_CORE_MESSAGES.invoiceWaiverCleared };
    }
    const [after] = await tx
      .update(financeEntries)
      .set({ invoiceWaivedReason: null, updatedBy: actor.id })
      .where(and(eq(financeEntries.id, entry.id), ne(financeEntries.direction, 'payable')))
      .returning();
    const result = after ?? entry;
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Entry,
      entityUlid: result.ulid,
      clientUlid: await clientUlidOf(tx, result.clientId),
      event: FinanceEventType.Updated,
      actor: financeActor(ctx),
      before: { invoiceWaived: true },
      after: { invoiceWaived: false },
    });
    return { entry: result, message: FINANCE_CORE_MESSAGES.invoiceWaiverCleared };
  });
}
