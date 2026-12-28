import { describe, expect, it } from 'vitest';
import { FINANCE_ENTRY_PAID_CANNOT_CANCEL } from '@/shared/enums/finance-entry-status';
import {
  addMonthsToCompetence,
  adjustedAmount,
  amountChangeProblem,
  amountFor,
  boletoHost,
  cardDueDate,
  categoryAllowedFor,
  categoryKindsFor,
  categoryMismatchMessage,
  chargeLinkExpiresAt,
  chargeLinkExpiresOn,
  chargeWhatsAppUrl,
  collectibleBalance,
  competenceFromMonthInput,
  dayInMonthOf,
  daysBetween,
  daysOverdue,
  displayStatus,
  FINANCE_DEFAULT_CATEGORIES,
  FINANCE_DISPLAY_STATUS_LABELS,
  FINANCE_MESSAGES,
  formatCalendarDate,
  installmentDueDates,
  installmentPlan,
  installmentPlanProblem,
  invoiceCoverageWarning,
  isCalendarDate,
  isFirstOfMonth,
  isHttpsUrl,
  isValidBoletoLine,
  lastDayOfMonthOf,
  monthOf,
  nextAdjustmentCompetence,
  normalizeBoletoLine,
  payerSnoozedUntil,
  planCancel,
  planPayment,
  planVoid,
  recurrenceAlertsDue,
  recurrenceCompetencesDue,
  recurrenceDueDate,
  remindersSnoozed,
  resumedNextCompetence,
  statusForPaidAmount,
  weekEndOf,
  weekStartOf,
  whatsAppChargeText,
} from '@/shared/rules/finance';

/**
 * Regras puras do financeiro (ESPEC-FASES-2-4, H.3 a H.5): categorias, competência e
 * vencimentos, situação mostrada, recebimento, estorno, cancelamento, link e textos.
 */

/** O `formatBrl` usa espaço não separável depois de "R$"; os textos da ESPEC, espaço comum. */
const plain = (text: string | null) => (text ?? '').replaceAll('\u00a0', ' ');

describe('datas de calendário e competência', () => {
  it('confere a data no calendário (bissexto incluso) e a faixa de anos', () => {
    expect(isCalendarDate('2028-02-29')).toBe(true);
    expect(isCalendarDate('2027-02-29')).toBe(false);
    expect(isCalendarDate('2027-04-31')).toBe(false);
    expect(isCalendarDate('1999-12-31')).toBe(false);
    expect(isCalendarDate('2027-1-10')).toBe(false);
    expect(isCalendarDate(20270110)).toBe(false);
  });

  it('competência é o dia 1 do mês', () => {
    expect(monthOf('2027-01-10')).toBe('2027-01-01');
    expect(isFirstOfMonth('2027-01-01')).toBe(true);
    expect(isFirstOfMonth('2027-01-02')).toBe(false);
    expect(competenceFromMonthInput('2027-01')).toBe('2027-01-01');
    expect(competenceFromMonthInput(' 2027-12 ')).toBe('2027-12-01');
    expect(competenceFromMonthInput('2027-13')).toBeNull();
    expect(competenceFromMonthInput('2027-1')).toBeNull();
  });

  it('soma meses atravessando o ano, para frente e para trás', () => {
    expect(addMonthsToCompetence('2027-11-01', 3)).toBe('2028-02-01');
    expect(addMonthsToCompetence('2027-01-01', -1)).toBe('2026-12-01');
    expect(addMonthsToCompetence('2027-01-01', -13)).toBe('2025-12-01');
    expect(addMonthsToCompetence('2027-03-20', 0)).toBe('2027-03-01');
  });

  it('último dia do mês e dia preso ao fim do mês', () => {
    expect(lastDayOfMonthOf('2028-02-10')).toBe('2028-02-29');
    expect(lastDayOfMonthOf('2027-02-10')).toBe('2027-02-28');
    expect(dayInMonthOf('2027-04-01', 31)).toBe('2027-04-30');
    expect(() => dayInMonthOf('2027-04-01', 0)).toThrow(RangeError);
    expect(() => dayInMonthOf('2027-04-01', 32)).toThrow(RangeError);
  });

  it('semana de segunda a domingo; dias entre datas', () => {
    // 10/01/2027 é domingo.
    expect(weekStartOf('2027-01-10')).toBe('2027-01-04');
    expect(weekEndOf('2027-01-10')).toBe('2027-01-10');
    expect(weekStartOf('2027-01-11')).toBe('2027-01-11');
    expect(weekEndOf('2027-01-06')).toBe('2027-01-10');
    expect(daysBetween('2027-01-10', '2027-01-15')).toBe(5);
    expect(daysBetween('2027-03-01', '2027-02-27')).toBe(-2);
  });

  it('"10/01/2027" de uma data', () => {
    expect(formatCalendarDate('2027-01-10')).toBe('10/01/2027');
    expect(() => formatCalendarDate('10/01/2027')).toThrow(RangeError);
  });
});

