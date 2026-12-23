import { describe, expect, it } from 'vitest';
import { FINANCE_MESSAGES } from '@/shared/rules/finance';
import {
  type AccountBalanceInput,
  accountBalanceAt,
  type CashMovement,
  clientMargin,
  companyBalanceAt,
  dasDueDateFor,
  drawsAboveResultWarning,
  marginByClient,
  marginPeriodRange,
  monthsBetween,
  type ProjectionInput,
  projection,
  realizedByMonth,
  simulateDelay,
  taxFor,
  taxProvisions,
} from '@/shared/rules/finance-cashflow';

/**
 * Regras do caixa (ESPEC-FASES-2-4, H.5): saldo, realizado, projeção semanal com imposto no dia
 * do DAS, vencidos fora da soma, simulação de atraso e margem "indisponível" (nunca 100%).
 */

const plain = (text: string | null) => (text ?? '').replaceAll('\u00a0', ' ');

function movement(overrides: Partial<CashMovement>): CashMovement {
  return {
    direction: 'receivable',
    categoryKind: 'income',
    paidOn: '2027-01-05',
    cashCents: 10_000,
    accountUlid: 'A',
    clientUlid: null,
    ...overrides,
  };
}

const bank: AccountBalanceInput = {
  ulid: 'A',
  kind: 'bank',
  isBusiness: true,
  archived: false,
  openingBalanceCents: 100_000,
  openingBalanceOn: '2027-01-01',
};

describe('saldo das contas', () => {
  const movements = [
    // No dia do saldo inicial: já está nele.
    movement({ paidOn: '2027-01-01', cashCents: 999 }),
    movement({ paidOn: '2027-01-05', cashCents: 50_000 }),
    movement({
      direction: 'payable',
      categoryKind: 'expense',
      paidOn: '2027-01-06',
      cashCents: 20_000,
    }),
    movement({ accountUlid: 'B', paidOn: '2027-01-05', cashCents: 7_000 }),
  ];

  it('saldo inicial + entradas − saídas depois da data do saldo e até o dia', () => {
    expect(accountBalanceAt(bank, movements, '2027-01-04')).toBe(100_000);
    expect(accountBalanceAt(bank, movements, '2027-01-05')).toBe(150_000);
    expect(accountBalanceAt(bank, movements, '2027-01-06')).toBe(130_000);
  });

  it('sem saldo inicial, antes da data dele ou no cartão: indisponível (null)', () => {
    expect(accountBalanceAt(bank, movements, '2026-12-31')).toBeNull();
    expect(
      accountBalanceAt(
        { ...bank, openingBalanceCents: null, openingBalanceOn: null },
        movements,
        '2027-01-06',
      ),
    ).toBeNull();
    expect(accountBalanceAt({ ...bank, kind: 'card' }, movements, '2027-01-06')).toBeNull();
  });

  it('saldo inicial negativo vale (conta no vermelho)', () => {
    expect(
      accountBalanceAt({ ...bank, openingBalanceCents: -35_000 }, movements, '2027-01-06'),
    ).toBe(-5_000);
  });

  it('"Saldo hoje (empresa)": soma conta e caixa da empresa; sem saldo em uma delas, indisponível', () => {
    const cash: AccountBalanceInput = {
      ...bank,
      ulid: 'B',
      kind: 'cash',
      openingBalanceCents: 3_000,
    };
    const card: AccountBalanceInput = { ...bank, ulid: 'C', kind: 'card' };
    const personal: AccountBalanceInput = { ...bank, ulid: 'D', isBusiness: false };
    const archived: AccountBalanceInput = { ...bank, ulid: 'E', archived: true };
    expect(companyBalanceAt([bank, cash, card, personal, archived], movements, '2027-01-06')).toBe(
      130_000 + 10_000,
    );
    expect(
      companyBalanceAt(
        [bank, { ...cash, openingBalanceCents: null, openingBalanceOn: null }],
        movements,
        '2027-01-06',
      ),
    ).toBeNull();
    expect(companyBalanceAt([card, personal], movements, '2027-01-06')).toBeNull();
    expect(companyBalanceAt([], movements, '2027-01-06')).toBeNull();
  });
});

