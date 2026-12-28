import { defineEnum } from './define';

/** Para que serve o código por e-mail do comercial (ESPEC-FASES-2-4, G.3.2, A.5). */
const base = defineEnum(
  'CommercialOtpPurpose',
  {
    QuoteAcceptance: 'quote_acceptance',
    ContractSignature: 'contract_signature',
    AgencySignature: 'agency_signature',
  },
  {
    quote_acceptance: 'Aceite do orçamento',
    contract_signature: 'Assinatura do contratante',
    agency_signature: 'Assinatura pela agência',
  },
);
export type CommercialOtpPurpose = (typeof base.values)[number];

export const CommercialOtpPurpose = base;
