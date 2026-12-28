import { defineEnum } from './define';

/**
 * Por que a cobrança do orçamento foi liberada (ESPEC-FASES-2-4, G.3.2 e G.5.6): aceito sem
 * contrato ou contrato assinado. É o contrato de dados com a Fase 4 (`quotes.billing_released_*`).
 */
const base = defineEnum(
  'BillingReleasedReason',
  { AcceptedWithoutContract: 'accepted_without_contract', ContractSigned: 'contract_signed' },
  {
    accepted_without_contract: 'Aceito sem contrato',
    contract_signed: 'Contrato assinado',
  },
);
export type BillingReleasedReason = (typeof base.values)[number];

export const BillingReleasedReason = base;
