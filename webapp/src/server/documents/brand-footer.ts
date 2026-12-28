import 'server-only';
import { escapeHtml } from '@/server/modules/reports/html';
import { cleanSingleLineText } from '@/shared/rules/text';
import { SITE } from '@/shared/site';

/**
 * Rodapé de toda página do PDF com a marca (ESPEC-FASES-2-4, A.7; passo C3):
 * "RECJOTA COMUNICAÇÃO LTDA. · RECJOTA.COM.BR · 2026/113 v2 · cód. 3F2A-91C0 · pág. 1/2".
 *
 * Vai no `footerTemplate` do Chromium, que roda num documento à parte: sem as fontes embutidas da
 * página (cai na mono do sistema) e com o número da página nas classes `pageNumber`/`totalPages`.
 * Fica **fora do hash do documento** (o `content_sha256` cobre só o `document_html` guardado): o
 * rodapé é da via em PDF, não do conteúdo aceito ou assinado.
 */

/** "RECJOTA COMUNICAÇÃO LTDA. · RECJOTA.COM.BR" (razão social e domínio do site, em caixa alta). */
export const BRAND_FOOTER_PREFIX = `${SITE.legalName.toLocaleUpperCase('pt-BR')} · ${new URL(SITE.url).host.toLocaleUpperCase('pt-BR')}`;

export interface BrandFooterInput {
  /** Referência do documento: "2026/113 v2". */
  reference: string;
  /** Código de conferência ("3F2A-91C0"); `null` omite o trecho "cód. …". */
  code: string | null;
}

/** O texto do rodapé sem o número da página (o que os testes e o log comparam). */
export function brandFooterText(input: BrandFooterInput): string {
  const parts = [BRAND_FOOTER_PREFIX];
  const reference = cleanSingleLineText(input.reference);
  if (reference !== '') {
    parts.push(reference);
  }
  const code = input.code === null ? '' : cleanSingleLineText(input.code);
  if (code !== '') {
    parts.push(`cód. ${code}`);
  }
  return parts.join(' · ');
}

/**
 * O `footerTemplate`: uma linha em mono, cinza `#555555` (7,4:1 no branco), com a margem lateral
 * do `PDF_MARGINS`. Todo texto passa por `escapeHtml`; o único HTML cru é o das duas `span` do
 * Chromium.
 */
export function brandFooterHtml(input: BrandFooterInput): string {
  const text = escapeHtml(brandFooterText(input));
  return (
    '<div style="width:100%;margin:0 18mm;' +
    "font-family:'JetBrains Mono','Noto Sans Mono','DejaVu Sans Mono',monospace;" +
    'font-size:7.5px;letter-spacing:0.04em;color:#555555;text-align:left;' +
    '-webkit-print-color-adjust:exact;">' +
    `${text} · pág. <span class="pageNumber"></span>/<span class="totalPages"></span>` +
    '</div>'
  );
}

/**
 * Código curto de conferência a partir de um SHA-256 em hexadecimal: os primeiros `groups` grupos
 * de 4, em caixa alta ("3f2a91c07b1e…" → "3F2A-91C0" com 2 grupos). Recusa o que não é hash.
 */
export function shortDocumentCode(sha256: string, groups = 2): string {
  if (!/^[0-9a-f]{64}$/i.test(sha256)) {
    throw new RangeError('O código do documento vem de um SHA-256 em hexadecimal (64 caracteres).');
  }
  if (!Number.isInteger(groups) || groups < 1 || groups > 16) {
    throw new RangeError('O código do documento tem de 1 a 16 grupos de 4 caracteres.');
  }
  const upper = sha256.toUpperCase();
  return Array.from({ length: groups }, (_, index) => upper.slice(index * 4, index * 4 + 4)).join(
    '-',
  );
}
