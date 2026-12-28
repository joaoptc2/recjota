import 'server-only';
import { and, asc, eq, inArray, isNull, lt } from 'drizzle-orm';
import type { Transaction } from '@/server/db/client';
import {
  clients,
  financeAccounts,
  financeCategories,
  financeEntries,
  financeRecurrenceAmounts,
  financeRecurrences,
} from '@/server/db/schema';
import { nextDocumentNumber } from '@/server/lib/document-sequences';
import {
  DocumentSequenceScope,
  FinanceEntryStatus,
  FinanceEventEntity,
  FinanceEventType,
  FinanceRecurrenceStatus,
} from '@/shared/enums';
import { formatDocumentNumber } from '@/shared/rules/document-number';
import { recurrenceEntryDescription, recurrencePlan } from '@/shared/rules/finance-recurrence';
import { entrySnapshot, type FinanceActor, recordFinanceEvent } from './events';
import type { FinanceEntryRow } from './records';

/**
 * Gerador das parcelas do fee mensal (ESPEC-FASES-2-4, H.5 e H.8; passo F4-5; decisão F-D16):
 * `generateRecurrenceEntries(tx, recurrenceId, today)`, chamado pelo caso de uso do fee (na mesma
 * transação de criar, retomar ou encerrar) e pela rotina `financeiro-diario` (um fee por transação).
 *
 * 1. Trava o fee (`FOR UPDATE`; na rotina, `SKIP LOCKED`: o fee que um caso de uso segura agora fica
 *    para amanhã). Só o ativo gera; cliente arquivado não ganha cobrança nova.
 * 2. O plano é o puro (`recurrencePlan`): do cursor `next_competence` até `min(mês de hoje + meses
 *    à frente, último mês)`, valor vigente em cada competência, vencimento do mês (31 → último dia).
 * 3. **Confere antes** se já há título `(recurrence_id, competence)` — só então pega o número
 *    (`nextDocumentNumber(tx, 'receivable')`) e insere. O `ON CONFLICT DO NOTHING` sozinho queimaria
 *    um número e abriria buraco na sequência; o índice único parcial
 *    `finance_entries_recurrence_id_competence_unique` continua sendo a rede de segurança.
 * 4. Avança o cursor (nunca para trás). Duas rotinas ao mesmo tempo não duplicam mês: a trava do fee
 *    põe uma atrás da outra, e a segunda acha o cursor já adiante.
 *
 * Cada parcela grava o evento `created` (entidade `entry`) com o ULID do fee, sem texto livre.
 */

export type FinanceRecurrenceRow = typeof financeRecurrences.$inferSelect;

export interface GenerateOptions {
  actor: FinanceActor;
  /** Quem fica como autor das parcelas (`created_by`): o usuário do caso de uso; nulo na rotina. */
  createdBy: number | null;
  /** A rotina pula o fee travado por outra transação em vez de esperar. */
  skipLocked?: boolean;
  /** Gera até este mês, ignorando a janela (só o **Encerrar fee**). */
  until?: string;
}

export type GenerateResult =
  | { status: 'locked' }
  | { status: 'skipped'; reason: 'inactive' | 'client_archived' }
  | { status: 'done'; entries: FinanceEntryRow[]; nextCompetence: string };

/** Trava o fee (ou pula, com `skipLocked`, se outra transação o segura). */
async function lockRecurrence(
  tx: Transaction,
  recurrenceId: number,
  skipLocked: boolean,
): Promise<FinanceRecurrenceRow | null> {
  const query = tx
    .select()
    .from(financeRecurrences)
    .where(eq(financeRecurrences.id, recurrenceId))
    .limit(1);
  const [row] = skipLocked
    ? await query.for('update', { skipLocked: true })
    : await query.for('update');
  return row ?? null;
}