describe('categorias (H.3.2)', () => {
  it('a receber aceita receita e aporte; a pagar aceita despesa, imposto, retirada e devolução', () => {
    expect(categoryKindsFor('receivable')).toEqual(['income', 'owner_contribution']);
    expect(categoryKindsFor('payable')).toEqual(['expense', 'tax', 'owner_draw', 'income_refund']);
    expect(categoryAllowedFor('receivable', 'income')).toBe(true);
    expect(categoryAllowedFor('receivable', 'expense')).toBe(false);
    expect(categoryAllowedFor('payable', 'owner_draw')).toBe(true);
    expect(categoryAllowedFor('payable', 'income')).toBe(false);
  });

  it('modelos de foto, vídeo e social; pró-labore e distribuição de lucros são retirada', () => {
    expect(FINANCE_DEFAULT_CATEGORIES.map((category) => category.systemKey)).toEqual([
      'fee_mensal',
      'producao_foto',
      'producao_video',
      'projeto',
      'outras_receitas',
      'devolucao_cliente',
      'freelancer',
      'locacao_equipamento',
      'deslocamento',
      'musica_banco_imagens',
      'ferramentas',
      'escritorio',
      'contabilidade',
      'tarifas_bancarias',
      'folha',
      'impostos_das',
      'pro_labore',
      'distribuicao_lucros',
      'aporte_socios',
      'fotos_extras',
    ]);
    const kindOf = (key: string) =>
      FINANCE_DEFAULT_CATEGORIES.find((category) => category.systemKey === key)?.kind;
    expect(kindOf('pro_labore')).toBe('owner_draw');
    expect(kindOf('distribuicao_lucros')).toBe('owner_draw');
    expect(kindOf('impostos_das')).toBe('tax');
    expect(kindOf('devolucao_cliente')).toBe('income_refund');
    expect(kindOf('aporte_socios')).toBe('owner_contribution');
    expect(kindOf('fotos_extras')).toBe('income');
    expect(new Set(FINANCE_DEFAULT_CATEGORIES.map((category) => category.name)).size).toBe(20);
  });

  it('a mensagem de categoria trocada diz o que fazer (H.2.2-C)', () => {
    expect(categoryMismatchMessage('Freelancer', 'expense', 'receivable')).toBe(
      'A categoria "Freelancer" é de despesa e não pode ser usada num a receber. Escolha uma categoria de receita.',
    );
    expect(categoryMismatchMessage('Fee mensal', 'income', 'payable')).toContain(
      'Escolha uma categoria de despesa',
    );
  });
});

