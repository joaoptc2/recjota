import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { clients, settings } from '@/server/db/schema';
import { ForbiddenError } from '@/server/lib/errors';
import {
  accountBalancesAt,
  getCashflow,
  projection,
  realizedByMonth,
  simulateDelay,
} from '@/server/modules/finance/cashflow';
import { accountBalances } from '@/server/modules/finance/queries';
import { FinanceRecurrenceStatus, RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import {
  createFinanceAccount,
  createFinanceEntry,
  createFinancePayment,
  createFinanceRecurrence,
  financeCategory,
} from '../../helpers/finance';
import { expectRejects } from '../../helpers/finance-core';

/**
 * Saldo, realizado, projeção e simulação (ESPEC-FASES-2-4, H.5, H.1 E7/E8 e F-D17; passo F4-7),
 * contra o banco: o servidor soma no SQL e as regras puras decidem. "Hoje" é 12/01/2027 (terça)
 * em Recife; o imposto do mês vence no dia do DAS (20) do mês seguinte, pela alíquota efetiva.
 */

const NOW = new Date('2027-01-12T15:00:00.000Z');

beforeEach(async () => {
  await resetDb();
});

async function owner() {
  return contextFor(await createUser({ role: RoleName.Owner }));
}

async function setTax(effectiveRateBps: number | null, dasDueDay = 20) {
  await getDb()
    .insert(settings)
    .values({ key: 'finance.tax', value: { effectiveRateBps, dasDueDay }, clientId: null });
}

/**
 * O cenário do fluxo:
 * - Conta A (da empresa): saldo inicial R$ 10.000,00 em 01/01/2027. Conta B (não é da empresa):
 *   R$ 5.000,00 na mesma data. Um cartão (sem saldo próprio).
 * - Dezembro: recebido R$ 10.000,00 do cliente X na conta A (antes do saldo inicial: fora do saldo,
 *   dentro do realizado e da base do imposto).
 * - Janeiro: recebido R$ 3.000,00 (X, conta A), R$ 2.000,00 (X, conta B); pago R$ 1.000,00 ao
 *   freelancer (conta A); um recebimento estornado (fora de tudo).
 * - Em aberto: X R$ 4.000,00 vence 20/01; Y R$ 1.500,00 vencido em 05/01; a pagar R$ 500,00 em
 *   25/01; um título planejado na conta B (fora) e um anonimizado pela LGPD (fora).
 * - Fee do cliente Y, ativo, cursor em fev/2027, vence dia 10: R$ 3.000,00 virtual em 10/02.
 *   Fee pausado e fee de cliente arquivado não entram.
 */
async function scenario() {
  const x = await createClient({ name: 'Clínica Sol' });
  const y = await createClient({ name: 'Padaria Lua' });
  const z = await createClient({ name: 'Estúdio Mar' });
  const archived = await createClient({ name: 'Loja Antiga' });
  await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, archived.id));

  const accountA = await createFinanceAccount({
    name: 'Itaú PJ',
    openingBalanceCents: 1_000_000,
    openingBalanceOn: '2027-01-01',
  });
  const accountB = await createFinanceAccount({
    name: 'Conta pessoal',
    isBusiness: false,
    openingBalanceCents: 500_000,
    openingBalanceOn: '2027-01-01',
  });
  const card = await createFinanceAccount({ name: 'Cartão Nubank', kind: 'card' });

  const december = await createFinanceEntry({
    clientId: x.id,
    competence: '2026-12-01',
    dueOn: '2026-12-15',
    amountCents: 1_000_000,
  });
  await createFinancePayment({
    entry: december,
    account: accountA,
    columns: { paidOn: '2026-12-15' },
  });

  const r1 = await createFinanceEntry({
    clientId: x.id,
    amountCents: 300_000,
    dueOn: '2027-01-05',
  });
  await createFinancePayment({ entry: r1, account: accountA, columns: { paidOn: '2027-01-05' } });
  const r2 = await createFinanceEntry({
    clientId: x.id,
    amountCents: 200_000,
    dueOn: '2027-01-07',
  });
  await createFinancePayment({ entry: r2, account: accountB, columns: { paidOn: '2027-01-07' } });
  const bill = await createFinanceEntry({
    direction: 'payable',
    amountCents: 100_000,
    dueOn: '2027-01-06',
  });
  await createFinancePayment({ entry: bill, account: accountA, columns: { paidOn: '2027-01-06' } });
  const voided = await createFinanceEntry({
    clientId: y.id,
    amountCents: 900_000,
    dueOn: '2027-06-10',
  });
  await createFinancePayment({
    entry: voided,
    account: accountA,
    settle: false,
    columns: { paidOn: '2027-01-09', voidedAt: NOW, voidReason: 'Lançado em dobro' },
  });

  const o1 = await createFinanceEntry({
    clientId: x.id,
    amountCents: 400_000,
    dueOn: '2027-01-20',
  });
  const o2 = await createFinanceEntry({
    clientId: y.id,
    amountCents: 150_000,
    dueOn: '2027-01-05',
  });
  const op1 = await createFinanceEntry({
    direction: 'payable',
    amountCents: 50_000,
    dueOn: '2027-01-25',
  });
  await createFinanceEntry({
    clientId: z.id,
    amountCents: 700_000,
    dueOn: '2027-01-22',
    accountId: accountB.id,
  });
  await createFinanceEntry({
    clientId: null,
    anonymizedAt: NOW,
    counterpartyName: 'Cliente excluído',
    amountCents: 800_000,
    dueOn: '2027-01-21',
  });

  await createFinanceRecurrence({
    clientId: y.id,
    startsOn: '2027-01-01',
    nextCompetence: '2027-02-01',
    amountCents: 300_000,
  });
  await createFinanceRecurrence({
    clientId: z.id,
    startsOn: '2027-01-01',
    nextCompetence: '2027-02-01',
    status: FinanceRecurrenceStatus.Paused,
  });
  await createFinanceRecurrence({
    clientId: archived.id,
    startsOn: '2027-01-01',
    nextCompetence: '2027-02-01',
  });

  return { x, y, z, accountA, accountB, card, o1, o2, op1 };
}

