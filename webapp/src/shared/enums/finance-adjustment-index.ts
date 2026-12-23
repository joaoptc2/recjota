import { defineEnum } from './define';

/**
 * Índice de reajuste do fee (ESPEC-FASES-2-4, H.2.2-B e H.3.2). Só do webapp. O webapp não busca
 * índice: avisa 30 dias antes e a agência aplica o percentual do período.
 */
const base = defineEnum(
  'FinanceAdjustmentIndex',
  {
    None: 'none',
    Ipca: 'ipca',
    Igpm: 'igpm',
    Fixed: 'fixed',
  },
  {
    none: 'Sem reajuste',
    ipca: 'IPCA',
    igpm: 'IGP-M',
    fixed: '% fixo',
  },
);
export type FinanceAdjustmentIndex = (typeof base.values)[number];

export const FinanceAdjustmentIndex = Object.freeze({ ...base });