describe('realizado por mês (regime de caixa)', () => {
  const movements: CashMovement[] = [
    movement({ paidOn: '2027-01-05', cashCents: 500_000 }),
    movement({ direction: 'payable', categoryKind: 'income_refund', cashCents: 20_000 }),
    movement({ direction: 'payable', categoryKind: 'expense', cashCents: 100_000 }),
    movement({ direction: 'payable', categoryKind: 'tax', cashCents: 30_000 }),
    movement({ direction: 'payable', categoryKind: 'owner_draw', cashCents: 200_000 }),
    movement({ categoryKind: 'owner_contribution', cashCents: 50_000 }),
    movement({ paidOn: '2027-03-02', cashCents: 70_000 }),
    movement({ paidOn: '2026-12-31', cashCents: 1 }),
  ];

  it('classifica pelo tipo da categoria; retirada e aporte ficam fora do resultado', () => {
    const months = realizedByMonth(movements, '2027-01-01', '2027-03-01');
    expect(months.map((row) => row.month)).toEqual(['2027-01-01', '2027-02-01', '2027-03-01']);
    expect(months[0]).toEqual({
      month: '2027-01-01',
      incomeCents: 500_000,
      refundCents: 20_000,
      expenseCents: 100_000,
      taxCents: 30_000,
      drawCents: 200_000,
      contributionCents: 50_000,
      resultCents: 350_000,
    });
    expect(months[1]?.resultCents).toBe(0);
    expect(months[2]?.incomeCents).toBe(70_000);
  });

  it('avisa quando as retiradas dos últimos 3 meses passam do resultado', () => {
    const months = realizedByMonth(
      [
        movement({ paidOn: '2027-01-05', cashCents: 300_000 }),
        movement({ paidOn: '2027-02-05', cashCents: 300_000 }),
        movement({
          direction: 'payable',
          categoryKind: 'owner_draw',
          paidOn: '2027-03-05',
          cashCents: 900_000,
        }),
      ],
      '2027-01-01',
      '2027-03-01',
    );
    expect(plain(drawsAboveResultWarning(months))).toBe(
      'As retiradas dos últimos 3 meses (R$ 9.000,00) passaram do resultado (R$ 6.000,00). Confira com seu contador.',
    );
    expect(drawsAboveResultWarning(realizedByMonth([], '2027-01-01', '2027-03-01'))).toBeNull();
    expect(drawsAboveResultWarning(realizedByMonth(movements, '2027-01-01', '2027-03-01'))).toBe(
      null,
    );
  });

  it('meses de um intervalo', () => {
    expect(monthsBetween('2026-11-15', '2027-02-01')).toEqual([
      '2026-11-01',
      '2026-12-01',
      '2027-01-01',
      '2027-02-01',
    ]);
  });
});