describe('saldo das contas', () => {
  it('saldo inicial + movimentos depois dele; conta fora da empresa fica fora do "Saldo hoje"', async () => {
    const s = await scenario();
    const { accounts, companyBalanceCents } = await accountBalancesAt(getDb(), '2027-01-12');
    const byName = new Map(accounts.map((account) => [account.name, account.balanceCents]));
    expect(byName.get('Itaú PJ')).toBe(1_200_000);
    expect(byName.get('Conta pessoal')).toBe(700_000);
    expect(byName.get('Cartão Nubank')).toBeNull();
    expect(companyBalanceCents).toBe(1_200_000);

    // Antes da data do saldo inicial: "indisponível".
    expect((await accountBalancesAt(getDb(), '2026-12-31')).companyBalanceCents).toBeNull();
    // A consulta da tela (com o rótulo do tipo) dá o mesmo número.
    const view = await accountBalances(await owner(), NOW);
    expect(view.companyBalanceCents).toBe(1_200_000);
    expect(view.accounts.find((a) => a.ulid === s.card.ulid)?.balanceCents).toBeNull();
  });

  it('uma conta da empresa sem saldo inicial deixa o "Saldo hoje" indisponível (nunca zero)', async () => {
    await scenario();
    await createFinanceAccount({ name: 'Caixa', kind: 'cash' });
    expect((await accountBalancesAt(getDb(), '2027-01-12')).companyBalanceCents).toBeNull();
  });

  it('sem nenhuma conta: indisponível', async () => {
    expect(await accountBalancesAt(getDb(), '2027-01-12')).toEqual({
      accounts: [],
      companyBalanceCents: null,
    });
  });
});

