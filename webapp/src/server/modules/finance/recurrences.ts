import 'server-only';
import { and, asc, eq, sql } from 'drizzle-orm';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { financeRecurrencePolicy } from '@/server/authz/policies';
import type { FinanceRecurrenceRecord } from '@/server/authz/policies/records';
import { assertCan } from '@/server/authz/policy';
import { type DbOrTx, getDb, type Transaction, withTransaction } from '@/server/db/client';
import {
  type FinanceEventSnapshot,
  financeCategories,
  financeEntries,
  financeRecurrenceAmounts,
  financeRecurrences,
} from '@/server/db/schema';
import { ConflictError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { findClientByUlid } from '@/server/modules/clients/queries';
import {
  FinanceEntryStatus,
  FinanceEventEntity,
  FinanceEventType,
  FinanceRecurrenceStatus,
} from '@/shared/enums';
import { competenceLabel } from '@/shared/finance-view';
import {
  addMonthsToCompetence,
  FINANCE_MESSAGES,
  monthOf,
  planCancel,
  resumedNextCompetence,
} from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import {
  adjustmentPlan,
  endPlan,
  RECURRENCE_END_MAX_MONTHS_AHEAD,
  RECURRENCE_MESSAGES,
} from '@/shared/rules/finance-recurrence';
import {
  financeRecurrenceAdjustSchema,
  financeRecurrenceCreateSchema,
  financeRecurrenceEndSchema,
  financeRecurrenceToggleSchema,
} from '@/shared/schemas/finance';
import { activeAccountForForm } from './accounts';
import { financeActor, recordFinanceEvent } from './events';
import { type FinanceRecurrenceRow, generateRecurrenceEntries } from './generator';
import type { FinanceEntryRow } from './records';
import { assertClientActive, clientUlidOf, financeToday } from './shared';

/**
 * Fee mensal (ESPEC-FASES-2-4, H.2.2-B, H.4 e H.5; passo F4-5; decisão F-D16): criar, reajustar,
 * pausar, retomar e encerrar. Autoriza `financeRecurrencePolicy` (ver: `finance.receivables` no
 * cliente — o gestor vê o fee dos vinculados; o resto: `finance.manage`, owner e admin). Toda
 * mudança grava `finance_events` (entidade `recurrence`), sem texto livre (a descrição do fee não
 * vai para o histórico, que sobrevive à exclusão LGPD do cliente).
 *
 * - **Criar** grava o fee, a primeira linha de valor e já gera as parcelas da janela (2 meses à
 *   frente por padrão) na mesma transação: "Fee criado. 2 parcelas já estão em A receber."
 * - **Reajustar** grava a linha de valor do mês e atualiza só os títulos em aberto e sem
 *   recebimento daquele mês em diante (evento `amount_changed` em cada um); os com recebimento
 *   parcial ficam e voltam listados.
 * - **Pausar** para de gerar; **retomar** pula o cursor para o mês atual (pausa não gera
 *   retroativo) e gera a janela de novo.
 * - **Encerrar** fixa o último mês, gera o que faltava até ele (fee ativo) e, com a caixa marcada,
 *   cancela os títulos em aberto depois dele (com recebimento parcial, cancela o saldo).
 * - Reajustar, pausar, retomar e encerrar exigem a versão lida (`lock_version`): o fee que mudou no
 *   meio (outra pessoa ou a rotina que avançou o cursor) devolve 409.
 */

const RECURRENCE_ENTRY_COLUMNS = {
  id: financeEntries.id,
  ulid: financeEntries.ulid,
  competence: financeEntries.competence,
  status: financeEntries.status,
  amountCents: financeEntries.amountCents,
  paidCents: financeEntries.paidCents,
};

/** O registro que `financeRecurrencePolicy` recebe. */
export function recurrenceRecordOf(recurrence: FinanceRecurrenceRow): FinanceRecurrenceRecord {
  return { clientId: recurrence.clientId, status: recurrence.status };
}

/** Fee por ULID (sem escopo: a negativa vem da policy). ULID malformado ou inexistente → 404. */
export async function findRecurrenceByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<FinanceRecurrenceRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(RECURRENCE_MESSAGES.notFound);
  }
  const [row] = await db
    .select()
    .from(financeRecurrences)
    .where(eq(financeRecurrences.ulid, ulid))
    .limit(1);
  if (row === undefined) {
    throw new NotFoundError(RECURRENCE_MESSAGES.notFound);
  }
  return row;
}