describe('projeção 30/60/90 por semana', () => {
  // 06/01/2027 é quarta-feira; semanas de segunda a domingo.
  const base: ProjectionInput = {
    today: '2027-01-06',
    horizonDays: 30,
    startBalanceCents: 100_000,
    entries: [
      {
        direction: 'receivable',
        categoryKind: 'income',
        dueOn: '2027-01-10',
        balanceCents: 150_000,
        clientUlid: 'CLI-A',
      },
      {
        direction: 'payable',
        categoryKind: 'expense',
        dueOn: '2027-01-12',
        balanceCents: 50_000,
        clientUlid: null,
      },
      {
        direction: 'receivable',
        categoryKind: 'income',
        dueOn: '2027-01-02',
        balanceCents: 30_000,
        clientUlid: 'CLI-B',
      },
      {
        direction: 'payable',
        categoryKind: 'expense',
        dueOn: '2027-01-03',
        balanceCents: 10_000,
        clientUlid: null,
      },
      {
        direction: 'receivable',
        categoryKind: 'income',
        dueOn: '2027-03-01',
        balanceCents: 999_000,
        clientUlid: 'CLI-A',
      },
    ],
    virtualFees: [{ dueOn: '2027-02-01', amountCents: 300_000, clientUlid: 'CLI-A' }],
    tax: { effectiveRateBps: 600, dasDueDay: 20 },
    receivedIncomeByMonth: { '2026-12-01': 500_000, '2027-01-01': 100_000 },
    taxRecordedDueMonths: [],
    countOverdue: false,
  };

  it('semanas de segunda a domingo, a primeira começando hoje', () => {
    const result = projection(base);
    expect(result?.end).toBe('2027-02-05');
    expect(result?.weeks.map((week) => [week.start, week.end])).toEqual([
      ['2027-01-06', '2027-01-10'],
      ['2027-01-11', '2027-01-17'],
      ['2027-01-18', '2027-01-24'],
      ['2027-01-25', '2027-01-31'],
      ['2027-02-01', '2027-02-05'],
    ]);
  });

  it('entra o a receber, sai o a pagar, fee virtual entra e o imposto sai no dia do DAS', () => {
    const result = projection(base);
    expect(result?.weeks.map((week) => week.endBalanceCents)).toEqual([
      250_000, 200_000, 170_000, 170_000, 470_000,
    ]);
    // DAS de dezembro (20/01): 6% de R$ 5.000,00 recebidos.
    expect(result?.provisions).toEqual([
      { incomeMonth: '2026-12-01', dueOn: '2027-01-20', incomeCents: 500_000, taxCents: 30_000 },
    ]);
    expect(result?.weeks[2]?.taxCents).toBe(30_000);
    expect(result?.lowestBalanceCents).toBe(100_000);
  });

  it('vencidos ficam numa linha própria, fora da soma, a menos de "Contar vencidos"', () => {
    const off = projection(base);
    expect(off?.overdue).toEqual({ receivableCents: 30_000, payableCents: 10_000, counted: false });
    const on = projection({ ...base, countOverdue: true });
    expect(on?.overdue.counted).toBe(true);
    expect(on?.weeks[0]?.endBalanceCents).toBe(250_000 + 30_000 - 10_000);
  });

  it('semana com saldo negativo fica marcada', () => {
    const result = projection({ ...base, startBalanceCents: -200_000 });
    expect(result?.weeks.map((week) => week.negative)).toEqual([true, true, true, true, false]);
  });

  it('em 60 dias entra o DAS de janeiro: recebido + previsto do mês atual', () => {
    const result = projection({ ...base, horizonDays: 60 });
    expect(result?.provisions.map((p) => [p.incomeMonth, p.dueOn, p.incomeCents])).toEqual([
      ['2026-12-01', '2027-01-20', 500_000],
      ['2027-01-01', '2027-02-20', 100_000 + 150_000],
    ]);
  });

  it('o mês futuro usa o previsto (títulos e fees virtuais)', () => {
    const provisions = taxProvisions({ ...base, horizonDays: 90 }, '2027-04-06');
    expect(provisions.find((p) => p.incomeMonth === '2027-02-01')).toEqual({
      incomeMonth: '2027-02-01',
      dueOn: '2027-03-20',
      incomeCents: 300_000,
      taxCents: 18_000,
    });
  });

  it('imposto já lançado como título no mês do DAS não é provisionado de novo', () => {
    const result = projection({ ...base, taxRecordedDueMonths: ['2027-01-01'] });
    expect(result?.provisions).toEqual([]);
  });

  it('sem alíquota não há provisão; sem o saldo de hoje não há projeção', () => {
    expect(projection({ ...base, tax: null })?.provisions).toEqual([]);
    expect(projection({ ...base, startBalanceCents: null })).toBeNull();
    expect(() => projection({ ...base, horizonDays: 45 as 30 })).toThrow(RangeError);
  });

  it('"e se o cliente atrasar N dias" desloca só os títulos e fees dele', () => {
    const delayed = simulateDelay(base, 'CLI-A', 7);
    // Os R$ 1.500,00 de 10/01 passam para 17/01 (segunda semana).
    expect(delayed?.weeks[0]?.endBalanceCents).toBe(100_000);
    expect(delayed?.weeks[1]?.endBalanceCents).toBe(200_000);
    // O fee virtual de 01/02 passa para 08/02, fora dos 30 dias.
    expect(delayed?.endBalanceCents).toBe(170_000);
    expect(simulateDelay(base, 'CLI-A', 0)).toEqual(projection(base));
    expect(() => simulateDelay(base, 'CLI-A', 91)).toThrow(RangeError);
  });

  it('imposto e dia do DAS', () => {
    expect(taxFor(1_000_000, 600)).toBe(60_000);
    expect(taxFor(1, 5000)).toBe(1);
    expect(dasDueDateFor('2027-01-01', 20)).toBe('2027-02-20');
    expect(dasDueDateFor('2027-01-01', 31)).toBe('2027-02-28');
  });
});

