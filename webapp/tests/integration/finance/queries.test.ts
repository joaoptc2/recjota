import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { quotes } from '@/server/db/schema';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import {
  clientFinanceCard,
  getEntryDetail,
  getFinanceSummary,
  getRecurrenceDetail,
  listFinanceCategories,
  listInvoices,
  listPayables,
  listPendingQuoteInstallments,
  listReceivables,
  listRecurrences,
  listWithoutInvoice,
  portalPaymentDetail,
  portalPayments,
  portalPaymentsSummary,
} from '@/server/modules/finance/queries';
import { FinanceRecurrenceStatus, InstallmentDueKind, QuoteStatus, RoleName } from '@/shared/enums';
import {
  FINANCE_ERASED_CLIENT_LABEL,
  FINANCE_PAGE_SIZE,
  FINANCE_ROUTES,
} from '@/shared/finance-view';
import { contextFor } from '../../helpers/auth';
import { createQuoteAcceptance, createSentQuote } from '../../helpers/commercial';
import { resetDb } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import {
  createFinanceAccount,
  createFinanceClientProfile,
  createFinanceEntry,
  createFinanceFile,
  createFinanceInvoice,
  createFinancePayment,
  createFinanceRecurrence,
} from '../../helpers/finance';
import { expectRejects } from '../../helpers/finance-core';

/**
 * Consultas do financeiro (ESPEC-FASES-2-4, H.5, H.7 e H.4; passo F4-7): Resumo, A receber (o
 * gestor só os clientes vinculados), A pagar, detalhe, parcelas aguardando data, sem nota, notas,
 * fees, a seção do cliente e o portal "Pagamentos". "Hoje" é 12/01/2027 (terça) em Recife; a
 * semana vai até domingo, 17/01.
 */

const NOW = new Date('2027-01-12T15:00:00.000Z');

beforeEach(async () => {
  await resetDb();
});

async function as(role: RoleName, clients: Array<{ id: number }> = []) {
  return contextFor(await createUser({ role, clients }));
}

/**
 * Clientes A ("Clínica Sol") e B ("Padaria Lua"). Do A: R$ 1.000 vence 15/01 (esta semana),
 * R$ 500 vencido em 05/01 (R$ 200 já pagos), R$ 700 vence 20/01, um pago sem nota, um pago com
 * "Nota não exigida", um pago com nota, um cancelado. Do B: R$ 300 vencido em 04/01. Um a pagar
 * da agência na semana e um a receber anonimizado pela LGPD.
 */
async function scenario() {
  const a = await createClient({ name: 'Clínica Sol' });
  const b = await createClient({ name: 'Padaria Lua' });
  const account = await createFinanceAccount({ name: 'Itaú PJ' });
  const week = await createFinanceEntry({
    clientId: a.id,
    amountCents: 100_000,
    dueOn: '2027-01-15',
  });
  const overdueA = await createFinanceEntry({
    clientId: a.id,
    amountCents: 50_000,
    dueOn: '2027-01-05',
  });
  await createFinancePayment({
    entry: overdueA,
    account,
    principalCents: 20_000,
    columns: { paidOn: '2027-01-06' },
  });
  const later = await createFinanceEntry({
    clientId: a.id,
    amountCents: 70_000,
    dueOn: '2027-01-20',
  });
  const paidNoInvoice = await createFinanceEntry({
    clientId: a.id,
    description: 'Ensaio de dezembro',
    dueOn: '2027-01-02',
  });
  await createFinancePayment({
    entry: paidNoInvoice,
    account,
    columns: { paidOn: '2027-01-03' },
  });
  const waived = await createFinanceEntry({
    clientId: a.id,
    invoiceWaivedReason: 'Cliente pessoa física',
    dueOn: '2027-01-02',
  });
  await createFinancePayment({ entry: waived, account, columns: { paidOn: '2027-01-03' } });
  const invoice = await createFinanceInvoice({ clientId: a.id, number: '555' });
  const invoiced = await createFinanceEntry({
    clientId: a.id,
    invoiceId: invoice.id,
    dueOn: '2027-01-01',
  });
  await createFinancePayment({ entry: invoiced, account, columns: { paidOn: '2027-01-01' } });
  const canceled = await createFinanceEntry({
    clientId: a.id,
    status: 'canceled',
    canceledAt: NOW,
    cancelReason: 'Lançado em dobro',
    dueOn: '2027-01-14',
  });
  const overdueB = await createFinanceEntry({
    clientId: b.id,
    amountCents: 30_000,
    dueOn: '2027-01-04',
  });
  const bill = await createFinanceEntry({
    direction: 'payable',
    amountCents: 40_000,
    dueOn: '2027-01-16',
  });
  const erased = await createFinanceEntry({
    clientId: null,
    anonymizedAt: NOW,
    counterpartyName: null,
    amountCents: 90_000,
    dueOn: '2027-03-10',
  });
  return {
    a,
    b,
    account,
    invoice,
    week,
    overdueA,
    later,
    paidNoInvoice,
    waived,
    invoiced,
    canceled,
    overdueB,
    bill,
    erased,
  };
}

