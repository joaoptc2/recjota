import { defineEnum } from './define';

/**
 * Tipo da categoria (ESPEC-FASES-2-4, H.1 E2 e H.3.2). Só do webapp. "Pró-labore" e "Distribuição
 * de lucros" são retirada dos sócios, nunca despesa; retirada e aporte ficam fora do resultado.
 */
const base = defineEnum(
  'FinanceCategoryKind',
  {
    Income: 'income',
    IncomeRefund: 'income_refund',
    Expense: 'expense',
    Tax: 'tax',
    OwnerDraw: 'owner_draw',
    OwnerContribution: 'owner_contribution',
  },
  {
    income: 'Receita',
    income_refund: 'Devolução a cliente',
    expense: 'Despesa',
    tax: 'Imposto',
    owner_draw: 'Retirada dos sócios',
    owner_contribution: 'Aporte dos sócios',
  },
);
export type FinanceCategoryKind = (typeof base.values)[number];

export const FinanceCategoryKind = Object.freeze({
  ...base,

  /** Entra no resultado do mês (receita, devolução, despesa e imposto; retirada e aporte não). */
  countsInResult(kind: FinanceCategoryKind): boolean {
    return kind !== base.OwnerDraw && kind !== base.OwnerContribution;
  },
});