describe('realizado por mês (regime de caixa)', () => {
  it('receitas, despesas e resultado por mês pela data do crédito; estornado fora', async () => {
    await scenario();
    const { months, drawsWarning } = await realizedByMonth(await owner(), { months: 2, now: NOW });
    expect(months.map((m) => [m.month, m.incomeCents, m.expenseCents, m.resultCents])).toEqual([
      ['2026-12-01', 1_000_000, 0, 1_000_000],
      ['2027-01-01', 500_000, 100_000, 400_000],
    ]);
    expect(drawsWarning).toBeNull();
  });

  it('retiradas acima do resultado dos últimos 3 meses geram o aviso', async () => {
    const account = await createFinanceAccount({
      openingBalanceCents: 0,
      openingBalanceOn: '2026-01-01',
    });
    const draw = await createFinanceEntry({
      direction: 'payable',
      categoryId: (await financeCategory('pro_labore')).id,
      amountCents: 500_000,
    });
    await createFinancePayment({ entry: draw, account, columns: { paidOn: '2027-01-05' } });
    const { months, drawsWarning } = await realizedByMonth(await owner(), { now: NOW });
    expect(months).toHaveLength(6);
    expect(months.at(-1)?.drawCents).toBe(500_000);
    expect(drawsWarning).not.toBeNull();
  });
});

describe('projeção', () => {
  it('30 dias por semana: vencidos fora da soma, fee virtual, imposto no dia do DAS do mês seguinte', async () => {
    await scenario();
    await setTax(600);
    const { projection: result, taxConfigured } = await projection(await owner(), { now: NOW });
    expect(taxConfigured).toBe(true);
    expect(result).not.toBeNull();
    if (result === null) return;
    expect(result.start).toBe('2027-01-12');
    expect(result.end).toBe('2027-02-11');
    expect(result.startBalanceCents).toBe(1_200_000);
    expect(result.overdue).toEqual({ receivableCents: 150_000, payableCents: 0, counted: false });
    expect(
      result.weeks.map((w) => [
        w.start,
        w.end,
        w.inCents,
        w.outCents,
        w.taxCents,
        w.endBalanceCents,
      ]),
    ).toEqual([
      ['2027-01-12', '2027-01-17', 0, 0, 0, 1_200_000],
      ['2027-01-18', '2027-01-24', 400_000, 0, 60_000, 1_540_000],
      ['2027-01-25', '2027-01-31', 0, 50_000, 0, 1_490_000],
      ['2027-02-01', '2027-02-07', 0, 0, 0, 1_490_000],
      ['2027-02-08', '2027-02-11', 300_000, 0, 0, 1_790_000],
    ]);
    // Imposto de dezembro (o recebido): 6% de R$ 10.000,00, no DAS de 20/01.
    expect(result.provisions).toEqual([
      { incomeMonth: '2026-12-01', dueOn: '2027-01-20', incomeCents: 1_000_000, taxCents: 60_000 },
    ]);
    expect(result.endBalanceCents).toBe(1_790_000);
  });

  it('60 dias: imposto de janeiro = recebido + previsto do mês, em 20/02; o fee de março entra', async () => {
    await scenario();
    await setTax(600);
    const { projection: result } = await projection(await owner(), { horizon: 60, now: NOW });
    expect(result?.end).toBe('2027-03-13');
    // Janeiro: R$ 3.000 + R$ 2.000 recebidos (a conta B conta na base) + R$ 4.000 em aberto.
    expect(result?.provisions).toEqual([
      { incomeMonth: '2026-12-01', dueOn: '2027-01-20', incomeCents: 1_000_000, taxCents: 60_000 },
      { incomeMonth: '2027-01-01', dueOn: '2027-02-20', incomeCents: 900_000, taxCents: 54_000 },
    ]);
    const march = result?.weeks.find((w) => w.start <= '2027-03-10' && w.end >= '2027-03-10');
    expect(march?.inCents).toBe(300_000);
    expect(result?.endBalanceCents).toBe(
      1_200_000 + 400_000 - 60_000 - 50_000 + 300_000 - 54_000 + 300_000,
    );
  });

  it('"Contar vencidos" põe o vencido na primeira semana', async () => {
    await scenario();
    const { projection: result } = await projection(await owner(), {
      countOverdue: true,
      now: NOW,
    });
    expect(result?.overdue.counted).toBe(true);
    expect(result?.weeks[0]?.inCents).toBe(150_000);
    expect(result?.endBalanceCents).toBe(1_200_000 + 150_000 + 400_000 - 50_000 + 300_000);
  });

  it('título de imposto já lançado para o mês do DAS: a provisão sai e o título entra como saída', async () => {
    await scenario();
    await setTax(600);
    await createFinanceEntry({
      direction: 'payable',
      categoryId: (await financeCategory('impostos_das')).id,
      counterpartyName: 'Receita Federal',
      amountCents: 61_000,
      dueOn: '2027-01-20',
    });
    const { projection: result } = await projection(await owner(), { now: NOW });
    expect(result?.provisions).toEqual([]);
    expect(result?.weeks[1]?.outCents).toBe(61_000);
    expect(result?.weeks[1]?.taxCents).toBe(0);
  });

  it('sem alíquota: provisão "indisponível" (sem linha), nunca imposto zero inventado', async () => {
    await scenario();
    const { projection: result, taxConfigured } = await projection(await owner(), { now: NOW });
    expect(taxConfigured).toBe(false);
    expect(result?.provisions).toEqual([]);
  });

  it('sem o saldo de hoje: projeção indisponível', async () => {
    await createFinanceEntry({ amountCents: 400_000, dueOn: '2027-01-20' });
    const { projection: result } = await projection(await owner(), { now: NOW });
    expect(result).toBeNull();
  });
});

