import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { financeEntries, financeInvoices } from '@/server/db/schema';
import { ConflictError, ForbiddenError, ValidationError } from '@/server/lib/errors';
import {
  cancelInvoice,
  clearInvoiceWaiver,
  registerInvoice,
  waiveInvoice,
} from '@/server/modules/finance/invoices';
import { RoleName } from '@/shared/enums';
import { invoiceCoverageWarning } from '@/shared/rules/finance';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import {
  createFinanceEntry,
  createFinancePayment,
  reloadFinanceEntry,
} from '../../helpers/finance';
import { eventsOf, expectRejects } from '../../helpers/finance-core';

/**
 * Notas fiscais (ESPEC-FASES-2-4, H.2.2-G e H.5; passo F4-3): uma nota cobre vários títulos do
 * mesmo cliente, número único entre as emitidas (a cancelada libera), soma diferente só avisa,
 * cancelar devolve os títulos para "sem nota", "Nota não exigida" com motivo e o desfazer.
 */

beforeEach(async () => {
  await resetDb();
});

async function owner() {
  return contextFor(await createUser({ role: RoleName.Owner }));
}

function invoiceInput(
  clientUlid: string,
  entryUlids: string[],
  overrides: Record<string, unknown> = {},
) {
  return {
    clientUlid,
    number: '1234',
    issuedOn: '2027-01-08',
    amount: '3.000,00',
    accessKey: '',
    verificationUrl: 'https://www.nfse.gov.br/consulta/1234',
    entryUlids,
    visibleToClient: 'on',
    ...overrides,
  };
}

describe('registrar nota emitida', () => {
  it('cobre dois títulos pagos do mesmo cliente, sem aviso quando a soma bate', async () => {
    const ctx = await owner();
    const client = await createClient();
    const a = await createFinanceEntry({ clientId: client.id });
    const b = await createFinanceEntry({ clientId: client.id });
    await createFinancePayment({ entry: a });
    await createFinancePayment({ entry: b });

    const result = await registerInvoice(ctx, invoiceInput(client.ulid, [a.ulid, b.ulid]));
    expect(result.message).toBe('Nota 1234 registrada. O cliente vê o PDF em Pagamentos.');
    expect(result.warning).toBeNull();
    expect(result.invoice).toMatchObject({
      clientId: client.id,
      number: '1234',
      amountCents: 300_000,
      status: 'issued',
      visibleToClient: true,
    });
    expect((await reloadFinanceEntry(a.id)).invoiceId).toBe(result.invoice.id);
    expect((await reloadFinanceEntry(b.id)).invoiceId).toBe(result.invoice.id);
    expect((await eventsOf(result.invoice.ulid)).map((event) => event.event)).toEqual([
      'invoice_registered',
    ]);
    expect((await eventsOf(a.ulid)).map((event) => event.event)).toEqual(['invoice_registered']);
  });

  it('soma dos títulos diferente do valor da nota só avisa', async () => {
    const ctx = await owner();
    const client = await createClient();
    const a = await createFinanceEntry({ clientId: client.id });
    const result = await registerInvoice(ctx, invoiceInput(client.ulid, [a.ulid]));
    expect(result.warning).toBe(invoiceCoverageWarning(300_000, 150_000));
  });

  it('título de outro cliente, a pagar ou já em outra nota é recusado', async () => {
    const ctx = await owner();
    const client = await createClient();
    const other = await createFinanceEntry();
    const otherError = await expectRejects(
      registerInvoice(ctx, invoiceInput(client.ulid, [other.ulid])),
      ValidationError,
    );
    expect(otherError.fieldErrors.entryUlids).toEqual([
      FINANCE_CORE_MESSAGES.invoiceEntryOtherClient,
    ]);

    const bill = await createFinanceEntry({ direction: 'payable' });
    const billError = await expectRejects(
      registerInvoice(ctx, invoiceInput(client.ulid, [bill.ulid])),
      ValidationError,
    );
    expect(billError.fieldErrors.entryUlids).toEqual([
      FINANCE_CORE_MESSAGES.invoiceEntryNotReceivable,
    ]);

    const mine = await createFinanceEntry({ clientId: client.id });
    await registerInvoice(ctx, invoiceInput(client.ulid, [mine.ulid]));
    const taken = await expectRejects(
      registerInvoice(ctx, invoiceInput(client.ulid, [mine.ulid], { number: '9999' })),
      ConflictError,
    );
    expect(taken.message).toBe(FINANCE_CORE_MESSAGES.invoiceEntryTaken(mine.code ?? '', '1234'));
  });

  it('número repetido entre as emitidas: 422; depois de cancelada, o número fica livre', async () => {
    const ctx = await owner();
    const client = await createClient();
    const a = await createFinanceEntry({ clientId: client.id });
    const b = await createFinanceEntry({ clientId: client.id });
    const first = await registerInvoice(ctx, invoiceInput(client.ulid, [a.ulid]));
    const duplicate = await expectRejects(
      registerInvoice(ctx, invoiceInput(client.ulid, [b.ulid])),
      ValidationError,
    );
    expect(duplicate.fieldErrors.number).toEqual([
      FINANCE_CORE_MESSAGES.invoiceNumberTaken('1234'),
    ]);

    const canceled = await cancelInvoice(ctx, {
      invoiceUlid: first.invoice.ulid,
      reason: 'Emitida com valor errado',
    });
    expect(canceled.message).toBe(FINANCE_CORE_MESSAGES.invoiceCanceled('1234'));
    expect(canceled.invoice.status).toBe('canceled');
    expect((await reloadFinanceEntry(a.id)).invoiceId).toBeNull();
    expect((await eventsOf(a.ulid)).map((event) => event.event)).toEqual([
      'invoice_registered',
      'invoice_canceled',
    ]);

    const again = await registerInvoice(ctx, invoiceInput(client.ulid, [a.ulid, b.ulid]));
    expect(again.invoice.number).toBe('1234');
    const all = await getDb()
      .select()
      .from(financeInvoices)
      .where(eq(financeInvoices.number, '1234'));
    expect(all).toHaveLength(2);

    await expectRejects(
      cancelInvoice(ctx, { invoiceUlid: first.invoice.ulid, reason: 'De novo' }),
      ConflictError,
    );
  });

  it('título cancelado não entra na nota', async () => {
    const ctx = await owner();
    const client = await createClient();
    const entry = await createFinanceEntry({
      clientId: client.id,
      status: 'canceled',
      canceledAt: new Date(),
      cancelReason: 'Desistiu',
    });
    const error = await expectRejects(
      registerInvoice(ctx, invoiceInput(client.ulid, [entry.ulid])),
      ValidationError,
    );
    expect(error.fieldErrors.entryUlids).toEqual([
      FINANCE_CORE_MESSAGES.invoiceEntryCanceled(entry.code ?? ''),
    ]);
  });

  it('gestor não registra nota (403)', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const entry = await createFinanceEntry({ clientId: client.id });
    await expectRejects(
      registerInvoice(await contextFor(gestor), invoiceInput(client.ulid, [entry.ulid])),
      ForbiddenError,
    );
  });
});