describe('Resumo', () => {
  it('a receber até domingo, vencidos (valor e clientes), "Sem nota" e as duas listas', async () => {
    const s = await scenario();
    const view = await getFinanceSummary(await as(RoleName.Owner), NOW);
    expect(view.today).toBe('2027-01-12');
    expect(view.weekEnd).toBe('2027-01-17');
    expect(view.firstRun).toBe(false);
    expect(view.dueThisWeek).toEqual({ amountCents: 100_000, count: 1 });
    // R$ 300 (B) + R$ 300 de saldo do vencido de A.
    expect(view.overdue).toEqual({ amountCents: 60_000, clientCount: 2 });
    expect(view.withoutInvoiceCount).toBe(1);
    // Contas sem saldo inicial: "indisponível", nunca zero.
    expect(view.companyBalanceCents).toBeNull();
    expect(view.dueThisWeekRows.map((row) => row.ulid)).toEqual([s.week.ulid]);
    expect(view.overdueRows.map((row) => row.ulid)).toEqual([s.overdueB.ulid, s.overdueA.ulid]);
    expect(view.overdueRows[1]?.balanceCents).toBe(30_000);
    expect(view.overdueRows[1]?.overdueLabel).not.toBeNull();
  });

  it('primeira abertura: sem contas nem títulos', async () => {
    const view = await getFinanceSummary(await as(RoleName.Admin), NOW);
    expect(view.firstRun).toBe(true);
    expect(view.dueThisWeek).toEqual({ amountCents: 0, count: 0 });
    expect(view.dueThisWeekRows).toEqual([]);
  });

  it('gestor, criador e cliente: 403 (o Resumo é do financeiro inteiro)', async () => {
    const s = await scenario();
    for (const role of [RoleName.Gestor, RoleName.Criador, RoleName.ClientAdmin]) {
      await expectRejects(getFinanceSummary(await as(role, [s.a]), NOW), ForbiddenError);
    }
  });
});

