import { type NextRequest, NextResponse } from 'next/server';
import { REQUEST_PATH_HEADER } from '@/server/lib/request-path';
import {
  buildContentSecurityPolicy,
  generateNonce,
  HSTS_HEADER,
  isHttpsRequest,
  STATIC_SECURITY_HEADERS,
} from '@/server/lib/security-headers';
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
 * 3. Cabeçalhos de segurança do Laravel em toda resposta; HSTS só em HTTPS.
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

  if (
    isPagePath(pathname) &&
    pathname !== ROUTES.firstAccess &&
    (await shouldRedirectToFirstAccess())
  ) {
    const target = request.nextUrl.clone();
    target.pathname = ROUTES.firstAccess;
    target.search = '';
    return NextResponse.redirect(target, 302);
  }

  const nonce = generateNonce();
  const https = isHttpsRequest(request.nextUrl.protocol, request.headers.get('x-forwarded-proto'));
  const csp = buildContentSecurityPolicy({
    nonce,
    https,
    development: process.env.NODE_ENV === 'development',
  });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);
  // Caminho pedido, para o login voltar a ele (URL pretendida, AUTH-011).
  requestHeaders.set(REQUEST_PATH_HEADER, `${pathname}${request.nextUrl.search}`);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  for (const [name, value] of Object.entries(STATIC_SECURITY_HEADERS)) {
    response.headers.set(name, value);
  }
  if (https) {
    response.headers.set('Strict-Transport-Security', HSTS_HEADER);
  }
  return response;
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