describe('vencimentos', () => {
  it('fee: dia do mês do serviço ou do seguinte; 29 a 31 viram o último dia (F-D16)', () => {
    expect(recurrenceDueDate('2027-01-01', 10, 0)).toBe('2027-01-10');
    expect(recurrenceDueDate('2027-01-01', 10, 1)).toBe('2027-02-10');
    expect(recurrenceDueDate('2027-12-01', 5, 1)).toBe('2028-01-05');
    expect(recurrenceDueDate('2027-02-01', 31, 0)).toBe('2027-02-28');
    expect(recurrenceDueDate('2027-02-01', 29, 0)).toBe('2027-02-28');
    expect(recurrenceDueDate('2028-02-01', 29, 0)).toBe('2028-02-29');
    expect(recurrenceDueDate('2028-02-01', 30, 0)).toBe('2028-02-29');
    expect(recurrenceDueDate('2028-02-01', 31, 0)).toBe('2028-02-29');
    expect(recurrenceDueDate('2027-04-01', 31, 0)).toBe('2027-04-30');
    expect(recurrenceDueDate('2027-01-01', 31, 1)).toBe('2027-02-28');
    expect(recurrenceDueDate('2027-03-15', 10, 0)).toBe('2027-03-10');
  });

  it('fee: recusa dia e deslocamento fora da faixa', () => {
    expect(() => recurrenceDueDate('2027-01-01', 0, 0)).toThrow(RangeError);
    expect(() => recurrenceDueDate('2027-01-01', 32, 0)).toThrow(RangeError);
    expect(() => recurrenceDueDate('2027-01-01', 10, 2)).toThrow(RangeError);
  });

  it('parcelas: todo mês no dia do 1º (31 nos meses longos), a cada 15 dias, toda semana', () => {
    expect(installmentDueDates('2027-01-31', 4)).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
    ]);
    expect(installmentDueDates('2027-01-31', 4, 'every_15_days')).toEqual([
      '2027-01-31',
      '2027-02-15',
      '2027-03-02',
      '2027-03-17',
    ]);
    expect(installmentDueDates('2027-01-10', 3, 'weekly')).toEqual([
      '2027-01-10',
      '2027-01-17',
      '2027-01-24',
    ]);
    expect(() => installmentDueDates('2027-01-10', 0)).toThrow(RangeError);
  });

  it('cartão: compra até o fechamento entra na fatura do mês; vence no dia da fatura (F-D14)', () => {
    // Fecha dia 3, vence dia 10 (vencimento depois do fechamento: mesmo mês).
    expect(cardDueDate('2027-01-02', 3, 10)).toBe('2027-01-10');
    expect(cardDueDate('2027-01-03', 3, 10)).toBe('2027-01-10');
    expect(cardDueDate('2027-01-04', 3, 10)).toBe('2027-02-10');
    // Fecha dia 25, vence dia 5 (vencimento antes do fechamento: mês seguinte ao fechamento).
    expect(cardDueDate('2027-01-20', 25, 5)).toBe('2027-02-05');
    expect(cardDueDate('2027-01-26', 25, 5)).toBe('2027-03-05');
    // Dias além do fim do mês caem no último dia.
    expect(cardDueDate('2027-02-28', 31, 10)).toBe('2027-03-10');
    expect(cardDueDate('2027-02-10', 20, 31)).toBe('2027-02-28');
    expect(cardDueDate('2027-12-20', 15, 5)).toBe('2028-02-05');
  });
});

