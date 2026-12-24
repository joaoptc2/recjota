import { defineEnum } from './define';

/**
 * Situação do PDF de um documento comercial (ESPEC-FASES-2-4, G.3.2 e G.7): `pdf_status` da versão
 * do orçamento e do contrato, `final_pdf_status` do contrato assinado e `receipt_pdf_status` do
 * comprovante do aceite. O PDF é gerado fora da transação pelo job `render-commercial-pdf`.
 */
const base = defineEnum(
  'CommercialPdfStatus',
  { None: 'none', Pending: 'pending', Ready: 'ready', Failed: 'failed' },
  { none: 'Sem PDF', pending: 'Preparando o PDF', ready: 'PDF pronto', failed: 'PDF não gerado' },
);
export type CommercialPdfStatus = (typeof base.values)[number];

export const CommercialPdfStatus = base;
