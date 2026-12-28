import 'server-only';
import { and, eq, ne, sql } from 'drizzle-orm';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { financeEntryPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, getDb, type Transaction, withTransaction } from '@/server/db/client';
import { financeAccounts, financeCategories, financeEntries, galleries } from '@/server/db/schema';
import { nextDocumentNumber } from '@/server/lib/document-sequences';
import { ConflictError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { newUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { findClientByUlid } from '@/server/modules/clients/queries';
import {
  DocumentSequenceScope,
  type FinanceDirection,
  FinanceEntryStatus,
  FinanceEventEntity,
  FinanceEventType,
} from '@/shared/enums';
import { formatDocumentNumber } from '@/shared/rules/document-number';
import {
  amountChangeProblem,
  cardDueDate,
  categoryAllowedFor,
  categoryMismatchMessage,
  installmentPlan,
  planCancel,
} from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import {
  financeEntryCancelSchema,
  financeEntryCreateSchema,
  financeEntryReopenSchema,
  financeEntryUpdateSchema,
} from '@/shared/schemas/finance';
import { activeAccountForForm } from './accounts';
import {
  changedFields,
  entrySnapshot,
  type FinanceActor,
  financeActor,
  recordFinanceEvent,
} from './events';
import {
  type FinanceAccountRow,
  type FinanceCategoryRow,
  type FinanceEntryRow,
  findCategoryByUlid,
  findEntryByUlid,
  lockEntryById,
} from './records';
import { assertClientActive, assertManagesEntry, assertSeesEntry, clientUlidOf } from './shared';

/**
 * Títulos a receber e a pagar (ESPEC-FASES-2-4, H.2.2-C/F, H.3.1 e H.5; passo F4-3): criar (um
 * título ou um plano de até 36 parcelas), editar, cancelar e reabrir. Autoriza `financeEntryPolicy`
 * (`finance.manage`: owner e admin; o a receber no cliente alcançado). Título nunca é apagado pela
 * tela: sai cancelado (a única exclusão é a LGPD).
 *
 * - **Código** do a receber ("2026/0123"): `nextDocumentNumber(tx, 'receivable')` na mesma
 *   transação e só depois de todas as validações. A sequência é uma linha travada (não `SEQUENCE`):
 *   um rollback devolve o número, então 50 lançamentos em paralelo saem sem buraco e sem repetir. O
 *   a pagar não tem código.
 * - **Plano**: `installmentPlan` (soma exata, centavos extras nas primeiras parcelas, sinal em %),
 *   um `installment_group` (ULID) comum e os números na ordem.
 * - **Cartão** (F-D14): só no a pagar; o vencimento é o da fatura (`cardDueDate` sobre a data da
 *   compra).
 * - **Edição** com a versão lida (`lock_version`, 409 com o estado atual); valor novo só em aberto e
 *   acima do que já entrou. Mudar o vencimento reabre as etapas da régua (a chave do lembrete leva
 *   o vencimento).
 * - **Cancelar** exige motivo; com recebimento parcial cancela o saldo (o recebido fica); pago
 *   recusa (estorne antes). **Reabrir** exige motivo.
 * - Toda mudança grava `finance_events` (entidade `entry`) na mesma transação.
 */

async function clientForForm(ulid: string) {
  try {
    return await findClientByUlid(ulid);
  } catch (error) {
    if (error instanceof NotFoundError) {
      throw ValidationError.field('clientUlid', FINANCE_CORE_MESSAGES.clientNotFound);
    }
    throw error;
  }
}

async function categoryForForm(
  db: DbOrTx,
  ulid: string,
  direction: FinanceDirection,
  current?: number,
): Promise<FinanceCategoryRow> {
  let category: FinanceCategoryRow;
  try {
    category = await findCategoryByUlid(ulid, db);
  } catch (error) {
    if (error instanceof NotFoundError) {
      throw ValidationError.field('categoryUlid', FINANCE_CORE_MESSAGES.categoryNotFound);
    }
    throw error;
  }
  if (category.archivedAt !== null && category.id !== current) {
    throw ValidationError.field('categoryUlid', FINANCE_CORE_MESSAGES.categoryArchived);
  }
  if (!categoryAllowedFor(direction, category.kind)) {
    throw ValidationError.field(
      'categoryUlid',
      categoryMismatchMessage(category.name, category.kind, direction),
    );
  }
  return category;
}

async function accountForEntry(
  db: DbOrTx,
  ulid: string | null,
  direction: FinanceDirection,
  current?: number | null,
): Promise<FinanceAccountRow | null> {
  if (ulid === null) {
    return null;
  }
  let account: FinanceAccountRow;
  try {
    account = await activeAccountForForm(db, ulid);
  } catch (error) {
    const [same] =
      current === undefined || current === null
        ? []
        : await db.select().from(financeAccounts).where(eq(financeAccounts.id, current)).limit(1);
    if (same !== undefined && same.ulid === ulid) {
      account = same;
    } else {
      throw error;
    }
  }
  if (account.kind === 'card' && direction === 'receivable') {
    throw ValidationError.field('accountUlid', FINANCE_CORE_MESSAGES.cardOnlyForPayables);
  }
  return account;
}

async function ulidsOf(
  db: DbOrTx,
  entry: FinanceEntryRow,
): Promise<{ categoryUlid: string | null; accountUlid: string | null }> {
  const [category] = await db
    .select({ ulid: financeCategories.ulid })
    .from(financeCategories)
    .where(eq(financeCategories.id, entry.categoryId))
    .limit(1);
  const [account] =
    entry.accountId === null
      ? []
      : await db
          .select({ ulid: financeAccounts.ulid })
          .from(financeAccounts)
          .where(eq(financeAccounts.id, entry.accountId))
          .limit(1);
  return { categoryUlid: category?.ulid ?? null, accountUlid: account?.ulid ?? null };
}

export interface CreatedEntries {
  entries: FinanceEntryRow[];
  message: string;
}

/**
 * **Novo a receber** / **Novo a pagar**: um título ou um plano de parcelas (`installments` > 1,
 * que é o `createInstallmentPlan`).
 */
export async function createEntry(ctx: RequestContext, input: unknown): Promise<CreatedEntries> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financeEntryCreateSchema, input);
  const client = data.clientUlid === null ? null : await clientForForm(data.clientUlid);
  assertCan(ctx, financeEntryPolicy, 'create', {
    direction: data.direction,
    clientId: client?.id ?? null,
  });
  const db = getDb();
  const category = await categoryForForm(db, data.categoryUlid, data.direction);
  const account = await accountForEntry(db, data.accountUlid, data.direction);
  const firstDueOn =
    account?.kind === 'card'
      ? cardDueDate(
          data.spentOn ?? data.firstDueOn,
          account.cardClosingDay ?? 1,
          account.cardDueDay ?? 1,
        )
      : data.firstDueOn;
  const plan = installmentPlan({
    totalCents: data.amount,
    count: data.installments,
    downPaymentBps: data.downPaymentPercent,
    firstDueOn,
    interval: data.interval,
  });
  const group = plan.length > 1 ? newUlid() : null;
  const receivable = data.direction === 'receivable';

  const entries = await withTransaction(async (tx) => {
    const activeClient = client === null ? null : await assertClientActive(tx, client.id);
    const created: FinanceEntryRow[] = [];
    for (const part of plan) {
      // A numeração é a última coisa antes de cada linha (validações já feitas, sem I/O externo).
      const number = receivable
        ? await nextDocumentNumber(tx, DocumentSequenceScope.Receivable)
        : null;
      const [row] = await tx
        .insert(financeEntries)
        .values({
          direction: data.direction,
          status: FinanceEntryStatus.Open,
          code:
            number === null
              ? null
              : formatDocumentNumber(DocumentSequenceScope.Receivable, number.year, number.seq),
          codeYear: number?.year ?? null,
          codeSeq: number?.seq ?? null,
          clientId: client?.id ?? null,
          counterpartyName: data.counterpartyName,
          categoryId: category.id,
          accountId: account?.id ?? null,
          competence: data.competence,
          dueOn: part.dueOn,
          description: data.description,
          notes: data.notes,
          jobLabel: data.jobLabel,
          amountCents: part.amountCents,
          installmentGroup: group,
          installmentNumber: group === null ? null : part.number,
          installmentCount: group === null ? null : part.count,
          paymentMethod: data.paymentMethod,
          boletoUrl: group === null ? data.boletoUrl : null,
          boletoLine: group === null ? data.boletoLine : null,
          clientVisible: receivable ? data.clientVisible : false,
          createdBy: actor.id,
          updatedBy: actor.id,
        })
        .returning();
      if (row === undefined) {
        throw new Error('Não foi possível gravar o título.');
      }
      await recordFinanceEvent(tx, {
        entity: FinanceEventEntity.Entry,
        entityUlid: row.ulid,
        clientUlid: activeClient?.ulid ?? null,
        event: FinanceEventType.Created,
        actor: financeActor(ctx),
        after: entrySnapshot(row, {
          categoryUlid: category.ulid,
          accountUlid: account?.ulid ?? null,
        }),
      });
      created.push(row);
    }
    return created;
  });
  return {
    entries,
    message:
      entries.length > 1
        ? FINANCE_CORE_MESSAGES.planCreated(entries.length)
        : FINANCE_CORE_MESSAGES.entryCreated(data.direction),
  };
}