describe('A receber', () => {
  it('padrão: só os em aberto, pelo vencimento; total do recorte e total sem filtro', async () => {
    const s = await scenario();
    const view = await listReceivables(await as(RoleName.Owner), {}, NOW);
    expect(view.filter).toBe('todos');
    expect(view.status).toBe('abertos');
    expect(view.rows.map((row) => row.ulid)).toEqual([
      s.overdueB.ulid,
      s.overdueA.ulid,
      s.week.ulid,
      s.later.ulid,
      s.erased.ulid,
    ]);
    expect(view.totals).toEqual({
      balanceCents: 30_000 + 30_000 + 100_000 + 70_000 + 90_000,
      count: 5,
    });
    expect(view.unfilteredTotal).toBe(9);
    expect(view.canCreate).toBe(true);
    expect(view.clients.map((c) => c.name)).toEqual(['Clínica Sol', 'Padaria Lua']);
    const erased = view.rows.find((row) => row.ulid === s.erased.ulid);
    expect(erased?.clientName).toBe(FINANCE_ERASED_CLIENT_LABEL);
    expect(erased?.canCollect).toBe(false);
    const partial = view.rows.find((row) => row.ulid === s.overdueA.ulid);
    expect(partial).toMatchObject({ balanceCents: 30_000, paidCents: 20_000, canCollect: true });
  });

  it('filtros de vencimento olham só o em aberto: vencidos, esta semana, este mês', async () => {
    const s = await scenario();
    const ctx = await as(RoleName.Owner);
    const ulids = async (query: Record<string, unknown>) =>
      (await listReceivables(ctx, query, NOW)).rows.map((row) => row.ulid);
    expect(await ulids({ filtro: 'vencidos', situacao: 'pagos' })).toEqual([
      s.overdueB.ulid,
      s.overdueA.ulid,
    ]);
    // O cancelado de 14/01 não entra na semana.
    expect(await ulids({ filtro: 'semana' })).toEqual([s.week.ulid]);
    expect(await ulids({ filtro: 'mes' })).toEqual([s.week.ulid, s.later.ulid]);
  });

  it('situação: pagos (o mais recente primeiro), cancelados, todas', async () => {
    const s = await scenario();
    const ctx = await as(RoleName.Owner);
    const paid = await listReceivables(ctx, { situacao: 'pagos' }, NOW);
    expect(paid.rows.map((row) => row.ulid)).toEqual([
      s.waived.ulid,
      s.paidNoInvoice.ulid,
      s.invoiced.ulid,
    ]);
    expect(paid.rows.every((row) => row.balanceCents === 0)).toBe(true);
    const canceled = await listReceivables(ctx, { situacao: 'cancelados' }, NOW);
    expect(canceled.rows.map((row) => row.ulid)).toEqual([s.canceled.ulid]);
    expect((await listReceivables(ctx, { situacao: 'todos' }, NOW)).total).toBe(9);
  });

  it('cliente do filtro: o dele; ULID desconhecido = lista vazia; malformado = sem filtro', async () => {
    const s = await scenario();
    const ctx = await as(RoleName.Owner);
    const onlyB = await listReceivables(ctx, { cliente: s.b.ulid }, NOW);
    expect(onlyB.rows.map((row) => row.ulid)).toEqual([s.overdueB.ulid]);
    expect(onlyB.clientUlid).toBe(s.b.ulid);
    const unknown = await listReceivables(ctx, { cliente: '01ARZ3NDEKTSV4RRFFQ69G5FAV' }, NOW);
    expect(unknown.rows).toEqual([]);
    expect(unknown.unfilteredTotal).toBe(9);
    const malformed = await listReceivables(ctx, { cliente: "1' or '1'='1" }, NOW);
    expect(malformed.clientUlid).toBeNull();
    expect(malformed.total).toBe(5);
  });

  it('gestor vê só os clientes vinculados (nem o anonimizado); não lança nem registra recebimento', async () => {
    const s = await scenario();
    const ctx = await as(RoleName.Gestor, [s.a]);
    const view = await listReceivables(ctx, { situacao: 'todos' }, NOW);
    expect(view.total).toBe(7);
    expect(view.rows.every((row) => row.clientUlid === s.a.ulid)).toBe(true);
    expect(view.clients.map((c) => c.ulid)).toEqual([s.a.ulid]);
    expect(view.canCreate).toBe(false);
    const open = view.rows.find((row) => row.ulid === s.week.ulid);
    expect(open?.canCollect).toBe(true);
    expect(open?.canRegisterPayment).toBe(false);
    // Filtro com o cliente de fora: vazio, nunca o outro cliente.
    expect((await listReceivables(ctx, { cliente: s.b.ulid }, NOW)).rows).toEqual([]);
  });

  it('criador e usuário do cliente: 403', async () => {
    const s = await scenario();
    await expectRejects(
      listReceivables(await as(RoleName.Criador, [s.a]), {}, NOW),
      ForbiddenError,
    );
    await expectRejects(
      listReceivables(await as(RoleName.ClientAdmin, [s.a]), {}, NOW),
      ForbiddenError,
    );
  });

  it('páginas de 20; página fora do intervalo vai para a última', async () => {
    const client = await createClient();
    for (let i = 0; i < FINANCE_PAGE_SIZE + 1; i += 1) {
      await createFinanceEntry({ clientId: client.id, amountCents: 1_000 + i });
    }
    const ctx = await as(RoleName.Owner);
    const first = await listReceivables(ctx, {}, NOW);
    expect(first.rows).toHaveLength(FINANCE_PAGE_SIZE);
    expect(first.totalPages).toBe(2);
    expect(first.totals.count).toBe(FINANCE_PAGE_SIZE + 1);
    const last = await listReceivables(ctx, { pagina: '99' }, NOW);
    expect(last.page).toBe(2);
    expect(last.rows).toHaveLength(1);
  });
});

