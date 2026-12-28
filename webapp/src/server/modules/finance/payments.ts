import 'server-only';
import { and, eq } from 'drizzle-orm';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { withTransaction } from '@/server/db/client';
import {
  clients,
  financeAccounts,
  financeClientProfiles,
  financeEntries,
  financeInvoices,
  financePayments,
} from '@/server/db/schema';
import { ConflictError, DomainError, ValidationError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { FinanceEntryStatus, FinanceEventEntity, FinanceEventType } from '@/shared/enums';
import { agencyToday } from '@/shared/rules/agency-time';
import {
  FINANCE_MESSAGES,
  formatCalendarDate,
  planPayment,
  planVoid,
} from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES, latestPaidOn } from '@/shared/rules/finance-core';
import { financePaymentSchema, financePaymentVoidSchema } from '@/shared/schemas/finance';
import { activeAccountForForm } from './accounts';
import { financeActor, recordFinanceEvent } from './events';
import { notifyGalleryExtrasPaid } from './from-gallery';
import {
  activePaymentsOf,
  type FinanceEntryRow,
  type FinancePaymentRow,
  findEntryByUlid,
  findPaymentByUlid,
  lockEntryById,
} from './records';
import {
  assertManagesEntry,
  assertSeesEntry,
  clientUlidOf,
  financeToday,
  userNameOf,
} from './shared';

/**
 * Recebimentos e pagamentos (ESPEC-FASES-2-4, H.2.2-D/E e H.5; passo F4-3): **Registrar
 * recebimento** (ou pagamento, no a pagar) e **Estornar**. Só `finance.manage` (owner e admin); o
 * gestor vê e cobra, mas não recebe.
 *
 * `registerPayment`:
 * 1. trava o título (`FOR UPDATE`); recebimento, estorno e edição no mesmo título ficam em fila;
 * 2. a chave de idempotência (UUID gerado a cada abertura do formulário) já registrada devolve o
 *    mesmo resultado com `alreadyRecorded` ("Este recebimento já estava registrado.") — duplo clique
 *    e rede que caiu não registram duas vezes;
 * 3. título cancelado → texto com a data e quem cancelou; o recebido que a tela mostrou
 *    (`expectedPaidCents`) diferente do atual → 409 com o estado novo;
 * 4. `planPayment`: principal = recebido − juros + desconto, não passa do saldo, data do crédito
 *    não depois de hoje (Recife, relógio do banco); parcial é aceito (F-D2: o Pix e o link passam a
 *    cobrar o saldo);
 * 5. grava o recebimento (imutável: só o estorno muda a linha, `finance_payments_guard`), soma
 *    `paid_cents`, ajusta a situação e a data do último recebimento, evento `payment_registered`;
 *    no a receber com recibo ligado e e-mail de cobrança, o e-mail `finance-receipt` sai depois do
 *    commit (com `clientUlid` e `entryUlid`).
 *
 * Pago por inteiro, os links de cobrança não são revogados: a página passa a mostrar "Pago em …" e
 * os lembretes param porque a régua só olha título em aberto.
 */

export interface RegisteredPayment {
  payment: FinancePaymentRow;
  entry: FinanceEntryRow;
  alreadyRecorded: boolean;
  message: string;
}

function recordedMessage(entry: FinanceEntryRow, cashCents: number): string {
  const remaining = Number(entry.amountCents) - Number(entry.paidCents);
  const receivable = entry.direction === 'receivable';
  if (entry.status === FinanceEntryStatus.Paid) {
    return receivable
      ? FINANCE_MESSAGES.paymentRecorded(cashCents)
      : FINANCE_CORE_MESSAGES.payableRecorded(cashCents);
  }
  return receivable
    ? FINANCE_MESSAGES.partialPaymentRecorded(cashCents, remaining)
    : FINANCE_CORE_MESSAGES.payablePartialRecorded(cashCents, remaining);
}

const PLAN_FIELDS: Record<string, string> = {
  cash_not_positive: 'cash',
  nothing_abated: 'charges',
  above_balance: 'cash',
  future_date: 'paidOn',
};