export async function generateRecurrenceEntries(
  tx: Transaction,
  recurrenceId: number,
  today: string,
  options: GenerateOptions,
): Promise<GenerateResult> {
  const recurrence = await lockRecurrence(tx, recurrenceId, options.skipLocked === true);
  if (recurrence === null) {
    return { status: 'locked' };
  }
  if (!FinanceRecurrenceStatus.generates(recurrence.status)) {
    return { status: 'skipped', reason: 'inactive' };
  }
  const [client] = await tx
    .select({ ulid: clients.ulid })
    .from(clients)
    .where(and(eq(clients.id, recurrence.clientId), isNull(clients.deletedAt)))
    .limit(1);
  if (client === undefined) {
    return { status: 'skipped', reason: 'client_archived' };
  }
  const amounts = await tx
    .select({
      validFrom: financeRecurrenceAmounts.validFrom,
      amountCents: financeRecurrenceAmounts.amountCents,
    })
    .from(financeRecurrenceAmounts)
    .where(eq(financeRecurrenceAmounts.recurrenceId, recurrence.id))
    .orderBy(asc(financeRecurrenceAmounts.validFrom));
  const plan = recurrencePlan({
    status: recurrence.status,
    nextCompetence: recurrence.nextCompetence,
    endsOn: recurrence.endsOn,
    monthsAhead: recurrence.monthsAhead,
    dueDay: recurrence.dueDay,
    dueMonthOffset: recurrence.dueMonthOffset,
    amounts: amounts.map((amount) => ({
      validFrom: amount.validFrom,
      amountCents: Number(amount.amountCents),
    })),
    today,
    ...(options.until === undefined ? {} : { until: options.until }),
  });
  if (plan.items.length === 0) {
    return { status: 'done', entries: [], nextCompetence: recurrence.nextCompetence };
  }

  const existing = new Set(
    (
      await tx
        .select({ competence: financeEntries.competence })
        .from(financeEntries)
        .where(
          and(
            eq(financeEntries.recurrenceId, recurrence.id),
            inArray(
              financeEntries.competence,
              plan.items.map((item) => item.competence),
            ),
          ),
        )
    ).map((row) => row.competence),
  );
  const [category] = await tx
    .select({ ulid: financeCategories.ulid })
    .from(financeCategories)
    .where(eq(financeCategories.id, recurrence.categoryId))
    .limit(1);
  const [account] =
    recurrence.accountId === null
      ? []
      : await tx
          .select({ ulid: financeAccounts.ulid })
          .from(financeAccounts)
          .where(eq(financeAccounts.id, recurrence.accountId))
          .limit(1);

  const created: FinanceEntryRow[] = [];
  for (const item of plan.items) {
    if (existing.has(item.competence)) {
      continue;
    }
    // O número só sai depois da conferência acima: nenhuma parcela repetida queima número.
    const number = await nextDocumentNumber(tx, DocumentSequenceScope.Receivable);
    const [row] = await tx
      .insert(financeEntries)
      .values({
        direction: 'receivable',
        status: FinanceEntryStatus.Open,
        code: formatDocumentNumber(DocumentSequenceScope.Receivable, number.year, number.seq),
        codeYear: number.year,
        codeSeq: number.seq,
        clientId: recurrence.clientId,
        categoryId: recurrence.categoryId,
        accountId: recurrence.accountId,
        recurrenceId: recurrence.id,
        competence: item.competence,
        dueOn: item.dueOn,
        description: recurrenceEntryDescription(recurrence.description, item.competence),
        amountCents: item.amountCents,
        paymentMethod: recurrence.paymentMethod,
        clientVisible: true,
        createdBy: options.createdBy,
        updatedBy: options.createdBy,
      })
      .returning();
    if (row === undefined) {
      throw new Error('Não foi possível gravar a parcela do fee.');
    }
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Entry,
      entityUlid: row.ulid,
      clientUlid: client.ulid,
      event: FinanceEventType.Created,
      actor: options.actor,
      after: {
        ...entrySnapshot(row, {
          categoryUlid: category?.ulid ?? null,
          accountUlid: account?.ulid ?? null,
        }),
        recurrenceUlid: recurrence.ulid,
      },
    });
    created.push(row);
  }

  // O cursor só anda para a frente (o `until` do encerramento nunca o puxa para trás).
  await tx
    .update(financeRecurrences)
    .set({ nextCompetence: plan.nextCompetence })
    .where(
      and(
        eq(financeRecurrences.id, recurrence.id),
        lt(financeRecurrences.nextCompetence, plan.nextCompetence),
      ),
    );
  return { status: 'done', entries: created, nextCompetence: plan.nextCompetence };
}