describe('margem por cliente', () => {
  it('sem receita ou sem despesa ligada: indisponível, nunca 100%', () => {
    expect(
      clientMargin({ clientUlid: 'A', receivedCents: 0, refundCents: 0, expenseCents: 0 }),
    ).toMatchObject({ marginCents: null, marginBps: null, hint: null });
    expect(
      clientMargin({ clientUlid: 'A', receivedCents: 100_000, refundCents: 0, expenseCents: 0 }),
    ).toMatchObject({
      marginCents: null,
      marginBps: null,
      hint: FINANCE_MESSAGES.marginNeedsExpenses,
    });
  });

  it('recebido − devoluções − despesas ligadas, em pontos-base sobre a receita líquida', () => {
    expect(
      clientMargin({
        clientUlid: 'A',
        receivedCents: 100_000,
        refundCents: 0,
        expenseCents: 40_000,
      }),
    ).toMatchObject({ marginCents: 60_000, marginBps: 6000 });
    expect(
      clientMargin({
        clientUlid: 'A',
        receivedCents: 100_000,
        refundCents: 10_000,
        expenseCents: 40_000,
      }),
    ).toMatchObject({ marginCents: 50_000, marginBps: 5556 });
    expect(
      clientMargin({
        clientUlid: 'A',
        receivedCents: 100_000,
        refundCents: 0,
        expenseCents: 150_000,
      }),
    ).toMatchObject({ marginCents: -50_000, marginBps: -5000 });
  });

  it('agrupa os movimentos por cliente, em ordem de recebido', () => {
    const rows = marginByClient([
      movement({ clientUlid: 'B', cashCents: 50_000 }),
      movement({ clientUlid: 'A', cashCents: 100_000 }),
      movement({
        clientUlid: 'A',
        direction: 'payable',
        categoryKind: 'expense',
        cashCents: 40_000,
      }),
      movement({ clientUlid: null, direction: 'payable', categoryKind: 'expense' }),
      movement({ clientUlid: 'A', direction: 'payable', categoryKind: 'owner_draw' }),
    ]);
    expect(rows.map((row) => [row.clientUlid, row.receivedCents, row.marginCents])).toEqual([
      ['A', 100_000, 60_000],
      ['B', 50_000, null],
    ]);
  });

  it('períodos: este mês, últimos 3 e últimos 12 meses até hoje', () => {
    expect(marginPeriodRange('mes', '2027-03-15')).toEqual({
      from: '2027-03-01',
      to: '2027-03-15',
    });
    expect(marginPeriodRange('trimestre', '2027-03-15').from).toBe('2027-01-01');
    expect(marginPeriodRange('12meses', '2027-03-15').from).toBe('2026-04-01');
  });
});