export async function registerPayment(
  ctx: RequestContext,
  input: unknown,
): Promise<RegisteredPayment> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financePaymentSchema, input);
  const found = await findEntryByUlid(data.entryUlid);
  assertManagesEntry(ctx, found);
  const outbox = new MailOutbox();
  const result = await withTransaction(async (tx) => {
    const entry = await lockEntryById(tx, found.id);
    assertManagesEntry(ctx, entry);
    const [existing] = await tx
      .select()
      .from(financePayments)
      .where(
        and(
          eq(financePayments.entryId, entry.id),
          eq(financePayments.idempotencyKey, data.idempotencyKey),
        ),
      )
      .limit(1);
    if (existing !== undefined) {
      return {
        payment: existing,
        entry,
        alreadyRecorded: true,
        message: FINANCE_MESSAGES.alreadyRecorded,
      };
    }
    if (entry.status === FinanceEntryStatus.Canceled) {
      const when = entry.canceledAt === null ? null : agencyToday(entry.canceledAt);
      throw new DomainError(
        when === null
          ? FINANCE_MESSAGES.canceledEntryShort
          : FINANCE_MESSAGES.canceledEntry(
              formatCalendarDate(when),
              await userNameOf(tx, entry.canceledBy),
            ),
        { code: 'entry_canceled', status: 409 },
      );
    }
    if (data.expectedPaidCents !== Number(entry.paidCents)) {
      throw new ConflictError(
        FINANCE_MESSAGES.paymentConflict(Number(entry.paidCents), Number(entry.amountCents)),
      );
    }
    const account = await activeAccountForForm(tx, data.accountUlid);
    if (account.kind === 'card') {
      throw ValidationError.field(
        'accountUlid',
        entry.direction === 'payable'
          ? FINANCE_CORE_MESSAGES.cardCannotPay
          : FINANCE_CORE_MESSAGES.cardCannotReceive,
      );
    }
    const plan = planPayment({
      status: entry.status,
      amountCents: Number(entry.amountCents),
      paidCents: Number(entry.paidCents),
      cashCents: data.cash,
      chargesCents: data.charges,
      discountCents: data.discount,
      paidOn: data.paidOn,
      today: await financeToday(tx),
    });
    if (!plan.ok) {
      if (plan.problem === 'already_paid') {
        throw new ConflictError(plan.message);
      }
      throw ValidationError.field(PLAN_FIELDS[plan.problem] ?? 'cash', plan.message);
    }
    const [payment] = await tx
      .insert(financePayments)
      .values({
        entryId: entry.id,
        accountId: account.id,
        paidOn: data.paidOn,
        cashCents: data.cash,
        principalCents: plan.principalCents,
        chargesCents: data.charges,
        discountCents: data.discount,
        method: data.method,
        idempotencyKey: data.idempotencyKey,
        note: data.note,
        recordedBy: actor.id,
      })
      .returning();
    if (payment === undefined) {
      throw new Error('Não foi possível gravar o recebimento.');
    }
    if (plan.newStatus !== entry.status) {
      FinanceEntryStatus.assertCanTransitionTo(entry.status, plan.newStatus);
    }
    const paidOn = latestPaidOn([
      ...(await activePaymentsOf(tx, entry.id)).map((row) => ({ ...row, voided: false })),
    ]);
    const [updated] = await tx
      .update(financeEntries)
      .set({
        paidCents: plan.newPaidCents,
        status: plan.newStatus,
        paidOn,
        updatedBy: actor.id,
      })
      .where(eq(financeEntries.id, entry.id))
      .returning();
    if (updated === undefined) {
      throw new Error('Não foi possível atualizar o título.');
    }
    const clientUlid = await clientUlidOf(tx, updated.clientId);
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Entry,
      entityUlid: updated.ulid,
      clientUlid,
      event: FinanceEventType.PaymentRegistered,
      actor: financeActor(ctx),
      before: { paidCents: Number(entry.paidCents), status: entry.status },
      after: {
        paymentUlid: payment.ulid,
        accountUlid: account.ulid,
        paidOn: payment.paidOn,
        method: payment.method,
        cashCents: data.cash,
        principalCents: plan.principalCents,
        chargesCents: data.charges,
        discountCents: data.discount,
        paidCents: plan.newPaidCents,
        status: plan.newStatus,
      },
    });
    if (updated.direction === 'receivable' && updated.clientId !== null && clientUlid !== null) {
      const [profile] = await tx
        .select({
          email: financeClientProfiles.contactEmail,
          name: financeClientProfiles.contactName,
          receipt: financeClientProfiles.receiptEmailEnabled,
          clientName: clients.name,
        })
        .from(financeClientProfiles)
        .innerJoin(clients, eq(clients.id, financeClientProfiles.clientId))
        .where(eq(financeClientProfiles.clientId, updated.clientId))
        .limit(1);
      if (profile?.receipt && profile.email !== null) {
        outbox.add(
          'finance-receipt',
          profile.email,
          {
            recipientName: profile.name,
            clientName: profile.clientName,
            description: updated.description,
            code: updated.code,
            cashCents: data.cash,
            paidOn: payment.paidOn,
            remainingCents: plan.remainingCents,
            entryUlid: updated.ulid,
          },
          { clientUlid },
        );
      }
    }
    return {
      payment,
      entry: updated,
      alreadyRecorded: false,
      message: recordedMessage(updated, data.cash),
    };
  });
  if (!result.alreadyRecorded) {
    await outbox.flush();
    if (result.entry.status === FinanceEntryStatus.Paid && result.entry.galleryId !== null) {
      // ESPEC-FASE-5, G.4: extras da galeria pagas → aviso à equipe (melhor esforço, sem travar
      // a galeria; falha só vai para o log).
      await notifyGalleryExtrasPaid(result.entry.id);
    }
  }
  return result;
}

