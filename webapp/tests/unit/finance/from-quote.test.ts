import { describe, expect, it } from 'vitest';
import { PaymentMethodHint } from '@/shared/enums/payment-method-hint';
import { FINANCE_LIMITS } from '@/shared/rules/finance';
import {
  financeMethodFromHint,
  QUOTE_FEE_DEFAULT_DUE_DAY,
  type QuoteInstallmentInput,
  quoteEntryItem,
  quoteEntryPlan,
  quoteFeeDescription,
  quoteFeePlan,
  quoteInstallmentDescription,
  quoteJobLabel,
} from '@/shared/rules/finance-from-quote';

/**
 * Do orçamento liberado ao financeiro (ESPEC-FASES-2-4, H.5 e G.5.6; passo F4-8): as regras puras de
 * `materializeReleasedQuote` — um título por parcela com vencimento, "na entrega" fica de fora, a
 * soma das parcelas é o total, e o fee sai da soma dos itens mensais a partir do início do contrato.
 */

const installment = (
  over: Partial<QuoteInstallmentInput> & Pick<QuoteInstallmentInput, 'installmentId' | 'seq'>,
): QuoteInstallmentInput => ({
  label: `Parcela ${over.seq}`,
  amountCents: 100_000,
  dueDate: '2027-02-10',
  methodHint: 'pix',
  ...over,
});

describe('quoteEntryPlan', () => {
  it('um título por parcela com vencimento, na ordem do plano, e "na entrega" fica pendente', () => {
    const plan = quoteEntryPlan(
      [
        installment({ installmentId: 30, seq: 3, amountCents: 150_000, dueDate: null }),
        installment({
          installmentId: 10,
          seq: 1,
          label: 'Sinal',
          amountCents: 50_000,
          dueDate: '2027-01-05',
          methodHint: 'transferencia',
        }),
        installment({ installmentId: 20, seq: 2, amountCents: 50_000, dueDate: '2027-02-28' }),
      ],
      '2027/012',
    );
    expect(plan.entries.map((entry) => entry.installmentId)).toEqual([10, 20]);
    expect(plan.entries[0]).toEqual({
      installmentId: 10,
      amountCents: 50_000,
      dueOn: '2027-01-05',
      competence: '2027-01-01',
      description: 'Sinal · Orçamento 2027/012',
      installmentNumber: 1,
      installmentCount: 3,
      paymentMethod: 'transfer',
    });
    expect(plan.entries[1]).toMatchObject({
      dueOn: '2027-02-28',
      competence: '2027-02-01',
      installmentNumber: 2,
      installmentCount: 3,
    });
    expect(plan.pending).toEqual([30]);
    // A soma inclui a "na entrega": é o total único da versão aceita.
    expect(plan.totalCents).toBe(250_000);
  });

  it('a soma dos títulos com a pendente é o total, em qualquer divisão', () => {
    const amounts = [33_334, 33_333, 33_333];
    const plan = quoteEntryPlan(
      amounts.map((amountCents, index) =>
        installment({ installmentId: index + 1, seq: index + 1, amountCents }),
      ),
      null,
    );
    expect(plan.entries.reduce((sum, entry) => sum + entry.amountCents, 0)).toBe(100_000);
    expect(plan.totalCents).toBe(100_000);
    expect(plan.entries[0]?.description).toBe('Parcela 1');
  });

  it('recusa valor não positivo e data que não existe', () => {
    expect(() =>
      quoteEntryPlan([installment({ installmentId: 1, seq: 1, amountCents: 0 })], null),
    ).toThrow(RangeError);
    expect(() =>
      quoteEntryPlan([installment({ installmentId: 1, seq: 1, dueDate: '2027-02-30' })], null),
    ).toThrow(RangeError);
  });

  it('quoteEntryItem: a parcela "na entrega" com a data definida pela agência', () => {
    const item = quoteEntryItem(
      { installmentId: 7, seq: 2, label: 'Na entrega', amountCents: 80_000, methodHint: 'boleto' },
      '2027-05-15',
      '2027/001',
      { number: 2, count: 2 },
    );
    expect(item).toMatchObject({
      dueOn: '2027-05-15',
      competence: '2027-05-01',
      description: 'Na entrega · Orçamento 2027/001',
      paymentMethod: 'boleto',
      installmentNumber: 2,
      installmentCount: 2,
    });
  });
});

