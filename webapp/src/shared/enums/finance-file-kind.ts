import { defineEnum } from './define';

/**
 * Tipo do arquivo do financeiro (ESPEC-FASES-2-4, H.3.2). Só do webapp. Boleto e PDF da nota
 * aparecem para o cliente por padrão; XML só em nota.
 */
const base = defineEnum(
  'FinanceFileKind',
  {
    Receipt: 'receipt',
    Boleto: 'boleto',
    InvoicePdf: 'invoice_pdf',
    InvoiceXml: 'invoice_xml',
    Other: 'other',
  },
  {
    receipt: 'Comprovante',
    boleto: 'Boleto',
    invoice_pdf: 'PDF da nota fiscal',
    invoice_xml: 'XML da nota fiscal',
    other: 'Outro arquivo',
  },
);
export type FinanceFileKind = (typeof base.values)[number];

export const FinanceFileKind = Object.freeze({
  ...base,

  /** Visível ao cliente por padrão (portal e link de cobrança). */
  visibleToClientByDefault(kind: FinanceFileKind): boolean {
    return kind === base.Boleto || kind === base.InvoicePdf;
  },

  /** Arquivo de nota fiscal (vai com a nota, não com o título). */
  isInvoiceFile(kind: FinanceFileKind): boolean {
    return kind === base.InvoicePdf || kind === base.InvoiceXml;
  },
});
