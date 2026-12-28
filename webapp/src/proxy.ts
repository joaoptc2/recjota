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
  isPublicTokenPath,
  publicTokenHeaders,
  STATIC_SECURITY_HEADERS,
} from '@/server/lib/security-headers';
import { isSiteHost, siteRedirectUrl } from '@/server/lib/site-host';
import { shouldRedirectToFirstAccess } from '@/server/modules/users/first-access-gate';
import { ROUTES } from '@/shared/routes';
import { pathWithoutMalformedEncoding } from '@/shared/rules/malformed-path';
import { siteRequestAction } from '@/shared/rules/site-host';

/**
 * Proxy do Next 16 (antigo middleware.ts; roda no runtime Node.js):
 *
 * 0. Domínio do site (`SITE_HOSTS`, ARQUITETURA §33), decidido antes de tudo (inclusive do
 *    primeiro acesso: num banco vazio a raiz do site ia para `/primeiro-acesso` no domínio
 *    errado). Ali só a raiz (reescrita para `/site`) e os arquivos de
 *    `SITE_ASSET_PATHS` respondem; `/site` vai (308) para `/`, e todo o resto vai (308, com
 *    `Cache-Control: no-store`) para o mesmo caminho no `APP_URL`. Nenhuma resposta ali
 *    renova a sessão nem grava cookie: o cookie de sessão não tem `domain` e ficaria preso ao
 *    domínio do site.
 * 1. Enquanto não existe nenhum usuário, toda página vai para
 *    `/primeiro-acesso` (AUTH-105). API, arquivos estáticos e o próprio
 *    fluxo passam.
 * 2. CSP com nonce novo a cada requisição (docs/ARQUITETURA.md, seção 10):
 *    o nonce vai no cabeçalho da requisição (o Next o aplica nos próprios
 *    scripts e o layout raiz o põe no script de tema) e na resposta.
 * 3. Cabeçalhos de segurança do Laravel em toda resposta do matcher, inclusive o
 *    redirecionamento do item 1 e o 404 de URL inexistente; HSTS só em HTTPS. Nas páginas de
 *    token (`PUBLIC_TOKEN_PREFIXES`: `/galeria/…`; ESPEC-FASES-2-4, A.4), por cima deles,
 *    `publicTokenHeaders()` (`Referrer-Policy: no-referrer`, `X-Robots-Tag` e
 *    `X-Frame-Options: DENY`) e `frame-ancestors 'none'` na CSP — também no 308 do domínio do
 *    site e no redirecionamento do primeiro acesso, que levam o token no caminho. Sem
 *    `Cache-Control` ali (a mídia da galeria sai `private, max-age=600`), e a sessão da agência
 *    não é renovada nessas respostas (item 4).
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
 *    dependeriam da ordem. Falha do banco aqui não derruba a requisição. As
 *    páginas e arquivos de token (`/galeria/…`) também ficam de fora: quem abre é
 *    um visitante sem conta, e a resposta não deve levar o cookie da agência.
 *
 * 5. Percent-encoding inválido (C16, achado C15-04): um trecho do caminho que não decodifica
 *    (`/orcamento/%E0%A4%A`) dava 500 sem página no Next. O proxy responde 307 para o mesmo
 *    caminho com o trecho trocado por `_invalido` (`pathWithoutMalformedEncoding`), com os
 *    cabeçalhos do item 3, `Cache-Control: no-store` e sem renovar a sessão; lá a rota responde
 *    como a um token inexistente (404 com a página certa; `/verificar`, 200 "Documento não
 *    encontrado"). Redireciona em vez de reescrever: numa reescrita a rota dinâmica ainda casa
 *    os parâmetros com a URL original (`handleRewrites` do Next 16) e o 500 voltava.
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
  const publicToken = isPublicTokenPath(pathname);
  const csp = buildContentSecurityPolicy({
    nonce,
    https,
    development: process.env.NODE_ENV === 'development',
    ...(publicToken ? { frameAncestors: "'none'" as const } : {}),
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);
  // Caminho pedido, para o login voltar a ele (URL pretendida, AUTH-011).
  requestHeaders.set(REQUEST_PATH_HEADER, `${pathname}${request.nextUrl.search}`);

  // Domínio do site (SITE_HOSTS) antes do primeiro acesso e sem tocar na sessão (item 0).
  if (isSiteHost(request.headers.get('host'))) {
    return siteHostResponse(request, requestHeaders, csp, https, publicToken);
  }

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
    return withSecurityHeaders(NextResponse.redirect(target, 302), csp, https, publicToken);
  }

  // Percent-encoding inválido no caminho (item 5): 307 para o caminho com um token que não existe.
  const malformedFixed = pathWithoutMalformedEncoding(pathname);
  if (malformedFixed !== null) {
    const target = request.nextUrl.clone();
    target.pathname = malformedFixed;
    return withNoStore(
      withSecurityHeaders(NextResponse.redirect(target, 307), csp, https, publicToken),
    );
  }

  const response = withSecurityHeaders(
    NextResponse.next({ request: { headers: requestHeaders } }),
    csp,
    https,
    publicToken,
  );
  await renewSessionCookie(request, response);
  return response;
}

/**
 * Resposta no domínio do site (item 0), pela tabela de `siteRequestAction`. O 308 preserva o
 * método e o corpo (o envio de um formulário segue para o `APP_URL`) e sai com
 * `Cache-Control: no-store`, para uma mudança de `SITE_HOSTS` valer na hora. O destino de
 * `/site` é montado a partir do `nextUrl` (a origem do próprio servidor), que o Next devolve
 * como `Location: /` relativo: o navegador fica no domínio em que estava.
 */