describe('Nota não exigida', () => {
  it('marca com motivo, desfaz, e registrar a nota limpa o motivo', async () => {
    const ctx = await owner();
    const client = await createClient();
    const entry = await createFinanceEntry({ clientId: client.id });
    const waived = await waiveInvoice(ctx, {
      entryUlid: entry.ulid,
      reason: 'Pessoa física sem pedido',
    });
    expect(waived.message).toBe(FINANCE_CORE_MESSAGES.invoiceWaived);
    expect(waived.entry.invoiceWaivedReason).toBe('Pessoa física sem pedido');

    const cleared = await clearInvoiceWaiver(ctx, { entryUlid: entry.ulid });
    expect(cleared.entry.invoiceWaivedReason).toBeNull();

    await waiveInvoice(ctx, { entryUlid: entry.ulid, reason: 'Pessoa física sem pedido' });
    await registerInvoice(ctx, invoiceInput(client.ulid, [entry.ulid]));
    const after = await reloadFinanceEntry(entry.id);
    expect(after.invoiceWaivedReason).toBeNull();
    expect(after.invoiceId).not.toBeNull();

    const blocked = await expectRejects(
      waiveInvoice(ctx, { entryUlid: entry.ulid, reason: 'Não precisa' }),
      ConflictError,
    );
    expect(blocked.message).toBe(FINANCE_CORE_MESSAGES.invoiceWaiveHasInvoice('1234'));
    expect((await eventsOf(entry.ulid)).map((event) => [event.event, event.reason])).toEqual([
      ['invoice_waived', 'Pessoa física sem pedido'],
      ['updated', null],
      ['invoice_waived', 'Pessoa física sem pedido'],
      ['invoice_registered', null],
    ]);
  });

  it('a pagar não tem nota (409)', async () => {
    const ctx = await owner();
    const bill = await createFinanceEntry({ direction: 'payable' });
    await expectRejects(
      waiveInvoice(ctx, { entryUlid: bill.ulid, reason: 'Despesa' }),
      ConflictError,
    );
    const [row] = await getDb().select().from(financeEntries).where(eq(financeEntries.id, bill.id));
    expect(row?.invoiceWaivedReason).toBeNull();
  });
});