async function lockRecurrenceById(tx: Transaction, id: number): Promise<FinanceRecurrenceRow> {
  const [row] = await tx
    .select()
    .from(financeRecurrences)
    .where(eq(financeRecurrences.id, id))
    .for('update')
    .limit(1);
  if (row === undefined) {
    throw new NotFoundError(RECURRENCE_MESSAGES.notFound);
  }
  return row;
}

function assertFresh(recurrence: FinanceRecurrenceRow, lockVersion: number): void {
  if (recurrence.lockVersion !== lockVersion) {
    throw new ConflictError(RECURRENCE_MESSAGES.staleForm);
  }
}

function assertNotEnded(recurrence: FinanceRecurrenceRow): void {
  if (recurrence.status === FinanceRecurrenceStatus.Ended) {
    throw new ConflictError(RECURRENCE_MESSAGES.ended);
  }
}

/** Os campos do fee que vão para o histórico (nunca a descrição). */
function recurrenceSnapshot(
  recurrence: FinanceRecurrenceRow,
  refs: { categoryUlid?: string | null; accountUlid?: string | null } = {},
): FinanceEventSnapshot {
  return {
    status: recurrence.status,
    dueDay: recurrence.dueDay,
    dueMonthOffset: recurrence.dueMonthOffset,
    startsOn: recurrence.startsOn,
    endsOn: recurrence.endsOn,
    nextCompetence: recurrence.nextCompetence,
    monthsAhead: recurrence.monthsAhead,
    adjustmentMonth: recurrence.adjustmentMonth,
    adjustmentIndex: recurrence.adjustmentIndex,
    paymentMethod: recurrence.paymentMethod,
    ...(refs.categoryUlid === undefined ? {} : { categoryUlid: refs.categoryUlid }),
    ...(refs.accountUlid === undefined ? {} : { accountUlid: refs.accountUlid }),
  };
}

async function categoryForFee(db: DbOrTx, ulid: string) {
  if (!isUlid(ulid)) {
    throw ValidationError.field('categoryUlid', FINANCE_CORE_MESSAGES.categoryNotFound);
  }
  const [category] = await db
    .select()
    .from(financeCategories)
    .where(eq(financeCategories.ulid, ulid))
    .limit(1);
  if (category === undefined) {
    throw ValidationError.field('categoryUlid', FINANCE_CORE_MESSAGES.categoryNotFound);
  }
  if (category.archivedAt !== null) {
    throw ValidationError.field('categoryUlid', FINANCE_CORE_MESSAGES.categoryArchived);
  }
  if (category.kind !== 'income') {
    throw ValidationError.field(
      'categoryUlid',
      RECURRENCE_MESSAGES.categoryNotIncome(category.name),
    );
  }
  return category;
}

async function accountForFee(db: DbOrTx, ulid: string | null) {
  if (ulid === null) {
    return null;
  }
  const account = await activeAccountForForm(db, ulid);
  if (account.kind === 'card') {
    throw ValidationError.field('accountUlid', FINANCE_CORE_MESSAGES.cardOnlyForPayables);
  }
  return account;
}

async function clientForFee(ulid: string) {
  try {
    return await findClientByUlid(ulid);
  } catch (error) {
    if (error instanceof NotFoundError) {
      throw ValidationError.field('clientUlid', RECURRENCE_MESSAGES.clientNotFound);
    }
    throw error;
  }
}

export interface RecurrenceResult {
  recurrence: FinanceRecurrenceRow;
  /** Parcelas criadas agora (criar, retomar, encerrar). */
  entries: FinanceEntryRow[];
  message: string;
}