function siteHostResponse(
  request: NextRequest,
  requestHeaders: Headers,
  csp: string,
  https: boolean,
  publicToken: boolean,
): NextResponse {
  const { pathname, search } = request.nextUrl;
  switch (siteRequestAction(pathname)) {
    case 'home': {
      const target = request.nextUrl.clone();
      target.pathname = ROUTES.site;
      return withSecurityHeaders(
        NextResponse.rewrite(target, { request: { headers: requestHeaders } }),
        csp,
        https,
        publicToken,
      );
    }
    case 'asset':
      return withSecurityHeaders(
        NextResponse.next({ request: { headers: requestHeaders } }),
        csp,
        https,
        publicToken,
      );
    case 'canonical-home': {
      const target = request.nextUrl.clone();
      target.pathname = ROUTES.home;
      return withNoStore(
        withSecurityHeaders(NextResponse.redirect(target, 308), csp, https, publicToken),
      );
    }
    case 'redirect':
      return withNoStore(
        withSecurityHeaders(
          NextResponse.redirect(siteRedirectUrl(pathname, search), 308),
          csp,
          https,
          publicToken,
        ),
      );
  }
}

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

/**
 * CSP, cabeçalhos fixos e (em HTTPS) HSTS. Gravados aqui, valem para toda resposta do matcher:
 * o Next só acrescenta um cabeçalho do route handler que o proxy ainda não gravou, então uma
 * CSP própria da rota não substitui esta (ARQUITETURA §10, CLIENTES-081).
 */
function withSecurityHeaders(
  response: NextResponse,
  csp: string,
  https: boolean,
  publicToken: boolean,
): NextResponse {
  response.headers.set('Content-Security-Policy', csp);
  for (const [name, value] of Object.entries(STATIC_SECURITY_HEADERS)) {
    response.headers.set(name, value);
  }
  // Página de token (a `csp` já veio com `frame-ancestors 'none'`): por cima dos fixos.
  if (publicToken) {
    for (const [name, value] of Object.entries(publicTokenHeaders())) {
      response.headers.set(name, value);
    }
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
  if (!isPagePath(request.nextUrl.pathname) || isPublicTokenPath(request.nextUrl.pathname)) {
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
      // para o disco (src/app/api/midia/enviar/route.ts). O mesmo vale para o
      // envio de anexos (Fase 3, C3: até 10 MB, src/app/api/anexos/enviar/route.ts).
      // Sem o proxy, essas respostas (JSON) ficam sem os cabeçalhos de
      // segurança das páginas.
      // Valor literal: o Next lê o matcher por análise estática no build.
      source: '/((?!_next/static|_next/image|api/midia/enviar|api/anexos/enviar).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