describe('fee mensal', () => {
  const amounts = [
    { validFrom: '2027-03-01', amountCents: 313_860 },
    { validFrom: '2027-01-01', amountCents: 300_000 },
  ];

  it('valor vigente: a linha com o maior início ≤ competência', () => {
    expect(amountFor(amounts, '2026-12-01')).toBeNull();
    expect(amountFor(amounts, '2027-01-01')).toBe(300_000);
    expect(amountFor(amounts, '2027-02-01')).toBe(300_000);
    expect(amountFor(amounts, '2027-03-01')).toBe(313_860);
    expect(amountFor(amounts, '2027-12-01')).toBe(313_860);
    expect(amountFor([], '2027-01-01')).toBeNull();
  });

  it('gera do cursor até o mês de hoje + meses à frente, sem passar do último mês', () => {
    const base = {
      status: 'active' as const,
      nextCompetence: '2027-01-01',
      endsOn: null,
      monthsAhead: 2,
      today: '2026-12-20',
    };
    expect(recurrenceCompetencesDue(base)).toEqual(['2027-01-01', '2027-02-01']);
    expect(
      recurrenceCompetencesDue({ ...base, nextCompetence: '2027-03-01', today: '2027-01-05' }),
    ).toEqual(['2027-03-01']);
    expect(recurrenceCompetencesDue({ ...base, endsOn: '2027-01-01' })).toEqual(['2027-01-01']);
    expect(recurrenceCompetencesDue({ ...base, monthsAhead: 0 })).toEqual([]);
    expect(recurrenceCompetencesDue({ ...base, status: 'paused' })).toEqual([]);
    expect(recurrenceCompetencesDue({ ...base, status: 'ended' })).toEqual([]);
  });

  it('retomar não gera retroativo: o cursor pula para o mês atual', () => {
    expect(resumedNextCompetence('2026-10-01', '2026-12-20')).toBe('2026-12-01');
    expect(resumedNextCompetence('2027-02-01', '2026-12-20')).toBe('2027-02-01');
  });

  it('reajuste por percentual, meio para cima: R$ 3.000,00 + 4,62% = R$ 3.138,60', () => {
    expect(adjustedAmount(300_000, 462)).toBe(313_860);
    expect(adjustedAmount(100, 50)).toBe(101);
    expect(adjustedAmount(100, 49)).toBe(100);
    expect(() => adjustedAmount(100, 0)).toThrow(RangeError);
    expect(() => adjustedAmount(100, -10)).toThrow(RangeError);
  });

  it('próximo reajuste: o mês do reajuste depois do início e a partir de hoje', () => {
    expect(
      nextAdjustmentCompetence({ adjustmentMonth: 3, startsOn: '2026-03-01', today: '2026-12-20' }),
    ).toBe('2027-03-01');
    expect(
      nextAdjustmentCompetence({ adjustmentMonth: 3, startsOn: '2026-01-01', today: '2026-02-10' }),
    ).toBe('2026-03-01');
    // Começa em março com reajuste em março: reajusta no março seguinte.
    expect(
      nextAdjustmentCompetence({ adjustmentMonth: 3, startsOn: '2026-03-01', today: '2026-03-10' }),
    ).toBe('2027-03-01');
    expect(() =>
      nextAdjustmentCompetence({
        adjustmentMonth: 13,
        startsOn: '2026-03-01',
        today: '2026-03-10',
      }),
    ).toThrow(RangeError);
  });

  it('avisos de reajuste e de fim: 30 dias antes, uma vez por competência', () => {
    const base = {
      status: 'active' as const,
      startsOn: '2026-03-01',
      endsOn: null,
      adjustmentMonth: 3,
      hasAdjustmentIndex: true,
      adjustmentAlertedFor: null,
      endAlertedFor: null,
      today: '2027-01-29',
    };
    // 01/03/2027 − 30 dias = 30/01/2027.
    expect(recurrenceAlertsDue(base)).toEqual({ adjustment: null, end: null });
    expect(recurrenceAlertsDue({ ...base, today: '2027-01-30' })).toEqual({
      adjustment: '2027-03-01',
      end: null,
    });
    expect(
      recurrenceAlertsDue({ ...base, today: '2027-01-30', adjustmentAlertedFor: '2027-03-01' })
        .adjustment,
    ).toBeNull();
    expect(
      recurrenceAlertsDue({ ...base, today: '2027-01-30', hasAdjustmentIndex: false }),
    ).toEqual({ adjustment: null, end: null });
    // O reajuste depois do último mês não avisa.
    expect(
      recurrenceAlertsDue({ ...base, today: '2027-01-30', endsOn: '2027-02-01' }).adjustment,
    ).toBeNull();

    const ending = { ...base, hasAdjustmentIndex: false, endsOn: '2027-03-01' };
    expect(recurrenceAlertsDue({ ...ending, today: '2027-01-29' }).end).toBeNull();
    expect(recurrenceAlertsDue({ ...ending, today: '2027-01-30' }).end).toBe('2027-03-01');
    expect(recurrenceAlertsDue({ ...ending, today: '2027-03-31' }).end).toBe('2027-03-01');
    expect(recurrenceAlertsDue({ ...ending, today: '2027-04-01' }).end).toBeNull();
    expect(
      recurrenceAlertsDue({ ...ending, today: '2027-02-10', endAlertedFor: '2027-03-01' }).end,
    ).toBeNull();
    expect(recurrenceAlertsDue({ ...ending, today: '2027-02-10', status: 'ended' })).toEqual({
      adjustment: null,
      end: null,
    });
  });
});

