import 'server-only';
import { createHash } from 'node:crypto';
import { getPdfRenderer, PdfRenderError, type PdfRenderer } from '@/server/modules/reports/pdf';
import { wrapBrandDocument } from './brand-document';
import { brandFooterHtml } from './brand-footer';

/**
 * Fragmento → PDF com a marca (ESPEC-FASES-2-4, A.7; passo C3), pelo mesmo renderizador dos
 * relatórios mensais (`getPdfRenderer()`: Chromium do sistema, sem JavaScript, sem rede,
 * `PDF_TIMEOUTS`, `PDF_MARGINS`). Roda **fora de transação**, no job da fila `reports` (um Chromium
 * por vez): quem chama grava o arquivo e, numa transação curta, o `*_pdf_sha256` (uma vez só — o
 * Chromium não gera PDF determinístico, então o PDF nunca é regerado para provar nada; a prova é o
 * HTML guardado e o hash dele).
 *
 * Falhas do navegador saem como `PdfRenderError` (o tipo vai para `*_pdf_error`); um "PDF" que não
 * começa com `%PDF` também.
 */

export interface RenderBrandPdfInput {
  /** O fragmento já escapado (`<article class="rj-doc">…</article>`, mais o do aceite ou das evidências). */
  fragment: string;
  /** Referência no rodapé: "2026/113 v2". */
  reference: string;
  /** Código de conferência no rodapé ("3F2A-91C0"); `null` omite. */
  code: string | null;
  /** Fundo PAPER. */
  paper?: boolean;
  /** Título do PDF (metadado). */
  title?: string;
  /** Renderizador (testes); o padrão é `getPdfRenderer()`. */
  renderer?: PdfRenderer;
}

export interface RenderBrandPdfOutput {
  pdf: Buffer;
  /** SHA-256 (hex) dos bytes do PDF, para o `*_pdf_sha256`. */
  sha256: string;
  /** Requisições barradas (deve ficar vazia: tudo vem embutido). */
  blockedRequests: string[];
}

export async function renderBrandPdf(input: RenderBrandPdfInput): Promise<RenderBrandPdfOutput> {
  const html = wrapBrandDocument(input.fragment, { paper: input.paper, title: input.title });
  const footerHtml = brandFooterHtml({ reference: input.reference, code: input.code });
  const rendered = await (input.renderer ?? getPdfRenderer()).render({ html, footerHtml });
  if (rendered.pdf.subarray(0, 4).toString('latin1') !== '%PDF') {
    throw new PdfRenderError('render', 'O Chromium não devolveu um PDF.');
  }
  return {
    pdf: rendered.pdf,
    sha256: createHash('sha256').update(rendered.pdf).digest('hex'),
    blockedRequests: rendered.blockedRequests,
  };
}
