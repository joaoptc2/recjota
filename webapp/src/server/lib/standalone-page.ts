import 'server-only';
import { getShellBranding } from '@/server/modules/shell/queries';
import { getEnv } from './env';

/**
 * Página de erro própria de um route handler (o callback do OAuth): o `forbidden()` do Next
 * num route handler devolve um 403 **vazio**, sem a página. O Laravel mostrava a página 403 com
 * o "Detalhe" da orientação (INSTAGRAM-132, INSTAGRAM-185); aqui ela é montada à mão, no molde
 * das páginas de erro do webapp (título, o que aconteceu, o que fazer, o botão), sem script e
 * nada da requisição (nem o `code` nem o `state`) no corpo (ARQUITETURA, seção 24).
 *
 * Cabeçalhos de segurança próprios (`STANDALONE_PAGE_HEADERS`: CSP `default-src 'none'`,
 * `nosniff`, `Referrer-Policy: no-referrer`), de reserva: quando o `proxy.ts` roda, ele já gravou
 * os dele e o Next só acrescenta um cabeçalho do route handler que o proxy ainda não gravou — a
 * página sai com os do proxy (estilo inline permitido, nenhum script; ARQUITETURA §10,
 * CLIENTES-081). O matcher do proxy pula as requisições com `next-router-prefetch` ou
 * `purpose: prefetch`, e qualquer cliente pode mandá-las: nesse caminho valem os daqui (revisão
 * E3; o E2 os tinha tirado achando que nunca chegavam ao navegador).
 */

/** Reserva para quando o proxy não roda (prefetch); com o proxy, os dele vencem. */
export const STANDALONE_PAGE_HEADERS = Object.freeze({
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
});

export interface StandalonePage {
  status: 403 | 404 | 409 | 410 | 413 | 429 | 503;
  heading: string;
  message: string;
  /** "O que fazer". */
  todo: string;
  action: { href: string; label: string };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const STYLE = `
:root{color-scheme:light dark;--bg:#f8fafc;--card:#fff;--text:#0f172a;--muted:#475569;--border:#e2e8f0;--brand:#4338ca;--brand-text:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#020617;--card:#0f172a;--text:#f1f5f9;--muted:#cbd5e1;--border:#1e293b;--brand:#6366f1;--brand-text:#fff}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:1rem;background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.5}
main{width:100%;max-width:32rem;background:var(--card);border:1px solid var(--border);border-radius:.75rem;padding:1.5rem;overflow-wrap:anywhere}
.code{margin:0;font-size:.75rem;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--muted)}
h1{margin:.25rem 0 0;font-size:1.25rem}p{margin:.75rem 0 0}.muted{color:var(--muted);font-size:.875rem}
h2{margin:1rem 0 0;font-size:.875rem}a.btn{display:inline-block;margin-top:1.25rem;padding:.5rem 1rem;border-radius:.5rem;background:var(--brand);color:var(--brand-text);font-weight:600;font-size:.875rem;text-decoration:none}
a.btn:focus-visible{outline:2px solid var(--brand);outline-offset:2px}`;

/** Os códigos aceitos pela página: os de `StandalonePage` e o 422 (entrada inválida num download). */
export type StandaloneErrorStatus = StandalonePage['status'] | 422;

export async function standaloneErrorResponse(
  page: Omit<StandalonePage, 'status'> & { status: StandaloneErrorStatus },
): Promise<Response> {
  let agency = getEnv().AGENCY_NAME;
  try {
    agency = (await getShellBranding()).name;
  } catch {
    // Banco fora do ar: o nome do .env.
  }
  const html = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Erro ${page.status} — ${escapeHtml(agency)}</title><style>${STYLE}</style></head>
<body><main><p class="code">Erro ${page.status}</p><h1>${escapeHtml(page.heading)}</h1>
<p>${escapeHtml(page.message)}</p><h2>O que fazer</h2><p class="muted">${escapeHtml(page.todo)}</p>
<a class="btn" href="${escapeHtml(page.action.href)}">${escapeHtml(page.action.label)}</a></main></body></html>`;
  return new Response(html, {
    status: page.status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      ...STANDALONE_PAGE_HEADERS,
    },
  });
}