describe('situação do título (H.3.1)', () => {
  const today = '2027-01-10';

  it('mostrada: cancelado, pago, vencido (com e sem parcial), pago em parte, em aberto', () => {
    expect(displayStatus({ status: 'canceled', dueOn: '2027-01-01', paidCents: 0 }, today)).toBe(
      'canceled',
    );
    expect(displayStatus({ status: 'paid', dueOn: '2027-01-01', paidCents: 100 }, today)).toBe(
      'paid',
    );
    expect(displayStatus({ status: 'open', dueOn: '2027-01-09', paidCents: 0 }, today)).toBe(
      'overdue',
    );
    expect(displayStatus({ status: 'open', dueOn: '2027-01-09', paidCents: 50 }, today)).toBe(
      'overdue_partial',
    );
    expect(displayStatus({ status: 'open', dueOn: today, paidCents: 50 }, today)).toBe('partial');
    // O dia do vencimento ainda não é atraso.
    expect(displayStatus({ status: 'open', dueOn: today, paidCents: 0 }, today)).toBe('open');
    expect(FINANCE_DISPLAY_STATUS_LABELS.overdue_partial).toBe('Vencido · pago em parte');
  });

  it('dias de atraso e saldo cobrável', () => {
    expect(daysOverdue('2027-01-10', '2027-01-15')).toBe(5);
    expect(daysOverdue('2027-01-10', '2027-01-10')).toBe(0);
    expect(daysOverdue('2027-01-10', '2027-01-01')).toBe(0);
    expect(collectibleBalance({ status: 'open', amountCents: 150_000, paidCents: 50_000 })).toBe(
      100_000,
    );
    expect(collectibleBalance({ status: 'paid', amountCents: 150_000, paidCents: 150_000 })).toBe(
      null,
    );
    expect(
      collectibleBalance({ status: 'canceled', amountCents: 150_000, paidCents: 0 }),
    ).toBeNull();
    expect(statusForPaidAmount(150_000, 150_000)).toBe('paid');
    expect(statusForPaidAmount(150_000, 149_999)).toBe('open');
  });
});