/** **Criar fee mensal**: o fee, a primeira linha de valor e as parcelas da janela. */
export async function createRecurrence(
  ctx: RequestContext,
  input: unknown,
): Promise<RecurrenceResult> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financeRecurrenceCreateSchema, input);
  const client = await clientForFee(data.clientUlid);
  assertCan(ctx, financeRecurrencePolicy, 'create', { clientId: client.id });
  const db = getDb();
  const category = await categoryForFee(db, data.categoryUlid);
  const account = await accountForFee(db, data.accountUlid);

  const result = await withTransaction(async (tx) => {
    const activeClient = await assertClientActive(tx, client.id);
    const [recurrence] = await tx
      .insert(financeRecurrences)
      .values({
        clientId: client.id,
        description: data.description,
        categoryId: category.id,
        accountId: account?.id ?? null,
        dueDay: data.dueDay,
        dueMonthOffset: data.dueMonthOffset,
        startsOn: data.startsOn,
        endsOn: data.endsOn,
        nextCompetence: data.startsOn,
        monthsAhead: data.monthsAhead,
        adjustmentMonth: data.adjustmentMonth,
        adjustmentIndex: data.adjustmentIndex,
        paymentMethod: data.paymentMethod,
        createdBy: actor.id,
      })
      .returning();
    if (recurrence === undefined) {
      throw new Error('Não foi possível gravar o fee.');
    }
    await tx.insert(financeRecurrenceAmounts).values({
      recurrenceId: recurrence.id,
      validFrom: data.startsOn,
      amountCents: data.amount,
      createdBy: actor.id,
    });
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Recurrence,
      entityUlid: recurrence.ulid,
      clientUlid: activeClient.ulid,
      event: FinanceEventType.RecurrenceCreated,
      actor: financeActor(ctx),
      after: {
        ...recurrenceSnapshot(recurrence, {
          categoryUlid: category.ulid,
          accountUlid: account?.ulid ?? null,
        }),
        amountCents: data.amount,
      },
    });
    const generated = await generateRecurrenceEntries(tx, recurrence.id, await financeToday(tx), {
      actor: financeActor(ctx),
      createdBy: actor.id,
    });
    const entries = generated.status === 'done' ? generated.entries : [];
    return { recurrence: await lockRecurrenceById(tx, recurrence.id), entries };
  });
  return { ...result, message: FINANCE_MESSAGES.recurrenceCreated(result.entries.length) };
}

export interface AdjustmentResult {
  recurrence: FinanceRecurrenceRow;
  /** Títulos que mudaram de valor. */
  updated: Array<{ ulid: string; fromCents: number; toCents: number }>;
  /** Títulos em aberto com recebimento parcial que ficaram com o valor antigo. */
  keptPartial: Array<{ ulid: string; competence: string }>;
  newAmountCents: number;
  message: string;
}

