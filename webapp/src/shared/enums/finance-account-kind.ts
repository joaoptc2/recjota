import { defineEnum } from './define';

/**
 * Tipo de conta (ESPEC-FASES-2-4, H.1 E1 e H.3.2). Só do webapp. Cartão não tem saldo próprio: a
 * despesa vence na fatura e é paga pela conta do banco (F-D14).
 */
const base = defineEnum(
  'FinanceAccountKind',
  {
    Bank: 'bank',
    Cash: 'cash',
    Card: 'card',
  },
  {
    bank: 'Conta bancária',
    cash: 'Caixa (dinheiro)',
    card: 'Cartão de crédito',
  },
);
export type FinanceAccountKind = (typeof base.values)[number];

export const FinanceAccountKind = Object.freeze({
  ...base,

  /** Entra no "Saldo hoje (empresa)" e na projeção (o cartão não). */
  hasBalance(kind: FinanceAccountKind): boolean {
    return kind !== base.Card;
  },
});