describe('parcelamento (H.2.2-C)', () => {
  it('confere quantidade, sinal de 100% e parcela zerada', () => {
    expect(installmentPlanProblem(150_000, 3, 0)).toBeNull();
    expect(installmentPlanProblem(150_000, 1, 10_000)).toBeNull();
    expect(installmentPlanProblem(150_000, 36, 1000)).toBeNull();
    expect(installmentPlanProblem(150_000, 0, 0)).toBe(FINANCE_MESSAGES.installmentsRange);
    expect(installmentPlanProblem(150_000, 37, 0)).toBe(FINANCE_MESSAGES.installmentsRange);
    expect(installmentPlanProblem(150_000, 3, 10_000)).toBe(FINANCE_MESSAGES.downPaymentFull);
    expect(installmentPlanProblem(2, 3, 0)).toBe(FINANCE_MESSAGES.installmentsTooSmall(3));
    expect(installmentPlanProblem(10, 2, 100)).toBe(FINANCE_MESSAGES.installmentsTooSmall(2));
  });

  it('a prévia do plano é a mesma conta do caso de uso', () => {
    expect(
      installmentPlan({
        totalCents: 150_000,
        count: 3,
        downPaymentBps: 5000,
        firstDueOn: '2027-01-10',
        interval: 'monthly',
      }),
    ).toEqual([
      { number: 1, count: 3, amountCents: 75_000, dueOn: '2027-01-10', isDownPayment: true },
      { number: 2, count: 3, amountCents: 37_500, dueOn: '2027-02-10', isDownPayment: false },
      { number: 3, count: 3, amountCents: 37_500, dueOn: '2027-03-10', isDownPayment: false },
    ]);
  });
});