/** **Aplicar reajuste** (percentual ou valor novo, a partir de um mês). */
export async function adjustRecurrence(
  ctx: RequestContext,
  input: unknown,
): Promise<AdjustmentResult> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financeRecurrenceAdjustSchema, input);
  const found = await findRecurrenceByUlid(data.recurrenceUlid);
  assertCan(ctx, financeRecurrencePolicy, 'view', recurrenceRecordOf(found));
  const result = await withTransaction(async (tx) => {
    const recurrence = await lockRecurrenceById(tx, found.id);
    assertNotEnded(recurrence);
    assertCan(ctx, financeRecurrencePolicy, 'adjust', recurrenceRecordOf(recurrence));
    assertFresh(recurrence, data.lockVersion);
    const amounts = (
      await tx
        .select({
          validFrom: financeRecurrenceAmounts.validFrom,
          amountCents: financeRecurrenceAmounts.amountCents,
        })
        .from(financeRecurrenceAmounts)
        .where(eq(financeRecurrenceAmounts.recurrenceId, recurrence.id))
        .orderBy(asc(financeRecurrenceAmounts.validFrom))
    ).map((row) => ({ validFrom: row.validFrom, amountCents: Number(row.amountCents) }));
    // Os títulos do fee travados na ordem global (fee → título), antes de decidir o que muda.
    const entries = await tx
      .select(RECURRENCE_ENTRY_COLUMNS)
      .from(financeEntries)
      .where(eq(financeEntries.recurrenceId, recurrence.id))
      .orderBy(asc(financeEntries.id))
      .for('update');
    const plan = adjustmentPlan({
      startsOn: recurrence.startsOn,
      amounts,
      validFrom: data.validFrom,
      percentBps: data.percentBps,
      newAmountCents: data.newAmountCents,
      entries: entries.map((entry) => ({
        id: entry.id,
        competence: entry.competence,
        status: entry.status,
        amountCents: Number(entry.amountCents),
        paidCents: Number(entry.paidCents),
      })),
    });
    if (!plan.ok) {
      const field = data.mode === 'percent' ? 'percent' : 'newAmount';
      switch (plan.problem) {
        case 'before_start':
          throw ValidationError.field(
            'validFrom',
            RECURRENCE_MESSAGES.validFromBeforeStart(recurrence.startsOn),
          );
        case 'too_high':
          throw ValidationError.field(field, RECURRENCE_MESSAGES.adjustmentTooHigh);
        case 'same_amount':
          throw ValidationError.field(
            field,
            RECURRENCE_MESSAGES.adjustmentSameAmount(
              amounts.find((amount) => amount.validFrom === monthOf(data.validFrom))?.amountCents ??
                0,
            ),
          );
        default:
          throw ValidationError.field('validFrom', FINANCE_MESSAGES.adjustmentRequired);
      }
    }
    const validFrom = monthOf(data.validFrom);
    await tx
      .insert(financeRecurrenceAmounts)
      .values({
        recurrenceId: recurrence.id,
        validFrom,
        amountCents: plan.newCents,
        reason:
          data.percentBps === null
            ? 'Reajuste por valor novo'
            : `Reajuste de ${(data.percentBps / 100).toFixed(2).replace('.', ',')}%`,
        createdBy: actor.id,
      })
      .onConflictDoUpdate({
        target: [financeRecurrenceAmounts.recurrenceId, financeRecurrenceAmounts.validFrom],
        set: { amountCents: plan.newCents, createdBy: actor.id },
      });
    const clientUlid = await clientUlidOf(tx, recurrence.clientId);
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const updated: AdjustmentResult['updated'] = [];
    for (const change of plan.updates) {
      const entry = byId.get(change.id);
      if (entry === undefined) continue;
      await tx
        .update(financeEntries)
        .set({ amountCents: change.toCents, updatedBy: actor.id })
        .where(eq(financeEntries.id, change.id));
      await recordFinanceEvent(tx, {
        entity: FinanceEventEntity.Entry,
        entityUlid: entry.ulid,
        clientUlid,
        event: FinanceEventType.AmountChanged,
        actor: financeActor(ctx),
        before: { amountCents: change.fromCents },
        after: { amountCents: change.toCents, recurrenceUlid: recurrence.ulid },
        reason: `Reajuste do fee a partir de ${competenceLabel(validFrom)}.`,
      });
      updated.push({ ulid: entry.ulid, fromCents: change.fromCents, toCents: change.toCents });
    }
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Recurrence,
      entityUlid: recurrence.ulid,
      clientUlid,
      event: FinanceEventType.RecurrenceAdjusted,
      actor: financeActor(ctx),
      before: { validFrom, amountCents: plan.baseCents },
      after: {
        validFrom,
        amountCents: plan.newCents,
        percentBps: data.percentBps,
        entriesUpdated: updated.length,
        entriesKeptPartial: plan.keptPartial.length,
      },
    });
    // Mexer no fee soma a versão (o formulário aberto noutra aba vê o 409).
    const [after] = await tx
      .update(financeRecurrences)
      .set({ updatedAt: sql`now()` })
      .where(eq(financeRecurrences.id, recurrence.id))
      .returning();
    return {
      recurrence: after ?? recurrence,
      updated,
      keptPartial: plan.keptPartial.map((id) => {
        const entry = byId.get(id);
        return { ulid: entry?.ulid ?? '', competence: entry?.competence ?? validFrom };
      }),
      newAmountCents: plan.newCents,
      validFrom,
    };
  });
  const base = FINANCE_MESSAGES.adjustmentApplied(competenceLabel(result.validFrom));
  return {
    recurrence: result.recurrence,
    updated: result.updated,
    keptPartial: result.keptPartial,
    newAmountCents: result.newAmountCents,
    message:
      result.keptPartial.length === 0
        ? base
        : `${base} ${RECURRENCE_MESSAGES.adjustmentKeptPartial(result.keptPartial.length)}`,
  };
}