describe('A pagar', () => {
  it('owner vê o que a agência deve, com a categoria e o favorecido; gestor 403', async () => {
    const s = await scenario();
    const view = await listPayables(await as(RoleName.Owner), {}, NOW);
    expect(view.rows.map((row) => row.ulid)).toEqual([s.bill.ulid]);
    expect(view.rows[0]).toMatchObject({
      counterpartyName: 'Fotógrafo parceiro',
      categoryName: 'Freelancer',
      amountCents: 40_000,
    });
    expect(view.totals).toEqual({ balanceCents: 40_000, count: 1 });
    await expectRejects(listPayables(await as(RoleName.Gestor, [s.a]), {}, NOW), ForbiddenError);
  });
});

describe('detalhe do título', () => {
  it('owner: valores, recebimentos (estorno marcado), arquivos, nota emitida e o que pode fazer', async () => {
    const s = await scenario();
    await createFinancePayment({
      entry: s.week,
      account: s.account,
      settle: false,
      principalCents: 5_000,
      columns: { paidOn: '2027-01-11', voidedAt: NOW, voidReason: 'Valor errado' },
    });
    await createFinanceFile({ entry: s.week });
    const detail = await getEntryDetail(await as(RoleName.Owner), s.week.ulid, NOW);
    expect(detail.clientName).toBe('Clínica Sol');
    expect(detail.balanceCents).toBe(100_000);
    expect(detail.payments).toHaveLength(1);
    expect(detail.payments[0]).toMatchObject({ voided: true, voidReason: 'Valor errado' });
    expect(detail.files[0]?.url).toBe(FINANCE_ROUTES.file(detail.files[0]?.ulid ?? ''));
    expect(detail.can).toEqual({
      update: true,
      cancel: true,
      reopen: false,
      registerPayment: true,
      voidPayment: true,
      manageInvoice: true,
      collect: true,
      recordContact: true,
      manageFiles: true,
    });
    const invoiced = await getEntryDetail(await as(RoleName.Owner), s.invoiced.ulid, NOW);
    expect(invoiced.invoiceNumber).toBe('555');
    expect(invoiced.can.registerPayment).toBe(false);
  });

  it('gestor vinculado vê e cobra, sem editar; sem vínculo, no a pagar e no portal: 403; ULID inexistente: 404', async () => {
    const s = await scenario();
    const gestor = await as(RoleName.Gestor, [s.a]);
    const detail = await getEntryDetail(gestor, s.week.ulid, NOW);
    expect(detail.can.update).toBe(false);
    expect(detail.can.collect).toBe(true);
    expect(detail.can.manageFiles).toBe(false);
    await expectRejects(getEntryDetail(gestor, s.overdueB.ulid, NOW), ForbiddenError);
    await expectRejects(getEntryDetail(gestor, s.bill.ulid, NOW), ForbiddenError);
    await expectRejects(getEntryDetail(gestor, s.erased.ulid, NOW), ForbiddenError);
    await expectRejects(
      getEntryDetail(await as(RoleName.ClientAdmin, [s.a]), s.week.ulid, NOW),
      ForbiddenError,
    );
    await expectRejects(getEntryDetail(gestor, '01ARZ3NDEKTSV4RRFFQ69G5FAV', NOW), NotFoundError);
    await expectRejects(getEntryDetail(gestor, 'nada', NOW), NotFoundError);
  });

  it('o gestor não vê o nome da conta (do título nem dos recebimentos); owner e admin veem (F415-05)', async () => {
    const s = await scenario();
    const gestor = await as(RoleName.Gestor, [s.a]);
    const received = await createFinanceEntry({ clientId: s.a.id, accountId: s.account.id });
    await createFinancePayment({ entry: received, account: s.account });
    const forGestor = await getEntryDetail(gestor, received.ulid, NOW);
    expect(forGestor.accountName).toBeNull();
    expect(forGestor.payments).toHaveLength(1);
    expect(forGestor.payments.map((payment) => payment.accountName)).toEqual([null]);
    expect(JSON.stringify(forGestor)).not.toContain('Itaú PJ');
    for (const role of [RoleName.Owner, RoleName.Admin]) {
      const detail = await getEntryDetail(await as(role), received.ulid, NOW);
      expect(detail.accountName, role).toBe('Itaú PJ');
      expect(detail.payments[0]?.accountName, role).toBe('Itaú PJ');
    }
  });

  it('título anonimizado pela LGPD: o owner vê, mas nenhuma ação vem liberada (F415-03)', async () => {
    const s = await scenario();
    await createFinancePayment({
      entry: s.erased,
      account: s.account,
      settle: false,
      principalCents: 1_000,
    });
    await createFinanceFile({ entry: s.erased });
    for (const role of [RoleName.Owner, RoleName.Admin]) {
      const detail = await getEntryDetail(await as(role), s.erased.ulid, NOW);
      expect(detail.files).toHaveLength(1);
      expect(detail.can, role).toEqual({
        update: false,
        cancel: false,
        reopen: false,
        registerPayment: false,
        voidPayment: false,
        manageInvoice: false,
        collect: false,
        recordContact: false,
        manageFiles: false,
      });
    }
  });
});