describe('recebimento, estorno, cancelamento e edição (H.5)', () => {
  const entry = {
    status: 'open' as const,
    amountCents: 150_000,
    paidCents: 0,
    chargesCents: 0,
    discountCents: 0,
    paidOn: '2027-01-10',
    today: '2027-01-10',
  };

  it('total paga o título; parcial deixa o saldo', () => {
    expect(planPayment({ ...entry, cashCents: 150_000 })).toEqual({
      ok: true,
      principalCents: 150_000,
      newPaidCents: 150_000,
      newStatus: 'paid',
      remainingCents: 0,
    });
    expect(planPayment({ ...entry, cashCents: 50_000 })).toMatchObject({
      ok: true,
      newPaidCents: 50_000,
      newStatus: 'open',
      remainingCents: 100_000,
    });
    expect(planPayment({ ...entry, paidCents: 50_000, cashCents: 100_000 })).toMatchObject({
      ok: true,
      newStatus: 'paid',
    });
  });

  it('juros entram no caixa sem abater; desconto abate sem entrar', () => {
    expect(planPayment({ ...entry, cashCents: 160_000, chargesCents: 10_000 })).toMatchObject({
      ok: true,
      principalCents: 150_000,
      newStatus: 'paid',
    });
    expect(planPayment({ ...entry, cashCents: 140_000, discountCents: 10_000 })).toMatchObject({
      ok: true,
      principalCents: 150_000,
      newStatus: 'paid',
    });
  });

  it('acima do saldo, data futura, cancelado, já pago e nada abatido são recusados', () => {
    const above = planPayment({ ...entry, cashCents: 160_000 });
    expect(above.ok).toBe(false);
    expect(plain(above.ok ? null : above.message)).toBe(
      'O valor abatido (R$ 1.600,00) passa do saldo em aberto (R$ 1.500,00). Confira o valor ou lance a diferença em "Juros e multa".',
    );
    expect(planPayment({ ...entry, cashCents: 100, paidOn: '2027-01-11' })).toMatchObject({
      ok: false,
      problem: 'future_date',
      message:
        'A data do crédito não pode ser depois de hoje. Registre no dia em que o dinheiro entrou.',
    });
    expect(planPayment({ ...entry, status: 'canceled', cashCents: 100 })).toMatchObject({
      ok: false,
      problem: 'canceled',
    });
    expect(
      planPayment({ ...entry, status: 'paid', paidCents: 150_000, cashCents: 100 }),
    ).toMatchObject({ ok: false, problem: 'already_paid' });
    expect(planPayment({ ...entry, cashCents: 1000, chargesCents: 1000 })).toMatchObject({
      ok: false,
      problem: 'nothing_abated',
    });
    expect(planPayment({ ...entry, cashCents: 0 })).toMatchObject({
      ok: false,
      problem: 'cash_not_positive',
    });
    expect(FINANCE_MESSAGES.canceledEntry('05/01', 'Ana')).toBe(
      'Este título foi cancelado em 05/01 por Ana. Reabra o título antes de registrar.',
    );
  });

  it('estorno devolve o principal; pago volta a "Em aberto"; estornado não estorna de novo', () => {
    expect(
      planVoid({
        status: 'paid',
        amountCents: 150_000,
        paidCents: 150_000,
        principalCents: 150_000,
        alreadyVoided: false,
      }),
    ).toEqual({ ok: true, newPaidCents: 0, newStatus: 'open' });
    expect(
      planVoid({
        status: 'canceled',
        amountCents: 150_000,
        paidCents: 50_000,
        principalCents: 50_000,
        alreadyVoided: false,
      }),
    ).toEqual({ ok: true, newPaidCents: 0, newStatus: 'canceled' });
    expect(
      planVoid({
        status: 'open',
        amountCents: 150_000,
        paidCents: 50_000,
        principalCents: 50_000,
        alreadyVoided: true,
      }),
    ).toEqual({ ok: false, message: FINANCE_MESSAGES.alreadyVoided });
    expect(() =>
      planVoid({
        status: 'open',
        amountCents: 150_000,
        paidCents: 10,
        principalCents: 50_000,
        alreadyVoided: false,
      }),
    ).toThrow(RangeError);
  });

  it('cancelar: pago recusa (estorne antes); parcial cancela o saldo', () => {
    expect(planCancel({ status: 'paid', amountCents: 150_000, paidCents: 150_000 })).toEqual({
      ok: false,
      message: FINANCE_ENTRY_PAID_CANNOT_CANCEL,
    });
    expect(FINANCE_MESSAGES.paidCannotCancel).toBe(FINANCE_ENTRY_PAID_CANNOT_CANCEL);
    expect(planCancel({ status: 'canceled', amountCents: 150_000, paidCents: 0 })).toEqual({
      ok: false,
      message: FINANCE_MESSAGES.alreadyCanceled,
    });
    expect(planCancel({ status: 'open', amountCents: 150_000, paidCents: 50_000 })).toEqual({
      ok: true,
      canceledBalanceCents: 100_000,
      partial: true,
    });
    expect(plain(FINANCE_MESSAGES.cancelPartial(50_000, 100_000))).toBe(
      'Já entraram R$ 500,00. O saldo de R$ 1.000,00 será cancelado.',
    );
  });

  it('valor novo: só em aberto e acima do que já entrou', () => {
    expect(amountChangeProblem({ status: 'open', paidCents: 0, newAmountCents: 1 })).toBeNull();
    expect(amountChangeProblem({ status: 'open', paidCents: 50_000, newAmountCents: 50_000 })).toBe(
      FINANCE_MESSAGES.amountBelowPaid(50_000),
    );
    expect(amountChangeProblem({ status: 'paid', paidCents: 1, newAmountCents: 10 })).toBe(
      FINANCE_MESSAGES.amountOnlyWhenOpen,
    );
  });

  it('nota com soma diferente só avisa', () => {
    expect(invoiceCoverageWarning(150_000, 150_000)).toBeNull();
    expect(plain(invoiceCoverageWarning(150_000, 140_000))).toContain('R$ 1.400,00');
  });
});

describe('link de cobrança e pausa', () => {
  it('vale até max(vencimento, hoje) + 60 dias, até o fim do dia em Recife', () => {
    expect(chargeLinkExpiresOn('2027-01-10', '2027-01-05')).toBe('2027-03-11');
    expect(chargeLinkExpiresOn('2027-01-10', '2027-02-01')).toBe('2027-04-02');
    expect(chargeLinkExpiresAt('2027-01-10', new Date('2027-01-05T15:00:00Z')).toISOString()).toBe(
      '2027-03-12T02:59:59.999Z',
    );
    // 23:30 de 10/01 em Recife ainda é dia 10 (02:30 do dia 11 em UTC).
    expect(chargeLinkExpiresAt('2027-01-01', new Date('2027-01-11T02:30:00Z')).toISOString()).toBe(
      '2027-03-12T02:59:59.999Z',
    );
  });

  it('"Já paguei" pausa até hoje + 3 dias (inclusive)', () => {
    expect(payerSnoozedUntil('2027-01-10')).toBe('2027-01-13');
    expect(remindersSnoozed('2027-01-13', '2027-01-13')).toBe(true);
    expect(remindersSnoozed('2027-01-13', '2027-01-14')).toBe(false);
    expect(remindersSnoozed(null, '2027-01-14')).toBe(false);
  });
});