/** **Pausar**: nenhuma parcela nova sai; as que já existem ficam. */
export async function pauseRecurrence(
  ctx: RequestContext,
  input: unknown,
): Promise<RecurrenceResult> {
  requireContextUser(ctx);
  const data = parseInput(financeRecurrenceToggleSchema, input);
  const found = await findRecurrenceByUlid(data.recurrenceUlid);
  assertCan(ctx, financeRecurrencePolicy, 'view', recurrenceRecordOf(found));
  const recurrence = await withTransaction(async (tx) => {
    const before = await lockRecurrenceById(tx, found.id);
    assertNotEnded(before);
    if (before.status === FinanceRecurrenceStatus.Paused) {
      throw new ConflictError(RECURRENCE_MESSAGES.alreadyPaused);
    }
    assertCan(ctx, financeRecurrencePolicy, 'pause', recurrenceRecordOf(before));
    assertFresh(before, data.lockVersion);
    FinanceRecurrenceStatus.assertCanTransitionTo(before.status, FinanceRecurrenceStatus.Paused);
    const [after] = await tx
      .update(financeRecurrences)
      .set({ status: FinanceRecurrenceStatus.Paused })
      .where(eq(financeRecurrences.id, before.id))
      .returning();
    if (after === undefined) {
      throw new Error('Não foi possível pausar o fee.');
    }
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Recurrence,
      entityUlid: after.ulid,
      clientUlid: await clientUlidOf(tx, after.clientId),
      event: FinanceEventType.RecurrencePaused,
      actor: financeActor(ctx),
      before: { status: before.status, nextCompetence: before.nextCompetence },
      after: { status: after.status, nextCompetence: after.nextCompetence },
    });
    return after;
  });
  return { recurrence, entries: [], message: RECURRENCE_MESSAGES.paused };
}

/** **Retomar**: o cursor pula para o mês atual (sem cobrar os meses da pausa) e a janela sai. */
export async function resumeRecurrence(
  ctx: RequestContext,
  input: unknown,
): Promise<RecurrenceResult> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financeRecurrenceToggleSchema, input);
  const found = await findRecurrenceByUlid(data.recurrenceUlid);
  assertCan(ctx, financeRecurrencePolicy, 'view', recurrenceRecordOf(found));
  const result = await withTransaction(async (tx) => {
    const before = await lockRecurrenceById(tx, found.id);
    assertNotEnded(before);
    if (before.status !== FinanceRecurrenceStatus.Paused) {
      throw new ConflictError(RECURRENCE_MESSAGES.notPaused);
    }
    assertCan(ctx, financeRecurrencePolicy, 'resume', recurrenceRecordOf(before));
    assertFresh(before, data.lockVersion);
    await assertClientActive(tx, before.clientId);
    FinanceRecurrenceStatus.assertCanTransitionTo(before.status, FinanceRecurrenceStatus.Active);
    const today = await financeToday(tx);
    const nextCompetence = resumedNextCompetence(before.nextCompetence, today);
    await tx
      .update(financeRecurrences)
      .set({ status: FinanceRecurrenceStatus.Active, nextCompetence })
      .where(eq(financeRecurrences.id, before.id));
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Recurrence,
      entityUlid: before.ulid,
      clientUlid: await clientUlidOf(tx, before.clientId),
      event: FinanceEventType.RecurrenceResumed,
      actor: financeActor(ctx),
      before: { status: before.status, nextCompetence: before.nextCompetence },
      after: { status: FinanceRecurrenceStatus.Active, nextCompetence },
    });
    const generated = await generateRecurrenceEntries(tx, before.id, today, {
      actor: financeActor(ctx),
      createdBy: actor.id,
    });
    return {
      recurrence: await lockRecurrenceById(tx, before.id),
      entries: generated.status === 'done' ? generated.entries : [],
    };
  });
  return { ...result, message: RECURRENCE_MESSAGES.resumed(result.entries.length) };
}

export interface EndResult extends RecurrenceResult {
  /** Títulos em aberto depois do último mês que foram cancelados. */
  canceled: string[];
  /** Títulos em aberto depois do último mês que ficaram (caixa desmarcada). */
  kept: string[];
}

