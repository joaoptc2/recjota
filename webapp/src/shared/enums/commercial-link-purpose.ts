import { defineEnum } from './define';

/** Para que serve o link público do comercial (ESPEC-FASES-2-4, G.3.1, A.4). */
const base = defineEnum(
  'CommercialLinkPurpose',
  { QuoteAcceptance: 'quote_acceptance', ContractSignature: 'contract_signature' },
  { quote_acceptance: 'Aceite do orçamento', contract_signature: 'Assinatura do contrato' },
);
export type CommercialLinkPurpose = (typeof base.values)[number];

export const CommercialLinkPurpose = base;
