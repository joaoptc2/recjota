import 'server-only';
import { escapeHtml } from '@/server/modules/reports/html';
import { cleanSingleLineText } from '@/shared/rules/text';
import { BRAND_FONT_STACKS, brandFontFacesCss } from './fonts';

/**
 * O invólucro A4 do documento com a marca (ESPEC-FASES-2-4, A.7; passo C3). Recebe o fragmento
 * puro da área (`<article class="rj-doc">…</article>`, montado por `commercial/documents/*` com todo
 * texto escapado) e devolve a página inteira que vai para o Chromium:
 *
 * - tokens da marca (§33): INK `#0A0A0A`, PAPER `#F4EFE6` (fundo opcional), REC RED `#E63946`
 *   **só no ponto** do símbolo;
 * - as três fontes da marca embutidas em `data:` (`fonts.ts`), expostas ao fragmento pelas variáveis
 *   `--rj-doc-font-text|title|mono` (o fragmento usa `var(--…, fallback)`; a página pública do
 *   navegador define as mesmas variáveis com as fontes dela);
 * - o símbolo em SVG inline (colchetes em tinta, ponto vermelho) e "RECJOTA" em mono, flutuando à
 *   esquerda: a primeira linha do fragmento (`.rj-doc-eyebrow`, alinhada à direita) fica na mesma
 *   linha, como no modelo "[•] RECJOTA        ORÇAMENTO 2026/112 · 14 SET 2026 · VÁLIDO 15 DIAS";
 * - `Content-Security-Policy` sem rede (só estilo inline, fonte e imagem `data:`), além do
 *   bloqueio de rede e do JavaScript desligado no renderizador;
 * - `break-before: avoid` nas linhas de assinatura, para elas não ficarem sozinhas numa página.
 *
 * Puro e determinístico: o mesmo fragmento dá os mesmos bytes (as fontes são lidas uma vez).
 */

export const BRAND_TOKENS = Object.freeze({
  ink: '#0A0A0A',
  paper: '#F4EFE6',
  recRed: '#E63946',
  /** Texto secundário: 7,4:1 no branco e 6,4:1 no papel. */
  muted: '#555555',
  /** Filetes. */
  rule: '#0A0A0A',
  white: '#FFFFFF',
});

/** O símbolo (brand book v1.0): colchetes de timecode em tinta e o ponto de gravação vermelho. */
export function brandMarkSvg(sizePx = 20): string {
  return (
    `<svg class="rj-brand-mark" width="${sizePx}" height="${sizePx}" viewBox="0 0 48 48" ` +
    'aria-hidden="true" focusable="false">' +
    `<g fill="none" stroke="${BRAND_TOKENS.ink}" stroke-width="3.6" stroke-linecap="square">` +
    '<path d="M5 15V5h10"/><path d="M33 5h10v10"/><path d="M43 33v10H33"/><path d="M15 43H5V33"/>' +
    '</g>' +
    `<circle cx="24" cy="24" r="8.5" fill="${BRAND_TOKENS.recRed}"/>` +
    '</svg>'
  );
}

export interface WrapBrandDocumentOptions {
  /** Fundo PAPER (`#F4EFE6`); sem ele, branco (o padrão: economiza tinta na impressão). */
  paper?: boolean;
  /** Título do PDF (metadado): "Orçamento 2026/112". */
  title?: string;
}

function wrapperCss(paper: boolean): string {
  const background = paper ? BRAND_TOKENS.paper : BRAND_TOKENS.white;
  return [
    '@page{size:A4;}',
    `:root{--rj-doc-ink:${BRAND_TOKENS.ink};--rj-doc-paper:${background};` +
      `--rj-doc-muted:${BRAND_TOKENS.muted};--rj-doc-rule:${BRAND_TOKENS.rule};` +
      `--rj-doc-font-text:${BRAND_FONT_STACKS.text};--rj-doc-font-title:${BRAND_FONT_STACKS.title};` +
      `--rj-doc-font-mono:${BRAND_FONT_STACKS.mono};}`,
    `html,body{margin:0;padding:0;background:${background};color:${BRAND_TOKENS.ink};}`,
    'body{font-family:var(--rj-doc-font-text);font-size:10pt;line-height:1.45;' +
      '-webkit-print-color-adjust:exact;print-color-adjust:exact;' +
      'text-rendering:geometricPrecision;}',
    '.rj-brand{float:left;display:flex;align-items:center;gap:8px;margin:0 16px 0 0;' +
      'font-family:var(--rj-doc-font-mono);font-weight:600;font-size:9pt;letter-spacing:0.28em;' +
      'line-height:20px;}',
    '.rj-brand-mark{display:block;flex:none;}',
    '.rj-doc-eyebrow{line-height:20px;}',
    '.rj-doc-title{clear:both;}',
    // As linhas de assinatura nunca ficam sozinhas na última página (C16, achado C15-09): sem
    // quebra antes delas, o Chromium leva junto o fim das Condições (ou a seção inteira). Fica no
    // invólucro, fora do hash: vale também para o PDF de documento já enviado.
    '.rj-doc-signatures{break-before:avoid;page-break-before:avoid;}',
  ].join('\n');
}

/** A página inteira (HTML A4) a partir do fragmento já escapado. */
export function wrapBrandDocument(
  fragment: string,
  options: WrapBrandDocumentOptions = {},
): string {
  const title = escapeHtml(cleanSingleLineText(options.title ?? 'Documento RecJota').trim());
  return [
    '<!doctype html>',
    '<html lang="pt-BR">',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">`,
    `<title>${title}</title>`,
    `<style>\n${brandFontFacesCss()}\n${wrapperCss(options.paper === true)}\n</style>`,
    '</head>',
    '<body>',
    `<div class="rj-brand">${brandMarkSvg()}<span>RECJOTA</span></div>`,
    fragment,
    '</body>',
    '</html>',
  ].join('\n');
}
