import { defineEnum } from './define';

/** Papel da parcela no plano (ESPEC-FASES-2-4, G.3.2, `quote_installments.kind`). */
const base = defineEnum(
  'InstallmentKind',
  { Sinal: 'sinal', Parcela: 'parcela', Saldo: 'saldo' },
  { sinal: 'Sinal', parcela: 'Parcela', saldo: 'Saldo' },
);
export type InstallmentKind = (typeof base.values)[number];

export const InstallmentKind = base;
