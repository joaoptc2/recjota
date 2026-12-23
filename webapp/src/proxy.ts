import { type NextRequest, NextResponse } from 'next/server';
import {
  renewSessionForProxy,
  sessionCookieName,
  sessionCookieOptions,
} from '@/server/auth/session';
import { logger } from '@/server/lib/logger';
import { REQUEST_PATH_HEADER } from '@/server/lib/request-path';
import {
  buildContentSecurityPolicy,
  generateNonce,
  HSTS_HEADER,
  isHttpsRequest,
  STATIC_SECURITY_HEADERS,
} from '@/server/lib/security-headers';
import { isSiteHost } from '@/server/lib/site-host';
import { shouldRedirectToFirstAccess } from '@/server/modules/users/first-access-gate';
import { ROUTES } from '@/shared/routes';

/**
 * Proxy do Next 16 (antigo middleware.ts; roda no runtime Node.js):
 *
 * 1. Enquanto não existe nenhum usuário, toda página vai para
 *    `/primeiro-acesso` (AUTH-105). API, arquivos estáticos e o próprio
 *    fluxo passam.
 * 2. CSP com nonce novo a cada requisição (docs/ARQUITETURA.md, seção 10):
 *    o nonce vai no cabeçalho da requisição (o Next o aplica nos próprios
 *    scripts e o layout raiz o põe no script de tema) e na resposta.
 * 3. Cabeçalhos de segurança do Laravel em toda resposta do matcher, inclusive o
 *    redirecionamento do item 1 e o 404 de URL inexistente; HSTS só em HTTPS.
 * 4. Renovação da sessão (seção 4.1): num GET/HEAD de página (não arquivo
 *    de public/ nem API) com o cookie de sessão,
 *    `renewSessionForProxy` renova o banco (no máximo a cada 15 min) e a
 *    resposta regrava o cookie com a **mesma** validade. Uma página (Server
 *    Component) não pode gravar cookie; sem isto o banco era renovado pela
 *    página e o cookie não, e o navegador perdia a sessão semanas antes do
 *    servidor (que seguia mandando avisos ao aparelho, seção 23). POST
 *    (Server Action, Route Handler que muda estado) fica de fora: ali o
 *    próprio `getSessionState` regrava o cookie, e o login troca o cookie
 *    por outro — dois `Set-Cookie` com o mesmo nome na mesma resposta
 *    dependeriam da ordem. Falha do banco aqui não derruba a requisição.
 *
 * Autorização NÃO fica aqui: cada página, Server Action e Route Handler
 * confere sessão e policy por conta própria.
 */

function isPagePath(pathname: string): boolean {
  if (pathname.startsWith('/api/') || pathname.startsWith('/_next/')) {
    return false;
  }
  const lastSegment = pathname.slice(pathname.lastIndexOf('/') + 1);
  return !lastSegment.includes('.');
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const nonce = generateNonce();
  const https = isHttpsRequest(request.nextUrl.protocol, request.headers.get('x-forwarded-proto'));
  const csp = buildContentSecurityPolicy({
    nonce,
    https,
    development: process.env.NODE_ENV === 'development',
  });

  if (
    isPagePath(pathname) &&
    pathname !== ROUTES.firstAccess &&
    (await shouldRedirectToFirstAccess())
  ) {
    const target = request.nextUrl.clone();
    target.pathname = ROUTES.firstAccess;
    target.search = '';
    // Também o redirecionamento leva os cabeçalhos (no Laravel o do instalador saía sem
    // eles, CLIENTES-285).
    return withSecurityHeaders(NextResponse.redirect(target, 302), csp, https);
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);
  // Caminho pedido, para o login voltar a ele (URL pretendida, AUTH-011).
  requestHeaders.set(REQUEST_PATH_HEADER, `${pathname}${request.nextUrl.search}`);

  // Domínio do site (SITE_HOSTS): a raiz mostra a página inicial pública, sem sessão.
  if (pathname === ROUTES.home && isSiteHost(request.headers.get('host'))) {
    const target = request.nextUrl.clone();
    target.pathname = ROUTES.site;
    return withSecurityHeaders(
      NextResponse.rewrite(target, { request: { headers: requestHeaders } }),
      csp,
      https,
    );
  }

  const response = withSecurityHeaders(
    NextResponse.next({ request: { headers: requestHeaders } }),
    csp,
    https,
  );
  await renewSessionCookie(request, response);
  return response;
}

/**
 * CSP, cabeçalhos fixos e (em HTTPS) HSTS. Gravados aqui, valem para toda resposta do matcher:
 * o Next só acrescenta um cabeçalho do route handler que o proxy ainda não gravou, então uma
 * CSP própria da rota não substitui esta (ARQUITETURA §10, CLIENTES-081).
 */
function withSecurityHeaders(response: NextResponse, csp: string, https: boolean): NextResponse {
  response.headers.set('Content-Security-Policy', csp);
  for (const [name, value] of Object.entries(STATIC_SECURITY_HEADERS)) {
    response.headers.set(name, value);
  }
  if (https) {
    response.headers.set('Strict-Transport-Security', HSTS_HEADER);
  }
  return response;
}

async function renewSessionCookie(request: NextRequest, response: NextResponse): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return;
  }
  // Só em página: arquivo de public/ (ícones, manifest, sw.js) sai com
  // `Cache-Control: public`, e um `Set-Cookie` com o token nessa resposta
  // poderia ser guardado por um cache compartilhado posto na frente e
  // entregue a outra pessoa. Também poupa o UPDATE a cada ícone.
  if (!isPagePath(request.nextUrl.pathname)) {
    return;
  }
  const name = sessionCookieName();
  const token = request.cookies.get(name)?.value;
  if (token === undefined || token === '') {
    return;
  }
  try {
    const expiresAt = await renewSessionForProxy(token);
    if (expiresAt !== null) {
      response.cookies.set({ name, value: token, ...sessionCookieOptions(expiresAt) });
    }
  } catch (error) {
    // Sem o token no log: só o erro (o logger redige o resto).
    logger.warn({ err: error }, 'Não foi possível renovar a sessão no proxy');
  }
}

export const config = {
  matcher: [
    {
      // Tudo menos os arquivos versionados do build (servidos com cache longo)
      // e o envio de mídia: o proxy guarda em memória o corpo de toda
      // requisição que passa por ele (até `proxyClientMaxBodySize`, 3 MB) e
      // corta o resto em silêncio; o envio (até 100 MB) vai em stream direto
      // para o disco (src/app/api/midia/enviar/route.ts). Sem o proxy, essa
      // resposta (JSON) fica sem os cabeçalhos de segurança das páginas.
      // Valor literal: o Next lê o matcher por análise estática no build.
      source: '/((?!_next/static|_next/image|api/midia/enviar).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
