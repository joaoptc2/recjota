import { defineEnum } from './define';

/** Direção do título (ESPEC-FASES-2-4, H.3.1). Só do webapp. */
const base = defineEnum(
  'FinanceDirection',
  {
    Receivable: 'receivable',
    Payable: 'payable',
  },
  {
    receivable: 'A receber',
    payable: 'A pagar',
  },
);
export type FinanceDirection = (typeof base.values)[number];

export const FinanceDirection = Object.freeze({
  ...base,

  /** Sinal no caixa: o a receber entra (+1), o a pagar sai (−1). */
  cashSign(direction: FinanceDirection): 1 | -1 {
    return direction === base.Receivable ? 1 : -1;
  },
});