describe('simulação de atraso', () => {
  it('desloca só os títulos e fees do cliente; nada é gravado', async () => {
    const s = await scenario();
    const ctx = await owner();
    const simulated = await simulateDelay(ctx, { clientUlid: s.x.ulid, days: 10, now: NOW });
    expect(simulated?.clientName).toBe('Clínica Sol');
    // O título de 20/01 vai para 30/01 (terceira semana); o fee de Y fica onde estava.
    expect(simulated?.projection?.weeks[1]?.inCents).toBe(0);
    expect(simulated?.projection?.weeks[2]?.inCents).toBe(400_000);
    expect(simulated?.projection?.weeks[4]?.inCents).toBe(300_000);
    const fee = await simulateDelay(ctx, { clientUlid: s.y.ulid, days: 5, now: NOW });
    // O fee de 10/02 vai para 15/02, fora do horizonte de 30 dias.
    expect(fee?.projection?.weeks[4]?.inCents).toBe(0);
    const again = await projection(ctx, { now: NOW });
    expect(again.projection?.weeks[1]?.inCents).toBe(400_000);
  });

  it('cliente desconhecido ou ULID malformado: sem simulação', async () => {
    await scenario();
    const ctx = await owner();
    expect(
      await simulateDelay(ctx, { clientUlid: '01ARZ3NDEKTSV4RRFFQ69G5FAV', days: 5, now: NOW }),
    ).toBeNull();
    expect(await simulateDelay(ctx, { clientUlid: 'nada', days: 5, now: NOW })).toBeNull();
  });
});

describe('a tela do fluxo', () => {
  it('filtros da query string; inválido volta ao padrão; simulação pedida pelo cliente', async () => {
    const s = await scenario();
    const ctx = await owner();
    const view = await getCashflow(
      ctx,
      { horizonte: '60', vencidos: '1', meses: '3', cliente: s.x.ulid, atraso: '10' },
      NOW,
    );
    expect(view.today).toBe('2027-01-12');
    expect(view.horizon).toBe(60);
    expect(view.countOverdue).toBe(true);
    expect(view.realized.map((m) => m.label)).toEqual(['nov/2026', 'dez/2026', 'jan/2027']);
    expect(view.startBalanceCents).toBe(1_200_000);
    expect(view.simulation?.clientName).toBe('Clínica Sol');
    expect(view.simulation?.days).toBe(10);
    // Seletor: clientes com algo a receber em aberto ou fee ativo, por nome.
    expect(view.simulationClients.map((c) => c.name)).toEqual([
      'Clínica Sol',
      'Estúdio Mar',
      'Loja Antiga',
      'Padaria Lua',
    ]);

    const fallback = await getCashflow(
      ctx,
      { horizonte: '45', vencidos: 'talvez', meses: '999', cliente: 'x', atraso: '500' },
      NOW,
    );
    expect(fallback.horizon).toBe(30);
    expect(fallback.countOverdue).toBe(false);
    expect(fallback.realized).toHaveLength(6);
    expect(fallback.simulation).toBeNull();
  });
});

