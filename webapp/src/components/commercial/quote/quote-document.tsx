/**
 * O documento do orçamento como foi guardado no envio (ESPEC-FASES-2-4, G.2.5 item 2 e G.6; passo
 * C11a): o fragmento `<article class="rj-doc">` de `quote-html.ts`, com o CSS próprio em escopo
 * (cartões até 640 px, tabela acima). Fica numa folha branca com tinta fixa nos dois temas (o
 * fragmento usa a cor da marca, não a do tema) e com as fontes do app nas variáveis do documento.
 * Quem chama confere o HTML contra o `content_sha256` antes (o servidor; a página pública pelo
 * `openQuoteLink`, o portal pelo `loadPortalQuotePage`).
 */
export function QuoteDocument({ html, label }: { html: string; label: string }) {
  return (
    <section
      aria-label={label}
      className="mt-6 min-w-0 overflow-hidden rounded-md border border-slate-300 bg-white p-4 text-[#0a0a0a] [color-scheme:light] [--rj-doc-font-mono:var(--font-mono)] [--rj-doc-font-text:var(--font-sans)] [--rj-doc-font-title:var(--font-display)] sm:p-8 dark:border-slate-700"
      data-testid="quote-document"
      // biome-ignore lint/security/noDangerouslySetInnerHtml: fragmento gerado no servidor com escapeHtml e conferido contra content_sha256
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
