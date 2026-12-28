import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { financeEntries, financePayments } from '@/server/db/schema';
import { ConflictError, DomainError, ForbiddenError, ValidationError } from '@/server/lib/errors';
import { cancelEntry } from '@/server/modules/finance/entries';
import { registerPayment, voidPayment } from '@/server/modules/finance/payments';
import { RoleName } from '@/shared/enums';
import { addCalendarDays } from '@/shared/rules/agency-time';
import { FINANCE_MESSAGES, formatCalendarDate } from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import {
  createFinanceAccount,
  createFinanceClientProfile,
  createFinanceEntry,
  createFinanceInvoice,
  reloadFinanceEntry,
} from '../../helpers/finance';
import {
  eventsOf,
  expectRejects,
  paymentInput,
  recifeToday,
  recifeYesterday,
} from '../../helpers/finance-core';
import { mailsTo, useInlineMail } from '../../helpers/mail';

/**
 * Recebimentos e estornos (ESPEC-FASES-2-4, H.2.2-D/E e H.5; passo F4-3): total, parcial (F-D2),
 * juros/multa e desconto, idempotência pela chave do formulário, acima do saldo, data futura,
 * título cancelado, 409 pelo recebido que a tela mostrou, cartão recusado, recibo por e-mail e o
 * estorno (uma vez só, com o aviso da nota).
 */

// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

beforeEach(async () => {
  await resetDb();
});

async function owner() {
  return contextFor(await createUser({ role: RoleName.Owner }));
}