describe('textos e forma de pagamento', () => {
  it('a forma sugerida vira a forma do título (todas mapeadas)', () => {
    const map = Object.fromEntries(
      PaymentMethodHint.values.map((hint) => [hint, financeMethodFromHint(hint)]),
    );
    expect(map).toEqual({
      pix: 'pix',
      transferencia: 'transfer',
      boleto: 'boleto',
      cartao: 'card',
      pix_automatico: 'pix_automatico',
      outro: 'other',
    });
  });

  it('descrição da parcela nunca corta o número do orçamento e cabe em 140', () => {
    const long = 'Cobertura completa do evento '.repeat(10);
    const text = quoteInstallmentDescription(long, '2027/112');
    expect(text.length).toBeLessThanOrEqual(FINANCE_LIMITS.descriptionMax);
    expect(text.endsWith(' · Orçamento 2027/112')).toBe(true);
    expect(quoteInstallmentDescription('  Sinal \n de 30%  ', null)).toBe('Sinal de 30%');
  });

  it('descrição do fee e rótulo do job cabem nos limites', () => {
    expect(quoteFeeDescription('Gestão de redes')).toBe('Fee mensal · Gestão de redes');
    expect(quoteFeeDescription('x'.repeat(300)).length).toBe(FINANCE_LIMITS.descriptionMax);
    expect(quoteJobLabel('y'.repeat(200))?.length).toBe(FINANCE_LIMITS.jobLabelMax);
    expect(quoteJobLabel('   ')).toBeNull();
  });
});

describe('quoteFeePlan', () => {
  it('fee sem prazo a partir do início do contrato, com o dia de vencimento da versão', () => {
    expect(
      quoteFeePlan({
        startMonth: '2027-03',
        items: [{ lineTotalCents: 300_000, months: null }],
        monthlyDueDay: 5,
        releasedOn: '2027-01-20',
      }),
    ).toEqual({
      startsOn: '2027-03-01',
      endsOn: null,
      amounts: [{ validFrom: '2027-03-01', amountCents: 300_000 }],
      dueDay: 5,
    });
  });

  it('item com prazo sai do valor depois do último mês dele (degrau)', () => {
    const plan = quoteFeePlan({
      startMonth: '2027-03',
      items: [
        { lineTotalCents: 300_000, months: null },
        { lineTotalCents: 100_000, months: 3 },
      ],
      monthlyDueDay: 10,
      releasedOn: '2027-02-01',
    });
    expect(plan?.amounts).toEqual([
      { validFrom: '2027-03-01', amountCents: 400_000 },
      { validFrom: '2027-06-01', amountCents: 300_000 },
    ]);
    expect(plan?.endsOn).toBeNull();
  });

  it('todos com prazo: termina no último mês do mais longo', () => {
    const plan = quoteFeePlan({
      startMonth: '2027-03',
      items: [
        { lineTotalCents: 200_000, months: 6 },
        { lineTotalCents: 50_000, months: 2 },
      ],
      monthlyDueDay: 10,
      releasedOn: '2027-02-01',
    });
    expect(plan).toEqual({
      startsOn: '2027-03-01',
      endsOn: '2027-08-01',
      amounts: [
        { validFrom: '2027-03-01', amountCents: 250_000 },
        { validFrom: '2027-05-01', amountCents: 200_000 },
      ],
      dueDay: 10,
    });
  });

  it('nunca retroativo: contrato começou antes, o primeiro mês é o primeiro ainda não vencido', () => {
    // Liberado em 20/12 com vencimento dia 10: dezembro já passou, começa em janeiro. O degrau de
    // dezembro (o item de 2 meses acabou em novembro) vale para o valor de janeiro.
    const plan = quoteFeePlan({
      startMonth: '2026-10',
      items: [
        { lineTotalCents: 300_000, months: null },
        { lineTotalCents: 100_000, months: 2 },
      ],
      monthlyDueDay: 10,
      releasedOn: '2026-12-20',
    });
    expect(plan).toEqual({
      startsOn: '2027-01-01',
      endsOn: null,
      amounts: [{ validFrom: '2027-01-01', amountCents: 300_000 }],
      dueDay: 10,
    });
  });

  it('liberado no próprio dia do vencimento: o mês da liberação ainda conta', () => {
    const plan = quoteFeePlan({
      startMonth: '2026-10',
      items: [{ lineTotalCents: 300_000, months: null }],
      monthlyDueDay: 10,
      releasedOn: '2026-12-10',
    });
    expect(plan?.startsOn).toBe('2026-12-01');
  });

  it('fee já terminado ou sem valor não vira recorrência; dia ausente usa o padrão', () => {
    expect(
      quoteFeePlan({
        startMonth: '2026-10',
        items: [{ lineTotalCents: 100_000, months: 2 }],
        monthlyDueDay: 10,
        releasedOn: '2027-01-15',
      }),
    ).toBeNull();
    expect(
      quoteFeePlan({
        startMonth: '2027-03',
        items: [{ lineTotalCents: 0, months: null }],
        monthlyDueDay: 10,
        releasedOn: '2027-01-15',
      }),
    ).toBeNull();
    expect(
      quoteFeePlan({
        startMonth: '2027-03',
        items: [{ lineTotalCents: 100_000, months: null }],
        monthlyDueDay: null,
        releasedOn: '2027-01-15',
      })?.dueDay,
    ).toBe(QUOTE_FEE_DEFAULT_DUE_DAY);
  });

  it('recusa mês de início inválido', () => {
    expect(() =>
      quoteFeePlan({
        startMonth: '2027-13',
        items: [{ lineTotalCents: 100_000, months: null }],
        monthlyDueDay: 10,
        releasedOn: '2027-01-15',
      }),
    ).toThrow(RangeError);
  });
});