/** O plano de parcelas (H.5: `createInstallmentPlan`): o mesmo caso de uso, com N parcelas. */
export const createInstallmentPlan = createEntry;

function conflictFor(entry: FinanceEntryRow): ConflictError {
  return new ConflictError(
    FINANCE_CORE_MESSAGES.entryConflict(Number(entry.paidCents), Number(entry.amountCents)),
  );
}

/** Editar o título (com a versão lida). */
export async function updateEntry(
  ctx: RequestContext,
  input: unknown,
): Promise<{ entry: FinanceEntryRow; message: string }> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financeEntryUpdateSchema, input);
  const found = await findEntryByUlid(data.entryUlid);
  assertSeesEntry(ctx, found);
  const entry = await withTransaction(async (tx) => {
    const before = await lockEntryById(tx, found.id);
    assertManagesEntry(ctx, before);
    if (before.status === FinanceEntryStatus.Canceled) {
      throw new ConflictError(FINANCE_CORE_MESSAGES.entryCanceledEdit);
    }
    if (before.lockVersion !== data.lockVersion) {
      throw conflictFor(before);
    }
    if (data.amount !== Number(before.amountCents)) {
      const problem = amountChangeProblem({
        status: before.status,
        paidCents: Number(before.paidCents),
        newAmountCents: data.amount,
      });
      if (problem !== null) {
        throw ValidationError.field('amount', problem);
      }
    }
    const category = await categoryForForm(
      tx,
      data.categoryUlid,
      before.direction,
      before.categoryId,
    );
    const account = await accountForEntry(tx, data.accountUlid, before.direction, before.accountId);
    const receivable = before.direction === 'receivable';
    const [after] = await tx
      .update(financeEntries)
      .set({
        counterpartyName: data.counterpartyName,
        categoryId: category.id,
        accountId: account?.id ?? null,
        description: data.description,
        notes: data.notes,
        jobLabel: data.jobLabel,
        amountCents: data.amount,
        competence: data.competence,
        dueOn: data.dueOn,
        clientVisible: receivable ? data.clientVisible : false,
        boletoUrl: data.boletoUrl,
        boletoLine: data.boletoLine,
        paymentMethod: data.paymentMethod,
        updatedBy: actor.id,
      })
      .where(eq(financeEntries.id, before.id))
      .returning();
    if (after === undefined) {
      throw new Error('Não foi possível gravar o título.');
    }
    await recordEntryChanges(ctx, tx, before, after);
    return after;
  });
  return { entry, message: FINANCE_CORE_MESSAGES.entrySaved };
}