/**
 * Regime e alíquota no fluxo (ESPEC-FASE-5, D-D6 a D-D8): sem alíquota a provisão fica
 * "indisponível" (`taxConfigured` falso, nenhuma provisão, nenhum imposto inventado); o nome do
 * imposto segue o regime ("DAS" no Simples Nacional, "imposto" em outro); o JSON antigo, sem
 * regime, lê Simples e continua provisionando pela alíquota salva.
 */
describe('regime do imposto no fluxo (Fase 5)', () => {
  async function setTaxWithRegime(
    regime: 'simples_nacional' | 'outro',
    effectiveRateBps: number | null,
  ) {
    await getDb()
      .insert(settings)
      .values({
        key: 'finance.tax',
        value: { effectiveRateBps, dasDueDay: 20, regime },
        clientId: null,
      });
  }

  it('nada salvo: Simples Nacional, "DAS", provisão indisponível e nenhum imposto na projeção', async () => {
    await scenario();
    const view = await getCashflow(await owner(), {}, NOW);
    expect(view.taxRegime).toBe('simples_nacional');
    expect(view.taxName).toBe('DAS');
    expect(view.taxConfigured).toBe(false);
    expect(view.projection?.provisions).toEqual([]);
    expect(view.projection?.weeks.every((week) => week.taxCents === 0)).toBe(true);
  });

  it('Simples com a alíquota em branco (salva pela tela): continua indisponível, nunca zero', async () => {
    await scenario();
    await setTaxWithRegime('simples_nacional', null);
    const result = await projection(await owner(), { now: NOW });
    expect(result.taxConfigured).toBe(false);
    expect(result.taxRegime).toBe('simples_nacional');
    expect(result.projection?.provisions).toEqual([]);
  });

  it('Simples com alíquota: a provisão do DAS entra no dia 20 do mês seguinte', async () => {
    await scenario();
    await setTaxWithRegime('simples_nacional', 600);
    const view = await getCashflow(await owner(), {}, NOW);
    expect(view.taxConfigured).toBe(true);
    expect(view.taxName).toBe('DAS');
    expect(view.projection?.provisions).toEqual([
      { incomeMonth: '2026-12-01', dueOn: '2027-01-20', incomeCents: 1_000_000, taxCents: 60_000 },
    ]);
  });

  it('outro regime: o nome vira "imposto"; a conta é a mesma', async () => {
    await scenario();
    await setTaxWithRegime('outro', 600);
    const view = await getCashflow(await owner(), {}, NOW);
    expect(view.taxRegime).toBe('outro');
    expect(view.taxName).toBe('imposto');
    expect(view.projection?.provisions[0]?.taxCents).toBe(60_000);
  });

  it('JSON antigo, sem regime: lê Simples ("DAS") e provisiona pela alíquota salva', async () => {
    await scenario();
    await setTax(600);
    const view = await getCashflow(await owner(), {}, NOW);
    expect(view.taxRegime).toBe('simples_nacional');
    expect(view.taxName).toBe('DAS');
    expect(view.taxConfigured).toBe(true);
    expect(view.projection?.provisions).toHaveLength(1);
  });
});

describe('quem vê', () => {
  it('gestor (mesmo vinculado), criador e usuário do cliente: 403 no saldo, fluxo e simulação', async () => {
    const s = await scenario();
    const people = [
      await createUser({ role: RoleName.Gestor, clients: [s.x, s.y] }),
      await createUser({ role: RoleName.Criador, clients: [s.x] }),
      await createUser({ role: RoleName.ClientAdmin, clients: [s.x] }),
    ];
    for (const person of people) {
      const ctx = await contextFor(person);
      await expectRejects(projection(ctx, { now: NOW }), ForbiddenError);
      await expectRejects(realizedByMonth(ctx, { now: NOW }), ForbiddenError);
      await expectRejects(getCashflow(ctx, {}, NOW), ForbiddenError);
      await expectRejects(
        simulateDelay(ctx, { clientUlid: s.x.ulid, days: 5, now: NOW }),
        ForbiddenError,
      );
      await expectRejects(accountBalances(ctx, NOW), ForbiddenError);
    }
  });

  it('admin vê como o owner', async () => {
    await scenario();
    const admin = await contextFor(await createUser({ role: RoleName.Admin }));
    expect((await projection(admin, { now: NOW })).projection?.startBalanceCents).toBe(1_200_000);
  });
});