describe('parcelas aguardando data', () => {
  async function releasedQuote(clientId: number, release = true) {
    const sent = await createSentQuote({
      clientId,
      installments: [
        { label: 'Entrada', amountCents: 100_000, dueKind: InstallmentDueKind.OnAcceptance },
        {
          label: 'Saldo na entrega',
          amountCents: 150_000,
          dueKind: InstallmentDueKind.OnDelivery,
          milestoneLabel: 'Entrega das fotos editadas',
        },
      ],
    });
    await createQuoteAcceptance({ quote: sent.quote, version: sent.version });
    if (release) {
      await getDb()
        .update(quotes)
        .set({ billingReleasedAt: NOW })
        .where(eq(quotes.id, sent.quote.id));
    }
    return sent;
  }

  it('parcela "na entrega" de orçamento liberado e sem título; o gestor vê, sem definir a data', async () => {
    const a = await createClient({ name: 'Clínica Sol' });
    const b = await createClient({ name: 'Padaria Lua' });
    const shown = await releasedQuote(a.id);
    const withEntry = await releasedQuote(a.id);
    await createFinanceEntry({
      clientId: a.id,
      quoteId: withEntry.quote.id,
      quoteInstallmentId: withEntry.installments[1]?.id,
    });
    await releasedQuote(a.id, false);
    const canceled = await releasedQuote(b.id);
    await getDb()
      .update(quotes)
      .set({ status: QuoteStatus.Canceled })
      .where(eq(quotes.id, canceled.quote.id));
    const other = await releasedQuote(b.id);

    const rows = await listPendingQuoteInstallments(await as(RoleName.Owner));
    expect(rows.map((row) => row.installmentUlid)).toEqual([
      shown.installments[1]?.ulid,
      other.installments[1]?.ulid,
    ]);
    expect(rows[0]).toMatchObject({
      clientName: 'Clínica Sol',
      label: 'Saldo na entrega',
      milestoneLabel: 'Entrega das fotos editadas',
      amountCents: 150_000,
      canSetDueDate: true,
    });
    const gestorRows = await listPendingQuoteInstallments(await as(RoleName.Gestor, [a]));
    expect(gestorRows.map((row) => row.installmentUlid)).toEqual([shown.installments[1]?.ulid]);
    expect(gestorRows[0]?.canSetDueDate).toBe(false);
    await expectRejects(
      listPendingQuoteInstallments(await as(RoleName.Criador, [a])),
      ForbiddenError,
    );
  });
});

