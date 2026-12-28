import { describe, expect, it } from 'vitest';
import {
  installmentLabel,
  installmentsFromPreset,
  installmentsTotal,
  PAYMENT_PLAN_PRESET_LABELS,
  planMatchesTotal,
  planMismatchMessage,
  resolveInstallmentDueDate,
  splitByShares,
  splitEvenly,
} from '@/shared/rules/commercial/payment-plan';
import { BRL_SPACE } from '@/shared/rules/money';

/** Plano de pagamento (ESPEC-FASES-2-4, G.10): resto na última, soma igual ao total, vencimentos. */

const plain = (text: string) => text.replaceAll(BRL_SPACE, ' ');

describe('divisões', () => {
  it('splitByShares: meio para cima nas primeiras e o resto na última', () => {
    expect(splitByShares(10_001, [5000, 5000])).toEqual([5001, 5000]);
    expect(splitByShares(100, [3333, 3333, 3334])).toEqual([33, 33, 34]);
    expect(splitByShares(840_000, [3000, 7000])).toEqual([252_000, 588_000]);
    expect(splitByShares(0, [5000, 5000])).toEqual([0, 0]);
    expect(splitByShares(100, [])).toEqual([]);
  });

  it('splitByShares recusa fatias que passam de 100%', () => {
    expect(() => splitByShares(100, [6000, 6000, 1])).toThrow(RangeError);
  });

  it('splitEvenly: 3x de R$ 100,00 = 33,33 + 33,33 + 33,34; a soma é sempre o total', () => {
    expect(splitEvenly(10_000, 3)).toEqual([3333, 3333, 3334]);
    for (const [total, count] of [
      [1, 3],
      [999_999, 7],
      [840_000, 12],
    ] as const) {
      const parts = splitEvenly(total, count);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      expect(parts).toHaveLength(count);
    }
  });
});

describe('planos prontos', () => {
  it('rótulos da tela', () => {
    expect(PAYMENT_PLAN_PRESET_LABELS).toEqual({
      a_vista: 'À vista na aprovação',
      sinal_entrega: '50% sinal + 50% na entrega',
      tres_mensais: '3x mensais',
      personalizado: 'Personalizar',
    });
    expect(installmentLabel(2, 3)).toBe('Parcela 2 de 3');
  });

  it('50% sinal + 50% na entrega fecha o total', () => {
    const plan = installmentsFromPreset('sinal_entrega', 840_001);
    expect(plan).toEqual([
      expect.objectContaining({
        seq: 1,
        label: 'Sinal',
        kind: 'sinal',
        amountCents: 420_001,
        dueKind: 'on_acceptance',
      }),
      expect.objectContaining({
        seq: 2,
        label: 'Saldo na entrega',
        kind: 'saldo',
        amountCents: 420_000,
        dueKind: 'on_delivery',
        milestoneLabel: 'entrega final',
      }),
    ]);
    expect(planMatchesTotal(plan, 840_001)).toBe(true);
  });

  it('3x mensais: no aceite, 30 e 60 dias depois', () => {
    const plan = installmentsFromPreset('tres_mensais', 10_000, 'transferencia');
    expect(plan.map((p) => [p.label, p.amountCents, p.dueKind, p.dueDays, p.methodHint])).toEqual([
      ['Parcela 1 de 3', 3333, 'on_acceptance', null, 'transferencia'],
      ['Parcela 2 de 3', 3333, 'days_after_acceptance', 30, 'transferencia'],
      ['Parcela 3 de 3', 3334, 'days_after_acceptance', 60, 'transferencia'],
    ]);
    expect(installmentsTotal(plan)).toBe(10_000);
  });

  it('à vista; total zero (só fee) e "Personalizar" não geram parcela; centavo não gera parcela zero', () => {
    expect(installmentsFromPreset('a_vista', 5000)).toHaveLength(1);
    expect(installmentsFromPreset('a_vista', 0)).toEqual([]);
    expect(installmentsFromPreset('personalizado', 5000)).toEqual([]);
    expect(installmentsFromPreset('tres_mensais', 2).every((p) => p.amountCents > 0)).toBe(true);
    expect(installmentsTotal(installmentsFromPreset('tres_mensais', 2))).toBe(2);
    expect(installmentsTotal(installmentsFromPreset('sinal_entrega', 1))).toBe(1);
  });

  it('mensagem de plano que não fecha', () => {
    expect(plain(planMismatchMessage(800_000, 840_000))).toBe(
      'O plano de pagamento soma R$ 8.000,00, mas o total é R$ 8.400,00. Ajuste as parcelas para fechar o total.',
    );
  });
});

describe('resolveInstallmentDueDate (calendário de Recife)', () => {
  // 23:30 de 24/12 em Recife = 02:30 de 25/12 em UTC.
  const acceptedAt = new Date('2026-12-25T02:30:00Z');

  it('no aceite: a data de Recife, não a de UTC', () => {
    expect(
      resolveInstallmentDueDate(
        { dueKind: 'on_acceptance', dueDays: null, dueDate: null },
        { acceptedAt },
      ),
    ).toBe('2026-12-24');
  });

  it('dias após o aceite, virando o ano', () => {
    expect(
      resolveInstallmentDueDate(
        { dueKind: 'days_after_acceptance', dueDays: 10, dueDate: null },
        { acceptedAt },
      ),
    ).toBe('2027-01-03');
  });

  it('data fixa e na entrega', () => {
    expect(
      resolveInstallmentDueDate(
        { dueKind: 'fixed_date', dueDays: null, dueDate: '2027-02-10' },
        { acceptedAt },
      ),
    ).toBe('2027-02-10');
    expect(
      resolveInstallmentDueDate(
        { dueKind: 'on_delivery', dueDays: null, dueDate: null },
        { acceptedAt },
      ),
    ).toBeNull();
  });

  it('com contrato, nunca vence antes da assinatura (a cobrança só é liberada nela)', () => {
    const signedAt = new Date('2027-01-16T18:20:00Z');
    expect(
      resolveInstallmentDueDate(
        { dueKind: 'on_acceptance', dueDays: null, dueDate: null },
        { acceptedAt, signedAt },
      ),
    ).toBe('2027-01-16');
    expect(
      resolveInstallmentDueDate(
        { dueKind: 'days_after_acceptance', dueDays: 60, dueDate: null },
        { acceptedAt, signedAt },
      ),
    ).toBe('2027-02-22');
    expect(
      resolveInstallmentDueDate(
        { dueKind: 'fixed_date', dueDays: null, dueDate: '2027-01-05' },
        { acceptedAt, signedAt },
      ),
    ).toBe('2027-01-05');
  });

  it('parcela torta é bug de quem chamou', () => {
    expect(() =>
      resolveInstallmentDueDate(
        { dueKind: 'fixed_date', dueDays: null, dueDate: null },
        { acceptedAt },
      ),
    ).toThrow(RangeError);
    expect(() =>
      resolveInstallmentDueDate(
        { dueKind: 'days_after_acceptance', dueDays: null, dueDate: null },
        { acceptedAt },
      ),
    ).toThrow(RangeError);
  });
});