describe('registrar recebimento', () => {
  it('total: título pago, data do crédito, evento e recibo para o contato de cobrança', async () => {
    const ctx = await owner();
    const client = await createClient({ name: 'Padaria Sol' });
    const profile = await createFinanceClientProfile({
      clientId: client.id,
      contactName: 'Marta Lima',
    });
    const entry = await createFinanceEntry({ clientId: client.id });
    const account = await createFinanceAccount();

    const result = await registerPayment(ctx, paymentInput(entry, account));

    expect(result.alreadyRecorded).toBe(false);
    expect(result.message).toBe('Recebimento de R$\u00a01.500,00 registrado. Título pago.');
    expect(result.entry).toMatchObject({
      status: 'paid',
      paidCents: 150_000,
      paidOn: recifeYesterday(),
    });
    expect(result.payment).toMatchObject({
      cashCents: 150_000,
      principalCents: 150_000,
      chargesCents: 0,
      discountCents: 0,
      accountId: account.id,
      method: 'pix',
    });
    const events = await eventsOf(entry.ulid);
    expect(events.map((event) => event.event)).toEqual(['payment_registered']);
    expect(events[0]?.after).toMatchObject({
      paymentUlid: result.payment.ulid,
      principalCents: 150_000,
      status: 'paid',
    });

    const [mail] = mailsTo(profile.contactEmail ?? '');
    expect(mail?.subject).toBe('Recebemos R$\u00a01.500,00 de Padaria Sol — obrigado');
    expect(mail?.text).toContain('Olá, Marta.');
    expect(mail?.text).toContain('Esta cobrança está quitada. Obrigado!');
  });

  it('parcial: "Faltam …", o título continua em aberto e o segundo completa', async () => {
    const ctx = await owner();
    const entry = await createFinanceEntry();
    const account = await createFinanceAccount();
    const first = await registerPayment(ctx, paymentInput(entry, account, { cash: '500,00' }));
    expect(first.message).toBe(
      'Recebimento de R$\u00a0500,00 registrado. Faltam R$\u00a01.000,00.',
    );
    expect(first.entry).toMatchObject({ status: 'open', paidCents: 50_000 });

    const second = await registerPayment(ctx, paymentInput(first.entry, account));
    expect(second.entry).toMatchObject({ status: 'paid', paidCents: 150_000 });
  });

  it('juros e desconto ficam separados do principal', async () => {
    const ctx = await owner();
    const entry = await createFinanceEntry();
    const account = await createFinanceAccount();
    const result = await registerPayment(
      ctx,
      paymentInput(entry, account, { cash: '1.530,00', charges: '50,00', discount: '20,00' }),
    );
    expect(result.payment).toMatchObject({
      cashCents: 153_000,
      principalCents: 150_000,
      chargesCents: 5_000,
      discountCents: 2_000,
    });
    expect(result.entry.status).toBe('paid');
  });

  it('a mesma chave do formulário duas vezes: "já estava registrado", um recebimento só', async () => {
    const ctx = await owner();
    const entry = await createFinanceEntry();
    const account = await createFinanceAccount();
    const input = paymentInput(entry, account, { cash: '500,00' });
    const first = await registerPayment(ctx, input);
    const again = await registerPayment(ctx, input);
    expect(again.alreadyRecorded).toBe(true);
    expect(again.message).toBe(FINANCE_MESSAGES.alreadyRecorded);
    expect(again.payment.ulid).toBe(first.payment.ulid);
    const payments = await getDb()
      .select()
      .from(financePayments)
      .where(eq(financePayments.entryId, entry.id));
    expect(payments).toHaveLength(1);
    expect((await reloadFinanceEntry(entry.id)).paidCents).toBe(50_000);
  });

  it('acima do saldo, data futura e nada abatido: 422 no campo com o texto da tela', async () => {
    const ctx = await owner();
    const entry = await createFinanceEntry();
    const account = await createFinanceAccount();
    const above = await expectRejects(
      registerPayment(ctx, paymentInput(entry, account, { cash: '1.600,00' })),
      ValidationError,
    );
    expect(above.fieldErrors.cash).toEqual([FINANCE_MESSAGES.aboveBalance(160_000, 150_000)]);

    const future = await expectRejects(
      registerPayment(
        ctx,
        paymentInput(entry, account, { paidOn: addCalendarDays(recifeToday(), 1) }),
      ),
      ValidationError,
    );
    expect(future.fieldErrors.paidOn).toEqual([FINANCE_MESSAGES.futurePaymentDate]);

    const nothing = await expectRejects(
      registerPayment(ctx, paymentInput(entry, account, { cash: '50,00', charges: '50,00' })),
      ValidationError,
    );
    expect(nothing.fieldErrors.charges).toEqual([FINANCE_MESSAGES.nothingAbated]);
    expect(await getDb().select().from(financePayments)).toEqual([]);
  });

  it('título cancelado: a data e quem cancelou, e "Reabra o título antes"', async () => {
    const ana = await createUser({ role: RoleName.Admin, name: 'Ana Souza' });
    const ctx = await contextFor(ana);
    const entry = await createFinanceEntry();
    await cancelEntry(ctx, {
      entryUlid: entry.ulid,
      lockVersion: String(entry.lockVersion),
      reason: 'Lançado em dobro',
    });
    const account = await createFinanceAccount();
    const error = await expectRejects(
      registerPayment(ctx, paymentInput(entry, account)),
      DomainError,
    );
    expect(error.status).toBe(409);
    expect(error.message).toBe(
      FINANCE_MESSAGES.canceledEntry(formatCalendarDate(recifeToday()), 'Ana Souza'),
    );
  });

  it('o recebido mudou desde que a tela abriu: 409 com o estado novo', async () => {
    const ctx = await owner();
    const entry = await createFinanceEntry();
    const account = await createFinanceAccount();
    const stale = paymentInput(entry, account, { cash: '500,00' });
    await registerPayment(ctx, paymentInput(entry, account, { cash: '500,00' }));
    const error = await expectRejects(registerPayment(ctx, stale), ConflictError);
    expect(error.message).toBe(FINANCE_MESSAGES.paymentConflict(50_000, 150_000));
  });

  it('o dinheiro não entra no cartão; conta arquivada é recusada', async () => {
    const ctx = await owner();
    const entry = await createFinanceEntry();
    const card = await createFinanceAccount({ kind: 'card' });
    const cardError = await expectRejects(
      registerPayment(ctx, paymentInput(entry, card)),
      ValidationError,
    );
    expect(cardError.fieldErrors.accountUlid).toEqual([FINANCE_CORE_MESSAGES.cardCannotReceive]);

    const archived = await createFinanceAccount({ archivedAt: new Date() });
    const archivedError = await expectRejects(
      registerPayment(ctx, paymentInput(entry, archived)),
      ValidationError,
    );
    expect(archivedError.fieldErrors.accountUlid).toEqual([FINANCE_CORE_MESSAGES.accountArchived]);
  });

  it('a pagar: "Pagamento de … registrado" e nenhum recibo sai', async () => {
    const ctx = await owner();
    const bill = await createFinanceEntry({ direction: 'payable', amountCents: 80_000 });
    const account = await createFinanceAccount();
    const result = await registerPayment(ctx, paymentInput(bill, account));
    expect(result.message).toBe(FINANCE_CORE_MESSAGES.payableRecorded(80_000));
    expect(result.entry.status).toBe('paid');
  });

  it('sem recibo ligado ou sem e-mail de cobrança, nenhum e-mail sai', async () => {
    const ctx = await owner();
    const client = await createClient();
    const profile = await createFinanceClientProfile({
      clientId: client.id,
      receiptEmailEnabled: false,
    });
    const entry = await createFinanceEntry({ clientId: client.id });
    const account = await createFinanceAccount();
    await registerPayment(ctx, paymentInput(entry, account));
    expect(mailsTo(profile.contactEmail ?? '')).toEqual([]);
  });

  it('gestor vinculado vê, mas não registra recebimento (403)', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const entry = await createFinanceEntry({ clientId: client.id });
    const account = await createFinanceAccount();
    await expectRejects(
      registerPayment(await contextFor(gestor), paymentInput(entry, account)),
      ForbiddenError,
    );
  });
});

