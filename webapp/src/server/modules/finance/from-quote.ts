import 'server-only';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { type RequestContext, requireContextUser, systemContext } from '@/server/authz/context';
import { financeEntryPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb, type Transaction, withTransaction } from '@/server/db/client';
import {
  clients,
  type FinanceEventSnapshot,
  financeCategories,
  financeEntries,
  financeRecurrenceAmounts,
  financeRecurrences,
  quoteAcceptances,
  quoteInstallments,
  quotes,
  quoteVersions,
} from '@/server/db/schema';
import { nextDocumentNumber } from '@/server/lib/document-sequences';
import { ConflictError, NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import {
  installmentsOfReleasedQuote,
  monthlyFeeOfReleasedQuote,
} from '@/server/modules/commercial/billing';
import {
  DocumentSequenceScope,
  FinanceEntryStatus,
  FinanceEventEntity,
  FinanceEventSource,
  FinanceEventType,
  FinanceRecurrenceStatus,
  InstallmentDueKind,
  QuoteStatus,
} from '@/shared/enums';
import { formatDocumentNumber } from '@/shared/rules/document-number';
import { FEE_CATEGORY_SYSTEM_KEY, FINANCE_LIMITS } from '@/shared/rules/finance';
import {
  FROM_QUOTE_MESSAGES,
  QUOTE_INSTALLMENT_CATEGORY_SYSTEM_KEY,
  type QuoteEntryPlanItem,
  quoteEntryItem,
  quoteEntryPlan,
  quoteFeeDescription,
  quoteFeePlan,
  quoteJobLabel,
} from '@/shared/rules/finance-from-quote';
import { financeInstallmentDueDateSchema } from '@/shared/schemas/finance';
import { ensureFinanceDefaults } from './defaults';
import { entrySnapshot, type FinanceActor, financeActor, recordFinanceEvent } from './events';
import { generateRecurrenceEntries } from './generator';
import type { FinanceEntryRow } from './records';
import { financeToday } from './shared';

/**
 * Integração comercial → financeiro (ESPEC-FASES-2-4, B16, B17, G.5.6 e H.5; passo F4-8).
 *
 * `materializeReleasedQuote(tx, quoteId)` grava a cobrança de um orçamento liberado
 * (`quotes.billing_released_at` preenchido) e com cliente:
 *
 * - cada parcela da versão aceita com vencimento resolvido (`resolveInstallmentDueDate`, pela
 *   leitura `installmentsOfReleasedQuote` do comercial) vira **um** título a receber com
 *   `quote_id` e `quote_installment_id`; a parcela "na entrega" (`on_delivery`) não vira título:
 *   espera em A receber › "Parcelas aguardando data" até o **Definir vencimento**
 *   (`setInstallmentDueDate`);
 * - a mensalidade (`monthlyFeeOfReleasedQuote`) vira **um** fee mensal (`finance_recurrences` com
 *   `quote_id`), a partir do início do contrato, e o gerador do F4-5 cria as parcelas da janela.
 *
 * Idempotente: trava o orçamento (`FOR UPDATE`; quem chama de dentro do aceite, da assinatura ou da
 * conversão já o segura, e travar de novo não espera), confere o que já existe e só então pega o
 * número (`nextDocumentNumber(tx, 'receivable')`) e insere — os índices únicos parciais de
 * `quote_installment_id` e `quote_id` continuam como rede de segurança. Chamar duas vezes não
 * duplica nada nem queima número.
 *
 * Ordem das travas (A.14): `quotes → …` (já seguras por quem chama) e só depois as linhas novas do
 * financeiro (a chave estrangeira pede `FOR KEY SHARE` no cliente). A exclusão LGPD trava os
 * orçamentos antes do cliente: as duas ficam em fila, sem impasse.
 *
 * Os ganchos (`onQuoteBillingReleased` no aceite sem contrato, na última assinatura e na conversão
 * do contato) chamam esta função; a rotina `financeiro-diario` é a rede de segurança
 * (`findUnmaterializedQuotes`).
 */

export interface MaterializeOptions {
  /** Quem liberou (vai para o histórico). Padrão: o comercial, sem pessoa. */
  actor?: FinanceActor;
  /** Autor dos títulos (`created_by`): o usuário quando houver; nulo no link e na rotina. */
  createdBy?: number | null;
  /** A rotina pula o orçamento que outra transação segura agora (fica para amanhã). */
  skipLocked?: boolean;
}

export type MaterializeResult =
  | {
      status: 'skipped';
      reason: 'not_found' | 'locked' | 'not_released' | 'without_client' | 'canceled' | 'archived';
    }
  | {
      status: 'done';
      /** Títulos das parcelas criados agora. */
      entries: FinanceEntryRow[];
      /** Parcelas "na entrega" ainda sem título. */
      pending: number;
      /** O fee nasceu agora (com as parcelas da janela). */
      recurrenceCreated: boolean;
      recurrenceEntries: FinanceEntryRow[];
    };

/** O ator padrão do gancho: o comercial liberou a cobrança (aceite, assinatura ou conversão). */
export const QUOTE_RELEASE_ACTOR: FinanceActor = Object.freeze({
  userUlid: null,
  label: 'Comercial (cobrança liberada)',
  source: FinanceEventSource.Link,
});

type QuoteRow = typeof quotes.$inferSelect;

async function lockQuote(
  tx: Transaction,
  quoteId: number,
  skipLocked: boolean,
): Promise<QuoteRow | null | 'locked'> {
  const query = tx.select().from(quotes).where(eq(quotes.id, quoteId)).limit(1);
  const [row] = skipLocked
    ? await query.for('update', { skipLocked: true })
    : await query.for('update');
  if (row !== undefined) {
    return row;
  }
  if (!skipLocked) {
    return null;
  }
  const [exists] = await tx
    .select({ id: quotes.id })
    .from(quotes)
    .where(eq(quotes.id, quoteId))
    .limit(1);
  return exists === undefined ? null : 'locked';
}

/** A categoria-modelo pelo `system_key`, criando os modelos na primeira vez (H.3.2). */
async function systemCategory(tx: Transaction, systemKey: string) {
  const find = async () =>
    (
      await tx
        .select({ id: financeCategories.id, ulid: financeCategories.ulid })
        .from(financeCategories)
        .where(eq(financeCategories.systemKey, systemKey))
        .limit(1)
    )[0];
  const found = await find();
  if (found !== undefined) {
    return found;
  }
  await ensureFinanceDefaults(tx);
  const created = await find();
  if (created === undefined) {
    throw new Error(`A categoria-modelo "${systemKey}" não existe no financeiro.`);
  }
  return created;
}

function quoteNumberOf(quote: QuoteRow): string | null {
  return quote.numberYear !== null && quote.numberSeq !== null
    ? formatDocumentNumber(DocumentSequenceScope.Quote, quote.numberYear, quote.numberSeq)
    : null;
}

interface EntryContext {
  quote: QuoteRow;
  clientId: number;
  clientUlid: string;
  category: { id: number; ulid: string };
  group: string | null;
  actor: FinanceActor;
  createdBy: number | null;
  installmentUlids: Map<number, string>;
}

/** Insere o título de uma parcela (o número sai aqui, depois de todas as conferências). */
async function insertQuoteEntry(
  tx: Transaction,
  context: EntryContext,
  item: QuoteEntryPlanItem,
): Promise<FinanceEntryRow> {
  const number = await nextDocumentNumber(tx, DocumentSequenceScope.Receivable);
  const grouped = context.group !== null;
  const [row] = await tx
    .insert(financeEntries)
    .values({
      direction: 'receivable',
      status: FinanceEntryStatus.Open,
      code: formatDocumentNumber(DocumentSequenceScope.Receivable, number.year, number.seq),
      codeYear: number.year,
      codeSeq: number.seq,
      clientId: context.clientId,
      categoryId: context.category.id,
      competence: item.competence,
      dueOn: item.dueOn,
      description: item.description,
      jobLabel: quoteJobLabel(context.quote.title),
      amountCents: item.amountCents,
      installmentGroup: context.group,
      installmentNumber: grouped ? item.installmentNumber : null,
      installmentCount: grouped ? item.installmentCount : null,
      quoteId: context.quote.id,
      quoteInstallmentId: item.installmentId,
      paymentMethod: item.paymentMethod,
      clientVisible: true,
      createdBy: context.createdBy,
      updatedBy: context.createdBy,
    })
    .returning();
  if (row === undefined) {
    throw new Error('Não foi possível gravar o título da parcela do orçamento.');
  }
  await recordFinanceEvent(tx, {
    entity: FinanceEventEntity.Entry,
    entityUlid: row.ulid,
    clientUlid: context.clientUlid,
    event: FinanceEventType.MaterializedFromQuote,
    actor: context.actor,
    after: {
      ...entrySnapshot(row, { categoryUlid: context.category.ulid, accountUlid: null }),
      quoteUlid: context.quote.ulid,
      quoteInstallmentUlid: context.installmentUlids.get(item.installmentId) ?? null,
    },
  });
  return row;
}

/** Os títulos que já existem para as parcelas (ids das parcelas). */
async function materializedInstallmentIds(
  tx: DbOrTx,
  installmentIds: readonly number[],
): Promise<Set<number>> {
  if (installmentIds.length === 0) {
    return new Set();
  }
  const rows = await tx
    .select({ id: financeEntries.quoteInstallmentId })
    .from(financeEntries)
    .where(inArray(financeEntries.quoteInstallmentId, [...installmentIds]));
  return new Set(rows.flatMap((row) => (row.id === null ? [] : [row.id])));
}

export async function materializeReleasedQuote(
  tx: Transaction,
  quoteId: number,
  options: MaterializeOptions = {},
): Promise<MaterializeResult> {
  const locked = await lockQuote(tx, quoteId, options.skipLocked === true);
  if (locked === null) {
    return { status: 'skipped', reason: 'not_found' };
  }
  if (locked === 'locked') {
    return { status: 'skipped', reason: 'locked' };
  }
  const quote = locked;
  if (quote.billingReleasedAt === null || quote.acceptedVersion === null) {
    return { status: 'skipped', reason: 'not_released' };
  }
  if (quote.status === QuoteStatus.Canceled) {
    return { status: 'skipped', reason: 'canceled' };
  }
  if (quote.clientId === null) {
    return { status: 'skipped', reason: 'without_client' };
  }
  const [client] = await tx
    .select({ id: clients.id, ulid: clients.ulid })
    .from(clients)
    .where(and(eq(clients.id, quote.clientId), isNull(clients.deletedAt)))
    .limit(1);
  if (client === undefined) {
    return { status: 'skipped', reason: 'archived' };
  }
  const actor = options.actor ?? QUOTE_RELEASE_ACTOR;
  const createdBy = options.createdBy ?? null;
  const today = await financeToday(tx);

  // Parcelas: as que têm vencimento e ainda não viraram título.
  const installments = await installmentsOfReleasedQuote(tx, quote.id);
  const plan = quoteEntryPlan(
    installments.map((installment) => ({
      installmentId: installment.installmentId,
      seq: installment.seq,
      label: installment.label,
      amountCents: installment.amountCents,
      dueDate: installment.dueDate,
      methodHint: installment.methodHint,
    })),
    quoteNumberOf(quote),
  );
  const existing = await materializedInstallmentIds(
    tx,
    installments.map((installment) => installment.installmentId),
  );
  const missing = plan.entries.filter((item) => !existing.has(item.installmentId));
  const created: FinanceEntryRow[] = [];
  if (missing.length > 0) {
    const context: EntryContext = {
      quote,
      clientId: client.id,
      clientUlid: client.ulid,
      category: await systemCategory(tx, QUOTE_INSTALLMENT_CATEGORY_SYSTEM_KEY),
      group: installments.length > 1 ? quote.ulid : null,
      actor,
      createdBy,
      installmentUlids: new Map(
        installments.map((installment) => [installment.installmentId, installment.installmentUlid]),
      ),
    };
    for (const item of missing) {
      created.push(await insertQuoteEntry(tx, context, item));
    }
  }
  const pending = plan.pending.filter((id) => !existing.has(id)).length;

  // Mensalidade: um fee por orçamento.
  let recurrenceCreated = false;
  let recurrenceEntries: FinanceEntryRow[] = [];
  const fee = await monthlyFeeOfReleasedQuote(tx, quote.id);
  if (fee !== null) {
    const [already] = await tx
      .select({ id: financeRecurrences.id })
      .from(financeRecurrences)
      .where(eq(financeRecurrences.quoteId, quote.id))
      .limit(1);
    const feePlan =
      already === undefined
        ? quoteFeePlan({
            startMonth: fee.startMonth,
            items: fee.items,
            monthlyDueDay: fee.monthlyDueDay,
            releasedOn: today,
          })
        : null;
    if (feePlan !== null) {
      const category = await systemCategory(tx, FEE_CATEGORY_SYSTEM_KEY);
      const [recurrence] = await tx
        .insert(financeRecurrences)
        .values({
          clientId: client.id,
          description: quoteFeeDescription(quote.title),
          categoryId: category.id,
          dueDay: feePlan.dueDay,
          dueMonthOffset: 0,
          startsOn: feePlan.startsOn,
          endsOn: feePlan.endsOn,
          nextCompetence: feePlan.startsOn,
          monthsAhead: FINANCE_LIMITS.monthsAheadDefault,
          status: FinanceRecurrenceStatus.Active,
          quoteId: quote.id,
          createdBy,
        })
        .returning();
      if (recurrence === undefined) {
        throw new Error('Não foi possível gravar o fee do orçamento.');
      }
      await tx.insert(financeRecurrenceAmounts).values(
        feePlan.amounts.map((amount) => ({
          recurrenceId: recurrence.id,
          validFrom: amount.validFrom,
          amountCents: amount.amountCents,
          reason: 'Orçamento aceito',
          createdBy,
        })),
      );
      const snapshot: FinanceEventSnapshot = {
        status: recurrence.status,
        dueDay: recurrence.dueDay,
        dueMonthOffset: recurrence.dueMonthOffset,
        startsOn: recurrence.startsOn,
        endsOn: recurrence.endsOn,
        nextCompetence: recurrence.nextCompetence,
        monthsAhead: recurrence.monthsAhead,
        paymentMethod: recurrence.paymentMethod,
        categoryUlid: category.ulid,
        amountCents: feePlan.amounts[0]?.amountCents ?? 0,
        quoteUlid: quote.ulid,
      };
      await recordFinanceEvent(tx, {
        entity: FinanceEventEntity.Recurrence,
        entityUlid: recurrence.ulid,
        clientUlid: client.ulid,
        event: FinanceEventType.MaterializedFromQuote,
        actor,
        after: snapshot,
      });
      const generated = await generateRecurrenceEntries(tx, recurrence.id, today, {
        actor,
        createdBy,
      });
      recurrenceCreated = true;
      recurrenceEntries = generated.status === 'done' ? generated.entries : [];
    }
  }
  return { status: 'done', entries: created, pending, recurrenceCreated, recurrenceEntries };
}

/**
 * Rede de segurança da rotina diária (H.8, passo 4): orçamentos liberados, de cliente ativo, não
 * cancelados, com parcela com vencimento ainda sem título ou com mensalidade ainda sem fee.
 */
export async function findUnmaterializedQuotes(
  db: DbOrTx = getDb(),
  limit = 200,
): Promise<Array<{ id: number; ulid: string }>> {
  return db
    .select({ id: quotes.id, ulid: quotes.ulid })
    .from(quotes)
    .innerJoin(clients, and(eq(clients.id, quotes.clientId), isNull(clients.deletedAt)))
    .innerJoin(quoteAcceptances, eq(quoteAcceptances.quoteId, quotes.id))
    .innerJoin(quoteVersions, eq(quoteVersions.id, quoteAcceptances.quoteVersionId))
    .where(
      and(
        tenantScope(systemContext(), quotes.clientId),
        sql`${quotes.billingReleasedAt} is not null`,
        ne(quotes.status, QuoteStatus.Canceled),
        sql`(
          exists (
            select 1 from ${quoteInstallments}
            where ${quoteInstallments.quoteVersionId} = ${quoteVersions.id}
              and ${quoteInstallments.dueKind} <> ${InstallmentDueKind.OnDelivery}
              and not exists (
                select 1 from ${financeEntries}
                where ${financeEntries.quoteInstallmentId} = ${quoteInstallments.id}
              )
          )
          or (
            ${quoteVersions.totalMonthlyCents} > 0
            and not exists (
              select 1 from ${financeRecurrences} where ${financeRecurrences.quoteId} = ${quotes.id}
            )
          )
        )`,
      ),
    )
    .orderBy(asc(quotes.billingReleasedAt), asc(quotes.id))
    .limit(Math.min(Math.max(limit, 1), 1000));
}

export interface SetInstallmentDueDateResult {
  entry: FinanceEntryRow;
  message: string;
}

/**
 * **Definir vencimento** (A receber › "Parcelas aguardando data", H.5): a parcela "na entrega" de
 * um orçamento liberado e com cliente vira o título que faltava, com o vencimento escolhido.
 * Autoriza como criar um a receber no cliente (`finance.manage`). ULID malformado ou inexistente
 * → 404; parcela de cliente que a pessoa não alcança → 403 pela policy. Duas pessoas ao mesmo tempo:
 * a segunda recebe 409 (a trava do orçamento põe uma atrás da outra e a conferência acha o título).
 */
export async function setInstallmentDueDate(
  ctx: RequestContext,
  input: unknown,
): Promise<SetInstallmentDueDateResult> {
  const user = requireContextUser(ctx);
  const data = parseInput(financeInstallmentDueDateSchema, input);
  if (!isUlid(data.quoteInstallmentUlid)) {
    throw new NotFoundError(FROM_QUOTE_MESSAGES.installmentNotFound);
  }
  const [found] = await getDb()
    .select({ installment: quoteInstallments, quoteId: quotes.id, clientId: quotes.clientId })
    .from(quoteInstallments)
    .innerJoin(
      quoteAcceptances,
      eq(quoteAcceptances.quoteVersionId, quoteInstallments.quoteVersionId),
    )
    .innerJoin(quotes, eq(quotes.id, quoteAcceptances.quoteId))
    .where(eq(quoteInstallments.ulid, data.quoteInstallmentUlid))
    .limit(1);
  if (found === undefined) {
    throw new NotFoundError(FROM_QUOTE_MESSAGES.installmentNotFound);
  }
  if (found.clientId === null) {
    throw new ConflictError(FROM_QUOTE_MESSAGES.withoutClient);
  }
  assertCan(ctx, financeEntryPolicy, 'create', {
    direction: 'receivable',
    clientId: found.clientId,
  });

  const entry = await withTransaction(async (tx) => {
    const quote = await lockQuote(tx, found.quoteId, false);
    if (quote === null || quote === 'locked') {
      throw new NotFoundError(FROM_QUOTE_MESSAGES.installmentNotFound);
    }
    if (quote.status === QuoteStatus.Canceled) {
      throw new ConflictError(FROM_QUOTE_MESSAGES.quoteCanceled);
    }
    if (quote.billingReleasedAt === null) {
      throw new ConflictError(FROM_QUOTE_MESSAGES.notReleased);
    }
    if (quote.clientId === null) {
      throw new ConflictError(FROM_QUOTE_MESSAGES.withoutClient);
    }
    // O cliente pode ter mudado entre a leitura e a trava (conversão do contato): confere de novo.
    assertCan(ctx, financeEntryPolicy, 'create', {
      direction: 'receivable',
      clientId: quote.clientId,
    });
    if (found.installment.dueKind !== InstallmentDueKind.OnDelivery) {
      throw new ConflictError(FROM_QUOTE_MESSAGES.notOnDelivery);
    }
    if ((await materializedInstallmentIds(tx, [found.installment.id])).size > 0) {
      throw new ConflictError(FROM_QUOTE_MESSAGES.alreadySet);
    }
    const [client] = await tx
      .select({ id: clients.id, ulid: clients.ulid })
      .from(clients)
      .where(and(eq(clients.id, quote.clientId), isNull(clients.deletedAt)))
      .limit(1);
    if (client === undefined) {
      throw new ConflictError(
        'Este cliente está arquivado. Reative o cliente para lançar a cobrança.',
      );
    }
    const siblings = await tx
      .select({ id: quoteInstallments.id, seq: quoteInstallments.seq })
      .from(quoteInstallments)
      .where(eq(quoteInstallments.quoteVersionId, found.installment.quoteVersionId))
      .orderBy(asc(quoteInstallments.seq));
    const position = siblings.findIndex((row) => row.id === found.installment.id) + 1;
    const item = quoteEntryItem(
      {
        installmentId: found.installment.id,
        seq: found.installment.seq,
        label: found.installment.label,
        amountCents: found.installment.amountCents,
        methodHint: found.installment.methodHint,
      },
      data.dueOn,
      quoteNumberOf(quote),
      { number: Math.max(position, 1), count: Math.max(siblings.length, 1) },
    );
    return insertQuoteEntry(
      tx,
      {
        quote,
        clientId: client.id,
        clientUlid: client.ulid,
        category: await systemCategory(tx, QUOTE_INSTALLMENT_CATEGORY_SYSTEM_KEY),
        group: siblings.length > 1 ? quote.ulid : null,
        actor: financeActor(ctx),
        createdBy: user.id,
        installmentUlids: new Map([[found.installment.id, found.installment.ulid]]),
      },
      item,
    );
  });
  return { entry, message: FROM_QUOTE_MESSAGES.dueDateSet(entry.code) };
}
