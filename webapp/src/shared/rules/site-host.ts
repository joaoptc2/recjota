import { ROUTES } from '../routes';

/**
 * Domínio do site (`SITE_HOSTS`, ARQUITETURA §33): regras puras, usadas pelo proxy
 * (`src/proxy.ts`, via `src/server/lib/site-host.ts`) e pelos testes.
 *
 * Nos domínios do site o app serve só a página inicial e os arquivos que ela pede; todo o
 * resto vai (308) para o mesmo caminho no `APP_URL`. Assim ninguém entra pelo
 * `recjota.com.br/entrar` e fica com o cookie de sessão (que não tem `domain`) preso ao
 * domínio errado.
 */

/**
 * Lista de domínios do site, com **a mesma regra** do `docker/caddy-start.sh` (que monta a
 * lista do Caddy a partir da mesma variável): letras de A a Z viram minúsculas, e qualquer
 * caractere fora de `[a-z0-9.-]` separa (vírgula, espaço, ponto e vírgula, aspas, chaves);
 * sem itens vazios e sem repetir. Só o ASCII vira minúsculo, como o `tr 'A-Z' 'a-z'` do
 * script: um "K" de Kelvin (U+212A) separa nos dois, em vez de virar "k" só no app.
 */
export function parseSiteHosts(raw: string): ReadonlySet<string> {
  return new Set(
    raw
      .replace(/[A-Z]/g, (letter) => letter.toLowerCase())
      .split(/[^a-z0-9.-]+/)
      .filter((host) => host !== ''),
  );
}

/**
 * Arquivos que respondem no próprio domínio do site. O layout raiz registra o service worker
 * (`/sw.js`) e liga o manifesto e os ícones em toda página, inclusive na inicial; o buscador
 * pede `/robots.txt` e `/sitemap.xml`, e o navegador, `/favicon.ico`. `/_next/static` e
 * `/_next/image` nem passam pelo proxy (matcher de `src/proxy.ts`).
 */
export const SITE_ASSET_PATHS: readonly string[] = Object.freeze([
  '/robots.txt',
  '/sitemap.xml',
  '/manifest.webmanifest',
  '/sw.js',
  '/favicon.ico',
]);

/** Pastas de arquivos que respondem no domínio do site (os ícones do PWA, `public/icons`). */
export const SITE_ASSET_PREFIXES: readonly string[] = Object.freeze(['/icons/']);

/**
 * O que o proxy faz com uma requisição no domínio do site:
 * - `home`: a raiz, reescrita para a página inicial (`/site`);
 * - `canonical-home`: o próprio `/site`, 308 para `/` no mesmo domínio (um endereço só);
 * - `asset`: arquivo da lista acima, servido ali mesmo;
 * - `redirect`: todo o resto (`/entrar`, `/painel`, `/portal`, `/aprovar/…`, `/galeria/…`,
 *   `/api/…`, `/m/…`), 308 para o mesmo caminho (com a query) no `APP_URL`.
 */
export type SiteRequestAction = 'home' | 'canonical-home' | 'asset' | 'redirect';

export function siteRequestAction(pathname: string): SiteRequestAction {
  if (pathname === ROUTES.home) {
    return 'home';
  }
  if (pathname === ROUTES.site) {
    return 'canonical-home';
  }
  if (
    SITE_ASSET_PATHS.includes(pathname) ||
    SITE_ASSET_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  ) {
    return 'asset';
  }
  return 'redirect';
}