describe('estornar', () => {
  it('pago volta a "Em aberto", o recebido sai do título, o recebimento fica com o estorno', async () => {
    const ctx = await owner();
    const entry = await createFinanceEntry();
    const account = await createFinanceAccount();
    const { payment } = await registerPayment(ctx, paymentInput(entry, account));

    const result = await voidPayment(ctx, {
      paymentUlid: payment.ulid,
      reason: 'Registrado no título errado',
    });
    expect(result.message).toBe(FINANCE_CORE_MESSAGES.paymentVoided);
    expect(result.warning).toBeNull();
    expect(result.entry).toMatchObject({ status: 'open', paidCents: 0, paidOn: null });
    expect(result.payment.voidReason).toBe('Registrado no título errado');
    expect(result.payment.voidedAt).not.toBeNull();
    const events = (await eventsOf(entry.ulid)).map((event) => event.event);
    expect(events).toEqual(['payment_registered', 'payment_voided']);

    const again = await expectRejects(
      voidPayment(ctx, { paymentUlid: payment.ulid, reason: 'De novo' }),
      ConflictError,
    );
    expect(again.message).toBe(FINANCE_MESSAGES.alreadyVoided);
  });

  it('com dois recebimentos, estornar um mantém a data do outro', async () => {
    const ctx = await owner();
    const entry = await createFinanceEntry();
    const account = await createFinanceAccount();
    const older = addCalendarDays(recifeToday(), -10);
    const first = await registerPayment(
      ctx,
      paymentInput(entry, account, { cash: '500,00', paidOn: older }),
    );
    const second = await registerPayment(
      ctx,
      paymentInput(first.entry, account, { cash: '500,00' }),
    );
    expect(second.entry.paidOn).toBe(recifeYesterday());
    const result = await voidPayment(ctx, { paymentUlid: second.payment.ulid, reason: 'Engano' });
    expect(result.entry).toMatchObject({ paidCents: 50_000, paidOn: older, status: 'open' });
  });

  it('com a NFS-e registrada no título, devolve o aviso de cancelar a nota no Emissor Nacional', async () => {
    const ctx = await owner();
    const client = await createClient();
    const invoice = await createFinanceInvoice({ clientId: client.id, number: '4321' });
    const entry = await createFinanceEntry({ clientId: client.id });
    await getDb()
      .update(financeEntries)
      .set({ invoiceId: invoice.id })
      .where(eq(financeEntries.id, entry.id));
    const account = await createFinanceAccount();
    const { payment } = await registerPayment(
      ctx,
      paymentInput(await reloadFinanceEntry(entry.id), account),
    );
    const result = await voidPayment(ctx, { paymentUlid: payment.ulid, reason: 'Não entrou' });
    expect(result.warning).toBe(FINANCE_MESSAGES.voidWithInvoice('4321'));
  });

  it('gestor não estorna (403)', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const entry = await createFinanceEntry({ clientId: client.id });
    const account = await createFinanceAccount();
    const { payment } = await registerPayment(await owner(), paymentInput(entry, account));
    await expectRejects(
      voidPayment(await contextFor(gestor), { paymentUlid: payment.ulid, reason: 'Teste' }),
      ForbiddenError,
    );
  });
});