describe('boleto (H.9)', () => {
  it('linha digitável com 47 ou 48 números', () => {
    const line = '23793.38128 60000.000003 00000.000400 1 84340000012345';
    expect(normalizeBoletoLine(line)).toHaveLength(47);
    expect(isValidBoletoLine(normalizeBoletoLine(line))).toBe(true);
    expect(isValidBoletoLine('8'.repeat(48))).toBe(true);
    expect(isValidBoletoLine('8'.repeat(46))).toBe(false);
  });

  it('só https, sem usuário na URL; o botão mostra o host', () => {
    expect(isHttpsUrl('https://www.bb.com.br/boleto/123')).toBe(true);
    expect(isHttpsUrl('http://www.bb.com.br/boleto/123')).toBe(false);
    expect(isHttpsUrl('javascript:alert(1)')).toBe(false);
    expect(isHttpsUrl('https://user@bb.com.br/')).toBe(false);
    expect(isHttpsUrl('')).toBe(false);
    expect(boletoHost('https://www.bb.com.br/boleto/123')).toBe('bb.com.br');
  });
});

describe('WhatsApp da cobrança (A.10 e H.7)', () => {
  const input = {
    name: 'Maria Clara Souza',
    description: 'Gestão de redes — jan/2027',
    amountCents: 150_000,
    dueOn: '2027-01-10',
    url: 'https://app.recjota.com.br/pagar/abc',
    agencyName: 'RecJota',
  };

  it('o texto leva o link e nunca o código Pix', () => {
    const text = whatsAppChargeText(input);
    expect(plain(text)).toBe(
      'Olá, Maria! Segue a cobrança Gestão de redes — jan/2027 de R$ 1.500,00, com vencimento em 10/01/2027. Pague pelo Pix ou pelo boleto neste link: https://app.recjota.com.br/pagar/abc. Qualquer dúvida, é só responder. — RecJota',
    );
    expect(text).not.toContain('000201');
    expect(whatsAppChargeText({ ...input, name: null })).toMatch(/^Olá! Segue a cobrança/);
  });

  it('abre o wa.me com o telefone do contato de cobrança', () => {
    expect(chargeWhatsAppUrl('(81) 99412-3340', input)).toMatch(
      /^https:\/\/wa\.me\/5581994123340\?text=Ol%C3%A1%2C%20Maria%21/,
    );
  });
});

describe('conferência do recebedor na página de cobrança (H.2.5; decisão de 2026-12-23)', () => {
  it('mostra o CNPJ das Configurações → Comercial só quando cadastrado; sem ele, só o nome', () => {
    expect(FINANCE_MESSAGES.receiverCheck('RECJOTA COMUNICACAO LTDA', '12.345.678/0001-95')).toBe(
      'Recebedor: RECJOTA COMUNICACAO LTDA · CNPJ 12.345.678/0001-95. Confira o nome no app do banco antes de confirmar.',
    );
    for (const missing of [null, '', '  ']) {
      const text = FINANCE_MESSAGES.receiverCheck('RECJOTA COMUNICACAO LTDA', missing);
      expect(text).toBe(
        'Recebedor: RECJOTA COMUNICACAO LTDA. Confira o nome no app do banco antes de confirmar.',
      );
      expect(text).not.toContain('CNPJ');
    }
  });
});