/** Os eventos de uma edição: valor, vencimento e o resto (com a lista dos textos mudados). */
async function recordEntryChanges(
  ctx: RequestContext,
  tx: DbOrTx,
  before: FinanceEntryRow,
  after: FinanceEntryRow,
): Promise<void> {
  const clientUlid = await clientUlidOf(tx, after.clientId);
  const actor = financeActor(ctx);
  const base = { entity: FinanceEventEntity.Entry, entityUlid: after.ulid, clientUlid, actor };
  if (Number(before.amountCents) !== Number(after.amountCents)) {
    await recordFinanceEvent(tx, {
      ...base,
      event: FinanceEventType.AmountChanged,
      before: { amountCents: Number(before.amountCents) },
      after: { amountCents: Number(after.amountCents) },
    });
  }
  if (before.dueOn !== after.dueOn) {
    await recordFinanceEvent(tx, {
      ...base,
      event: FinanceEventType.DueDateChanged,
      before: { dueOn: before.dueOn },
      after: { dueOn: after.dueOn },
    });
  }
  const beforeRefs = await ulidsOf(tx, before);
  const afterRefs = await ulidsOf(tx, after);
  const { amountCents: _a, dueOn: _d, ...rawBefore } = entrySnapshot(before, beforeRefs);
  const { amountCents: _b, dueOn: _e, ...rawAfter } = entrySnapshot(after, afterRefs);
  const texts = (
    ['description', 'notes', 'jobLabel', 'counterpartyName', 'boletoUrl', 'boletoLine'] as const
  ).filter((field) => (before[field] ?? null) !== (after[field] ?? null));
  if (before.paymentMethod !== after.paymentMethod) {
    rawBefore.paymentMethod = before.paymentMethod;
    rawAfter.paymentMethod = after.paymentMethod;
  }
  const diff = changedFields(rawBefore, rawAfter);
  if (diff !== null || texts.length > 0) {
    await recordFinanceEvent(tx, {
      ...base,
      event: FinanceEventType.Updated,
      before: diff?.before ?? null,
      after: {
        ...(diff?.after ?? {}),
        ...(texts.length > 0 ? { textFieldsChanged: texts.join(',') } : {}),
      },
    });
  }
}