describe('sem nota, notas, categorias e fees', () => {
  it('"Recebimentos sem nota": pago, sem nota e sem "Nota não exigida"', async () => {
    const s = await scenario();
    const page = await listWithoutInvoice(await as(RoleName.Owner));
    expect(page.rows.map((row) => row.ulid)).toEqual([s.paidNoInvoice.ulid]);
    expect(page.rows[0]).toMatchObject({ clientName: 'Clínica Sol', paidOnLabel: '03/01/2027' });
    await expectRejects(listWithoutInvoice(await as(RoleName.Gestor, [s.a])), ForbiddenError);
  });

  it('notas com quantos títulos cobrem; cliente excluído aparece como "Cliente excluído"', async () => {
    const s = await scenario();
    await createFinanceInvoice({ clientId: null, number: '556', issuedOn: '2027-01-09' });
    const page = await listInvoices(await as(RoleName.Owner));
    expect(page.rows.map((row) => [row.number, row.clientName, row.entryCount])).toEqual([
      ['556', FINANCE_ERASED_CLIENT_LABEL, 0],
      ['555', 'Clínica Sol', 1],
    ]);
    await expectRejects(listInvoices(await as(RoleName.Gestor, [s.a])), ForbiddenError);
  });

  it('categorias por tipo (o gestor não lê)', async () => {
    await scenario();
    const rows = await listFinanceCategories(await as(RoleName.Owner));
    expect(rows.some((row) => row.name === 'Fee mensal' && row.isSystem)).toBe(true);
    await expectRejects(listFinanceCategories(await as(RoleName.Gestor)), ForbiddenError);
  });

  it('fees: ativos, pausados e encerrados nessa ordem; detalhe com valores e títulos gerados', async () => {
    const a = await createClient({ name: 'Clínica Sol' });
    const b = await createClient({ name: 'Padaria Lua' });
    const active = await createFinanceRecurrence({ clientId: b.id, amountCents: 320_000 });
    await createFinanceRecurrence({ clientId: a.id, status: FinanceRecurrenceStatus.Ended });
    await createFinanceRecurrence({ clientId: a.id, status: FinanceRecurrenceStatus.Paused });
    await createFinanceEntry({
      clientId: b.id,
      recurrenceId: active.recurrence.id,
      competence: '2027-01-01',
      amountCents: 320_000,
    });
    const ctx = await as(RoleName.Owner);
    const page = await listRecurrences(ctx, {}, NOW);
    expect(page.rows.map((row) => row.status)).toEqual(['active', 'paused', 'ended']);
    expect(page.rows[0]).toMatchObject({ clientName: 'Padaria Lua', currentAmountCents: 320_000 });
    expect(page.rows[2]?.nextCompetenceLabel).toBeNull();
    const detail = await getRecurrenceDetail(ctx, active.recurrence.ulid, NOW);
    expect(detail.amounts).toEqual([
      {
        validFrom: '2027-01-01',
        validFromLabel: 'a partir de jan/2027',
        amountCents: 320_000,
        reason: null,
      },
    ]);
    expect(detail.entries).toHaveLength(1);
    expect(detail.canManage).toBe(true);
    const gestor = await as(RoleName.Gestor, [b]);
    await expectRejects(listRecurrences(gestor, {}, NOW), ForbiddenError);
    await expectRejects(getRecurrenceDetail(gestor, active.recurrence.ulid, NOW), ForbiddenError);
    await expectRejects(getRecurrenceDetail(ctx, '01ARZ3NDEKTSV4RRFFQ69G5FAV', NOW), NotFoundError);
  });
});

describe('seção Financeiro do cliente', () => {
  it('owner: em aberto, vencidos, próximo vencimento, fees, títulos e contato de cobrança', async () => {
    const s = await scenario();
    await createFinanceRecurrence({ clientId: s.a.id });
    await createFinanceRecurrence({ clientId: s.a.id, status: FinanceRecurrenceStatus.Ended });
    await createFinanceClientProfile({ clientId: s.a.id, contactPhone: null });
    const card = await clientFinanceCard(await as(RoleName.Owner), s.a.ulid, NOW);
    expect(card).not.toBeNull();
    if (card === null) return;
    expect(card.open).toEqual({ amountCents: 30_000 + 100_000 + 70_000, count: 3 });
    expect(card.overdue).toEqual({ amountCents: 30_000, count: 1 });
    expect(card.nextDue).toEqual({
      dueOn: '2027-01-15',
      dueLabel: '15/01/2027',
      balanceCents: 100_000,
    });
    expect(card.recurrences).toHaveLength(1);
    expect(card.entries.slice(0, 3).map((row) => row.ulid)).toEqual([
      s.overdueA.ulid,
      s.week.ulid,
      s.later.ulid,
    ]);
    expect(card.entries).toHaveLength(5);
    expect(card.hasChargeContact).toBe(true);
    expect(card.canManage).toBe(true);
  });

  it('gestor vinculado vê sem gerenciar; sem vínculo 403; criador e cliente: a seção some', async () => {
    const s = await scenario();
    const linked = await clientFinanceCard(await as(RoleName.Gestor, [s.a]), s.a.ulid, NOW);
    expect(linked?.canManage).toBe(false);
    expect(linked?.hasChargeContact).toBe(false);
    await expectRejects(
      clientFinanceCard(await as(RoleName.Gestor, [s.a]), s.b.ulid, NOW),
      ForbiddenError,
    );
    expect(await clientFinanceCard(await as(RoleName.Criador, [s.a]), s.a.ulid, NOW)).toBeNull();
    expect(
      await clientFinanceCard(await as(RoleName.ClientAdmin, [s.a]), s.a.ulid, NOW),
    ).toBeNull();
  });
});

