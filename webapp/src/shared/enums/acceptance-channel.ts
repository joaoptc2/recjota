import { defineEnum } from './define';

/**
 * Por onde o orçamento foi aceito (ESPEC-FASES-2-4, G.3.1): pelo link com código, pelo portal com
 * código ou informado pela agência (owner/admin, com anexo e selo de prova mais fraca, C-D12).
 */
const base = defineEnum(
  'AcceptanceChannel',
  { Link: 'link', Portal: 'portal', AgencyReported: 'agency_reported' },
  { link: 'Pelo link', portal: 'Pelo portal', agency_reported: 'Informado pela agência' },
);
export type AcceptanceChannel = (typeof base.values)[number];

export const AcceptanceChannel = Object.freeze({
  ...base,

  /** Canal com código por e-mail (exige CPF/CNPJ do aceite: `quote_acceptances_document_check`). */
  isVerified(channel: AcceptanceChannel): boolean {
    return channel !== 'agency_reported';
  },
});