export interface VoidedPayment {
  payment: FinancePaymentRow;
  entry: FinanceEntryRow;
  message: string;
  /** Com NFS-e registrada no título: lembrete de cancelar a nota no Emissor Nacional. */
  warning: string | null;
}

/**
 * **Estornar** (motivo obrigatório): marca o estorno no recebimento (o único UPDATE que o trigger
 * aceita, uma vez só), devolve o principal ao saldo do título (pago volta a "Em aberto") e grava
 * `payment_voided`. O recebimento nunca sai.
 */
export async function voidPayment(ctx: RequestContext, input: unknown): Promise<VoidedPayment> {
  const actor = requireContextUser(ctx);
  const data = parseInput(financePaymentVoidSchema, input);
  const found = await findPaymentByUlid(data.paymentUlid);
  assertSeesEntry(ctx, found.entry);
  return withTransaction(async (tx) => {
    // Ordem das travas: título → recebimento.
    const entry = await lockEntryById(tx, found.entry.id);
    assertManagesEntry(ctx, entry);
    const [payment] = await tx
      .select()
      .from(financePayments)
      .where(eq(financePayments.id, found.payment.id))
      .for('update')
      .limit(1);
    if (payment === undefined) {
      throw new ConflictError(FINANCE_CORE_MESSAGES.paymentNotFound);
    }
    const plan = planVoid({
      status: entry.status,
      amountCents: Number(entry.amountCents),
      paidCents: Number(entry.paidCents),
      principalCents: Number(payment.principalCents),
      alreadyVoided: payment.voidedAt !== null,
    });
    if (!plan.ok) {
      throw new ConflictError(plan.message);
    }
    const [voided] = await tx
      .update(financePayments)
      .set({ voidedAt: new Date(), voidedBy: actor.id, voidReason: data.reason })
      .where(eq(financePayments.id, payment.id))
      .returning();
    if (voided === undefined) {
      throw new Error('Não foi possível estornar o recebimento.');
    }
    if (plan.newStatus !== entry.status) {
      FinanceEntryStatus.assertCanTransitionTo(entry.status, plan.newStatus);
    }
    const paidOn = latestPaidOn(
      (await activePaymentsOf(tx, entry.id)).map((row) => ({ ...row, voided: false })),
    );
    const [updated] = await tx
      .update(financeEntries)
      .set({ paidCents: plan.newPaidCents, status: plan.newStatus, paidOn, updatedBy: actor.id })
      .where(eq(financeEntries.id, entry.id))
      .returning();
    if (updated === undefined) {
      throw new Error('Não foi possível atualizar o título.');
    }
    const [accountRow] = await tx
      .select({ ulid: financeAccounts.ulid })
      .from(financeAccounts)
      .where(eq(financeAccounts.id, voided.accountId))
      .limit(1);
    await recordFinanceEvent(tx, {
      entity: FinanceEventEntity.Entry,
      entityUlid: updated.ulid,
      clientUlid: await clientUlidOf(tx, updated.clientId),
      event: FinanceEventType.PaymentVoided,
      actor: financeActor(ctx),
      before: { paidCents: Number(entry.paidCents), status: entry.status },
      after: {
        paymentUlid: voided.ulid,
        accountUlid: accountRow?.ulid ?? null,
        principalCents: Number(voided.principalCents),
        cashCents: Number(voided.cashCents),
        paidCents: plan.newPaidCents,
        status: plan.newStatus,
      },
      reason: data.reason,
    });
    let warning: string | null = null;
    if (updated.invoiceId !== null) {
      const [invoice] = await tx
        .select({ number: financeInvoices.number, status: financeInvoices.status })
        .from(financeInvoices)
        .where(eq(financeInvoices.id, updated.invoiceId))
        .limit(1);
      if (invoice !== undefined && invoice.status === 'issued') {
        warning = FINANCE_MESSAGES.voidWithInvoice(invoice.number);
      }
    }
    return {
      payment: voided,
      entry: updated,
      message:
        updated.direction === 'receivable'
          ? FINANCE_CORE_MESSAGES.paymentVoided
          : FINANCE_CORE_MESSAGES.payableVoided,
      warning,
    };
  });
}