export interface CancelEntryCore {
  /** O título travado (`lockEntryById`) antes da chamada. */
  before: FinanceEntryRow;
  reason: string;
  actor: FinanceActor;
  /** Quem cancelou (`canceled_by`/`updated_by`); `null` na rotina ou no envio do cliente. */
  userId: number | null;
}

/**
 * O núcleo de **cancelar** um título já travado (sem policy nem versão): cancela o saldo e grava o
 * evento "Cancelado". Usado pela tela (`cancelEntry`) e pela galeria (ESPEC-FASE-5, G.4: reabrir a
 * seleção ou a rede de segurança de uma escolha nova cancelam a cobrança das extras em aberto).
 */
export async function cancelEntryInTx(
  tx: Transaction,
  core: CancelEntryCore,
): Promise<{ after: FinanceEntryRow; partial: boolean; canceledBalanceCents: number }> {
  const { before } = core;
  const plan = planCancel({
    status: before.status,
    amountCents: Number(before.amountCents),
    paidCents: Number(before.paidCents),
  });
  if (!plan.ok) {
    throw new ConflictError(plan.message);
  }
  FinanceEntryStatus.assertCanTransitionTo(before.status, FinanceEntryStatus.Canceled);
  const [after] = await tx
    .update(financeEntries)
    .set({
      status: FinanceEntryStatus.Canceled,
      canceledAt: sql`now()`,
      canceledBy: core.userId,
      cancelReason: core.reason,
      updatedBy: core.userId,
    })
    .where(eq(financeEntries.id, before.id))
    .returning();
  if (after === undefined) {
    throw new Error('Não foi possível cancelar o título.');
  }
  await recordFinanceEvent(tx, {
    entity: FinanceEventEntity.Entry,
    entityUlid: after.ulid,
    clientUlid: await clientUlidOf(tx, after.clientId),
    event: FinanceEventType.Canceled,
    actor: core.actor,
    before: { status: before.status, paidCents: Number(before.paidCents) },
    after: {
      status: after.status,
      paidCents: Number(after.paidCents),
      canceledBalanceCents: plan.canceledBalanceCents,
    },
    reason: core.reason,
  });
  return { after, partial: plan.partial, canceledBalanceCents: plan.canceledBalanceCents };
}

/** **Cancelar** (motivo obrigatório; com recebimento parcial, cancela o saldo). */
export async function cancelEntry(
  ctx: RequestContext,
  input: unknown,
): Promise<{ entry: FinanceEntryRow; message: string }> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financeEntryCancelSchema, input);
  const found = await findEntryByUlid(data.entryUlid);
  assertSeesEntry(ctx, found);
  const result = await withTransaction(async (tx) => {
    const before = await lockEntryById(tx, found.id);
    assertManagesEntry(ctx, before);
    const plan = planCancel({
      status: before.status,
      amountCents: Number(before.amountCents),
      paidCents: Number(before.paidCents),
    });
    if (!plan.ok) {
      throw new ConflictError(plan.message);
    }
    if (before.lockVersion !== data.lockVersion) {
      throw conflictFor(before);
    }
    return cancelEntryInTx(tx, {
      before,
      reason: data.reason,
      actor: financeActor(ctx),
      userId: actor.id,
    });
  });
  return {
    entry: result.after,
    message: result.partial
      ? FINANCE_CORE_MESSAGES.entryCanceledPartial(
          Number(result.after.paidCents),
          result.canceledBalanceCents,
        )
      : FINANCE_CORE_MESSAGES.entryCanceled,
  };
}

