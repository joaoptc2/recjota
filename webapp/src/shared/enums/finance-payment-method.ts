import { defineEnum } from './define';

/**
 * Forma de pagamento (ESPEC-FASES-2-4, H.2.2-D e H.3.1). Só do webapp. "Pix Automático" é só
 * informativo (configurado no banco): o webapp não fala com o banco.
 */
const base = defineEnum(
  'FinancePaymentMethod',
  {
    Pix: 'pix',
    Boleto: 'boleto',
    Transfer: 'transfer',
    Cash: 'cash',
    Card: 'card',
    PixAutomatico: 'pix_automatico',
    Other: 'other',
  },
  {
    pix: 'Pix',
    boleto: 'Boleto',
    transfer: 'Transferência',
    cash: 'Dinheiro',
    card: 'Cartão',
    pix_automatico: 'Pix Automático',
    other: 'Outra',
  },
);
export type FinancePaymentMethod = (typeof base.values)[number];

export const FinancePaymentMethod = Object.freeze({ ...base });