/** **Encerrar fee**: último mês, parcelas que faltavam até ele e, se pedido, cancela as de depois. */
export async function endRecurrence(ctx: RequestContext, input: unknown): Promise<EndResult> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financeRecurrenceEndSchema, input);
  const found = await findRecurrenceByUlid(data.recurrenceUlid);
  assertCan(ctx, financeRecurrencePolicy, 'view', recurrenceRecordOf(found));
  const result = await withTransaction(async (tx) => {
    const before = await lockRecurrenceById(tx, found.id);
    assertNotEnded(before);
    assertCan(ctx, financeRecurrencePolicy, 'end', recurrenceRecordOf(before));
    assertFresh(before, data.lockVersion);
    const today = await financeToday(tx);
    const entries = await tx
      .select(RECURRENCE_ENTRY_COLUMNS)
      .from(financeEntries)
      .where(eq(financeEntries.recurrenceId, before.id))
      .orderBy(asc(financeEntries.id))
      .for('update');
    const plan = endPlan({
      status: before.status,
      startsOn: before.startsOn,
      nextCompetence: before.nextCompetence,
      lastCompetence: data.lastCompetence,
      today,
      cancelOpenAfter: data.cancelOpenAfter,
      entries: entries.map((entry) => ({
        id: entry.id,
        competence: entry.competence,
        status: entry.status,
      })),
    });
    if (!plan.ok) {
      throw ValidationError.field(
        'lastCompetence',
        plan.problem === 'before_start'
          ? RECURRENCE_MESSAGES.lastBeforeStart(before.startsOn)
          : RECURRENCE_MESSAGES.lastTooFar(
              addMonthsToCompetence(monthOf(today), RECURRENCE_END_MAX_MONTHS_AHEAD),
            ),
      );
    }
    let generatedEntries: FinanceEntryRow[] = [];
    if (plan.generateUntil !== null) {
      await assertClientActive(tx, before.clientId);
      const generated = await generateRecurrenceEntries(tx, before.id, today, {
        actor: financeActor(ctx),
        createdBy: actor.id,
        until: plan.generateUntil,
      });
      generatedEntries = generated.status === 'done' ? generated.entries : [];
    }
    const clientUlid = await clientUlidOf(tx, before.clientId);
    const reason = RECURRENCE_MESSAGES.endCancelReason(plan.lastCompetence);
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const canceled: string[] = [];
    for (const id of plan.cancel) {
      const entry = byId.get(id);
      if (entry === undefined) continue;
      const cancel = planCancel({
        status: entry.status,
        amountCents: Number(entry.amountCents),
        paidCents: Number(entry.paidCents),
      });
      if (!cancel.ok) continue;
      await tx
        .update(financeEntries)
        .set({
          status: FinanceEntryStatus.Canceled,
          canceledAt: sql`now()`,
          canceledBy: actor.id,
          cancelReason: reason,
          updatedBy: actor.id,
        })
        .where(and(eq(financeEntries.id, id), eq(financeEntries.status, FinanceEntryStatus.Open)));
      await recordFinanceEvent(tx, {
        entity: FinanceEventEntity.Entry,
        entityUlid: entry.ulid,
        clientUlid,
        event: FinanceEventType.Canceled,
        actor: financeActor(ctx),
        before: { status: entry.status, paidCents: Number(entry.paidCents) },
        after: {
          status: FinanceEntryStatus.Canceled,
          paidCents: Number(entry.paidCents),
          canceledBalanceCents: cancel.canceledBalanceCents,
          recurrenceUlid: before.ulid,
        },
        reason,
      });
      canceled.push(entry.ulid);
    }
    const [after] = await tx
      .update(financeRecurrences)
      .set({ status: FinanceRecurrenceStatus.Ended, endsOn: plan.lastCompetence })
      .where(eq(financeRecurrences.id, before.id))
      .returning();
    if (after === undefined) {
      throw new Error('Não foi possível encerrar o fee.');
    }
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Recurrence,
      entityUlid: after.ulid,
      clientUlid,
      event: FinanceEventType.RecurrenceEnded,
      actor: financeActor(ctx),
      before: { status: before.status, endsOn: before.endsOn },
      after: {
        status: after.status,
        endsOn: after.endsOn,
        entriesGenerated: generatedEntries.length,
        entriesCanceled: canceled.length,
      },
    });
    return {
      recurrence: after,
      entries: generatedEntries,
      canceled,
      kept: plan.keep.map((id) => byId.get(id)?.ulid ?? '').filter((ulid) => ulid !== ''),
      lastCompetence: plan.lastCompetence,
    };
  });
  return {
    recurrence: result.recurrence,
    entries: result.entries,
    canceled: result.canceled,
    kept: result.kept,
    message: RECURRENCE_MESSAGES.endDone(result.lastCompetence, result.canceled.length),
  };
}
