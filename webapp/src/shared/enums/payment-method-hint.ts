import { defineEnum } from './define';

/** Forma de pagamento sugerida na parcela (informativa; a cobrança é da Fase 4). G.3.1. */
const base = defineEnum(
  'PaymentMethodHint',
  {
    Pix: 'pix',
    Transferencia: 'transferencia',
    Boleto: 'boleto',
    Cartao: 'cartao',
    PixAutomatico: 'pix_automatico',
    Outro: 'outro',
  },
  {
    pix: 'Pix',
    transferencia: 'Transferência',
    boleto: 'Boleto',
    cartao: 'Cartão',
    pix_automatico: 'Pix Automático',
    outro: 'Outro',
  },
);
export type PaymentMethodHint = (typeof base.values)[number];

export const PaymentMethodHint = base;