describe('portal "Pagamentos"', () => {
  async function portalScenario() {
    const s = await scenario();
    const hidden = await createFinanceEntry({
      clientId: s.a.id,
      clientVisible: false,
      amountCents: 12_000,
      dueOn: '2027-01-18',
    });
    const oldPaid = await createFinanceEntry({ clientId: s.a.id, dueOn: '2025-12-01' });
    await createFinancePayment({
      entry: oldPaid,
      account: s.account,
      columns: { paidOn: '2025-12-01' },
    });
    const pdf = await createFinanceFile({ invoice: s.invoice, columns: { visibleToClient: true } });
    const visibleFile = await createFinanceFile({
      entry: s.week,
      columns: { visibleToClient: true },
    });
    await createFinanceFile({ entry: s.week, columns: { visibleToClient: false } });
    const portal = await as(RoleName.ClientAdmin, [s.a]);
    return { ...s, hidden, oldPaid, pdf, visibleFile, portal };
  }

  it('resumo do "Seu painel": só o visível em aberto do próprio cliente', async () => {
    const s = await portalScenario();
    expect(await portalPaymentsSummary(s.portal)).toEqual({
      openCount: 3,
      openCents: 30_000 + 100_000 + 70_000,
    });
  });

  it('abas: em aberto pelo vencimento, pagos de 12 meses (o mais recente primeiro), notas visíveis', async () => {
    const s = await portalScenario();
    const open = await portalPayments(s.portal, {}, NOW);
    expect(open.tab).toBe('aberto');
    expect(open.counts).toEqual({ aberto: 3, pagos: 3, notas: 1 });
    expect(open.payments.map((card) => card.ulid)).toEqual([
      s.overdueA.ulid,
      s.week.ulid,
      s.later.ulid,
    ]);
    const paid = await portalPayments(s.portal, { aba: 'pagos' }, NOW);
    expect(paid.payments.map((card) => card.ulid)).toEqual([
      s.waived.ulid,
      s.paidNoInvoice.ulid,
      s.invoiced.ulid,
    ]);
    expect(paid.payments[2]?.invoicePdfUrl).toBe(
      FINANCE_ROUTES.portalFile(s.invoiced.ulid, s.pdf.ulid),
    );
    const notes = await portalPayments(s.portal, { aba: 'notas' }, NOW);
    expect(notes.invoices).toEqual([
      {
        ulid: s.invoice.ulid,
        number: '555',
        issuedOnLabel: '08/01/2027',
        amountCents: 150_000,
        pdfUrl: FINANCE_ROUTES.portalFile(s.invoiced.ulid, s.pdf.ulid),
      },
    ]);
  });

  it('detalhe: só arquivos visíveis, sem observação; pode pagar o em aberto', async () => {
    const s = await portalScenario();
    const detail = await portalPaymentDetail(s.portal, s.week.ulid, NOW);
    expect(detail.canPay).toBe(true);
    expect(detail.files.map((file) => file.ulid)).toEqual([s.visibleFile.ulid]);
    expect(detail.files[0]?.url).toBe(FINANCE_ROUTES.portalFile(s.week.ulid, s.visibleFile.ulid));
    expect(detail).not.toHaveProperty('notes');
    const paid = await portalPaymentDetail(s.portal, s.invoiced.ulid, NOW);
    expect(paid.canPay).toBe(false);
    expect(paid.invoice?.number).toBe('555');
  });

  it('título oculto, cancelado, de outro cliente, usuário da agência e client_viewer: 403', async () => {
    const s = await portalScenario();
    for (const ulid of [s.hidden.ulid, s.canceled.ulid, s.overdueB.ulid]) {
      await expectRejects(portalPaymentDetail(s.portal, ulid, NOW), ForbiddenError);
    }
    const owner = await as(RoleName.Owner);
    await expectRejects(portalPaymentDetail(owner, s.week.ulid, NOW), ForbiddenError);
    await expectRejects(portalPayments(owner, {}, NOW), ForbiddenError);
    const viewer = await as(RoleName.ClientViewer, [s.a]);
    await expectRejects(portalPayments(viewer, {}, NOW), ForbiddenError);
    await expectRejects(portalPaymentsSummary(viewer), ForbiddenError);
    await expectRejects(portalPaymentDetail(viewer, s.week.ulid, NOW), ForbiddenError);
  });
});
