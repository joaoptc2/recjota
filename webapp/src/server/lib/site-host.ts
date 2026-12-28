import 'server-only';
import { parseSiteHosts } from '@/shared/rules/site-host';
import { getEnv } from './env';

/**
 * Domínios que servem a página inicial pública na raiz (`SITE_HOSTS`, separados por vírgula
 * ou espaço, ex.: `recjota.com.br,www.recjota.com.br`), com a mesma regra do
 * `docker/caddy-start.sh` (`parseSiteHosts`). Vazio: nenhum (o `/` segue o fluxo do painel:
 * login ou tela inicial do usuário). ARQUITETURA §33.
 */
export function siteHosts(raw: string = getEnv().SITE_HOSTS): ReadonlySet<string> {
  return parseSiteHosts(raw);
}

/** Host (sem porta, em minúsculas) do `APP_URL`: o domínio do painel. */
export function appHost(appUrl: string = getEnv().APP_URL): string {
  return new URL(appUrl).hostname.toLowerCase();
}

/**
 * O `Host` da requisição (sem porta) é um domínio do site? Nunca o do `APP_URL`, mesmo que
 * alguém o ponha em `SITE_HOSTS`: ali o 308 para o `APP_URL` voltaria para o mesmo endereço
 * (laço). O script do Caddy também tira o `APP_DOMAIN` da lista.
 */
export function isSiteHost(
  hostHeader: string | null,
  hosts: ReadonlySet<string> = siteHosts(),
  app: string = appHost(),
): boolean {
  if (hostHeader === null || hosts.size === 0) {
    return false;
  }
  const host = hostHeader.trim().toLowerCase().replace(/:\d+$/, '');
  return host !== app && hosts.has(host);
}

/**
 * Destino do 308 de uma requisição no domínio do site: o mesmo caminho e a mesma query no
 * `APP_URL`. Monta trocando o caminho de uma cópia do `APP_URL` (e não com
 * `new URL(caminho, APP_URL)`): um caminho que comece por `//` seria lido como outro host.
 */
export function siteRedirectUrl(
  pathname: string,
  search: string,
  appUrl: string = getEnv().APP_URL,
): URL {
  const target = new URL(appUrl);
  target.pathname = pathname;
  target.search = search;
  target.hash = '';
  return target;
}

/**
 * Para as rotas fora do matcher do `src/proxy.ts` (hoje o envio de mídia, que vai em stream para
 * o disco): no domínio do site, o mesmo 308 do proxy para o caminho e a query no `APP_URL`, com
 * `Cache-Control: no-store` e sem ler o corpo; fora dele, `null` (a rota segue). Revisão
 * adversarial da Fase 2, G13-08 (ARQUITETURA §33).
 */
export function siteHostRedirect(request: Request): Response | null {
  if (!isSiteHost(request.headers.get('host'))) {
    return null;
  }
  const url = new URL(request.url);
  return new Response(null, {
    status: 308,
    headers: {
      Location: siteRedirectUrl(url.pathname, url.search).toString(),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