const OPEN_EXTRAS_UNIQUE = 'finance_entries_gallery_open_extras_unique';

function isOpenExtrasConflict(error: unknown): boolean {
  for (let current: unknown = error; current; current = (current as { cause?: unknown }).cause) {
    const pg = current as { code?: unknown; constraint?: unknown; constraint_name?: unknown };
    if (pg.code === '23505') {
      return pg.constraint === OPEN_EXTRAS_UNIQUE || pg.constraint_name === OPEN_EXTRAS_UNIQUE;
    }
  }
  return false;
}

/** 409 "A galeria '{título}' já tem outra cobrança de extras em aberto ({código})…". */
async function openExtrasConflict(db: DbOrTx, entry: FinanceEntryRow): Promise<ConflictError> {
  const [other] = await db
    .select({ code: financeEntries.code, title: galleries.title })
    .from(financeEntries)
    .innerJoin(galleries, eq(galleries.id, financeEntries.galleryId))
    .where(
      and(
        eq(financeEntries.galleryId, entry.galleryId ?? 0),
        eq(financeEntries.clientId, entry.clientId ?? 0),
        eq(financeEntries.status, FinanceEntryStatus.Open),
        ne(financeEntries.id, entry.id),
      ),
    )
    .limit(1);
  return new ConflictError(
    GALLERY_MESSAGES.entryOpenExtrasConflict(other?.title ?? 'da cobrança', other?.code ?? '—'),
  );
}

async function assertNoOtherOpenExtras(tx: Transaction, entry: FinanceEntryRow): Promise<void> {
  const [other] = await tx
    .select({ id: financeEntries.id })
    .from(financeEntries)
    .where(
      and(
        eq(financeEntries.galleryId, entry.galleryId ?? 0),
        eq(financeEntries.status, FinanceEntryStatus.Open),
        ne(financeEntries.id, entry.id),
      ),
    )
    .limit(1);
  if (other !== undefined) {
    throw await openExtrasConflict(tx, entry);
  }
}

/** **Reabrir** o título cancelado (motivo obrigatório). */
export async function reopenEntry(
  ctx: RequestContext,
  input: unknown,
): Promise<{ entry: FinanceEntryRow; message: string }> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financeEntryReopenSchema, input);
  const found = await findEntryByUlid(data.entryUlid);
  assertSeesEntry(ctx, found);
  const entry = await withTransaction(async (tx) => {
    const before = await lockEntryById(tx, found.id);
    assertManagesEntry(ctx, before);
    if (before.status !== FinanceEntryStatus.Canceled) {
      throw new ConflictError(
        'Este título não está cancelado. Atualize a página para ver a situação atual.',
      );
    }
    if (before.lockVersion !== data.lockVersion) {
      throw conflictFor(before);
    }
    FinanceEntryStatus.assertCanTransitionTo(before.status, FinanceEntryStatus.Open);
    if (before.galleryId !== null) {
      // ESPEC-FASE-5, G.4: uma galeria tem no máximo uma cobrança de extras em aberto.
      await assertNoOtherOpenExtras(tx, before);
    }
    const [after] = await tx
      .update(financeEntries)
      .set({
        status: FinanceEntryStatus.Open,
        canceledAt: null,
        canceledBy: null,
        cancelReason: null,
        updatedBy: actor.id,
      })
      .where(eq(financeEntries.id, before.id))
      .returning()
      .catch(async (error: unknown) => {
        if (isOpenExtrasConflict(error) && before.galleryId !== null) {
          throw await openExtrasConflict(getDb(), before);
        }
        throw error;
      });
    if (after === undefined) {
      throw new Error('Não foi possível reabrir o título.');
    }
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Entry,
      entityUlid: after.ulid,
      clientUlid: await clientUlidOf(tx, after.clientId),
      event: FinanceEventType.Reopened,
      actor: financeActor(ctx),
      before: { status: before.status },
      after: { status: after.status },
      reason: data.reason,
    });
    return after;
  });
  return { entry, message: FINANCE_CORE_MESSAGES.entryReopened };
}

/** **Definir vencimento** da parcela "na entrega" (F4-8): o caso de uso mora em `from-quote.ts`. */
export { setInstallmentDueDate } from './from-quote';
