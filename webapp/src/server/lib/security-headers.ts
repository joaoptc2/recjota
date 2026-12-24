import 'server-only';
import { isPublicTokenPath, PUBLIC_TOKEN_PREFIXES } from '@/shared/public-links';

/**
 * Cabeçalhos de segurança (docs/ARQUITETURA.md, seção 10; AUTH-097/098,
 * TELAS-206). Iguais aos do `SecurityHeaders` do Laravel, com uma troca: em
 * `script-src` sai `'unsafe-inline' 'unsafe-eval'` (exigência do Livewire) e
 * entra nonce por requisição + `'strict-dynamic'`. Os hosts do Google Picker
 * continuam listados para navegadores sem CSP 3.
 *
 * `style-src` mantém `'unsafe-inline'`: React grava `style="…"` no HTML do
 * servidor (cor do cliente no portal) e o Radix injeta `<style>` para travar a
 * rolagem do diálogo; atributo de estilo não aceita nonce. Injeção de CSS é
 * risco bem menor que de script, que segue bloqueada.
 */

export const CSP_DIRECTIVES = Object.freeze({
  'default-src': ["'self'"],
  'base-uri': ["'self'"],
  'object-src': ["'none'"],
  'frame-ancestors': ["'self'"],
  'script-src': ["'self'", 'https://apis.google.com', 'https://accounts.google.com'],
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:', 'blob:', 'https:'],
  'font-src': ["'self'", 'data:'],
  'connect-src': [
    "'self'",
    'https://apis.google.com',
    'https://www.googleapis.com',
    'https://accounts.google.com',
    'https://docs.google.com',
  ],
  'frame-src': [
    "'self'",
    'https://docs.google.com',
    'https://accounts.google.com',
    'https://content.googleapis.com',
    'https://apis.google.com',
  ],
  // Service worker do PWA e manifesto: só do próprio site.
  'worker-src': ["'self'"],
  'manifest-src': ["'self'"],
  'form-action': [
    "'self'",
    'https://accounts.google.com',
    'https://login.microsoftonline.com',
    'https://www.instagram.com',
    'https://api.instagram.com',
  ],
} satisfies Record<string, string[]>);

export interface CspOptions {
  nonce: string;
  /** HTTPS: acrescenta `upgrade-insecure-requests` (em HTTP quebraria o site local). */
  https: boolean;
  /** Desenvolvimento: o React usa `eval` para reconstruir pilhas de erro. */
  development?: boolean;
  /**
   * Quem pode pôr a página num `<iframe>` (`frame-ancestors`). Padrão: `'self'` (o do Laravel);
   * as páginas de token (`PUBLIC_TOKEN_PREFIXES`) usam `'none'` (ESPEC-FASES-2-4, A.4).
   */
  frameAncestors?: "'self'" | "'none'";
}

export function buildContentSecurityPolicy({
  nonce,
  https,
  development = false,
  frameAncestors,
}: CspOptions): string {
  const directives: string[] = [];
  for (const [name, sources] of Object.entries(CSP_DIRECTIVES)) {
    const values =
      name === 'script-src'
        ? [
            sources[0],
            `'nonce-${nonce}'`,
            "'strict-dynamic'",
            ...(development ? ["'unsafe-eval'"] : []),
            ...sources.slice(1),
          ]
        : name === 'frame-ancestors' && frameAncestors !== undefined
          ? [frameAncestors]
          : sources;
    directives.push(`${name} ${values.join(' ')}`);
  }
  if (https) {
    directives.push('upgrade-insecure-requests');
  }
  return directives.join('; ');
}

/**
 * Cabeçalhos fixos de toda resposta que passa pelo `proxy.ts` (ARQUITETURA §10, "Cabeçalhos do
 * proxy"). Quando o proxy roda, os dele vencem: o Next só acrescenta um cabeçalho do route handler
 * que o proxy ainda não gravou. Onde o proxy não passa — o `api/midia/enviar` (fora do matcher) e
 * as requisições com `next-router-prefetch` ou `purpose: prefetch`, que o matcher pula e que
 * qualquer cliente pode mandar —, valem os do próprio route handler: vários (downloads, entrega de
 * mídia, respostas JSON da API) repetem o `X-Content-Type-Options: nosniff`, e a página avulsa
 * (`standalone-page.ts`) leva CSP `default-src 'none'`, `nosniff` e `no-referrer` (revisão E3).
 */
export const STATIC_SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Permitted-Cross-Domain-Policies': 'none',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
});

export const HSTS_HEADER = 'max-age=31536000; includeSubDomains';

/**
 * Páginas abertas sem conta por um link com token (`/galeria/<token>`; as Fases 3 e 4 acrescentam
 * `/orcamento/`, `/contrato/`, `/verificar/` e `/pagar/`; ESPEC-FASES-2-4, A.4). O proxy aplica
 * `publicTokenHeaders()` nesses caminhos (o cabeçalho do proxy vence o do route handler).
 */
export { isPublicTokenPath, PUBLIC_TOKEN_PREFIXES };

const PUBLIC_TOKEN_HEADERS = Object.freeze({
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'X-Frame-Options': 'DENY',
});

/**
 * Cabeçalhos das páginas de token, por cima dos fixos: o token na URL não vaza pelo `Referer`
 * (`no-referrer`), o buscador não indexa nem guarda cópia (`X-Robots-Tag`, que só funciona se ele
 * puder abrir a página: o `robots.txt` não bloqueia) e nenhum site põe a página num `<iframe>`
 * (`X-Frame-Options: DENY`, com o `frame-ancestors 'none'` da CSP). Sem `Cache-Control` aqui: as
 * páginas dinâmicas já saem `no-store` e a mídia da galeria precisa de `private, max-age=600`.
 */
export function publicTokenHeaders(): Readonly<Record<string, string>> {
  return PUBLIC_TOKEN_HEADERS;
}

/** Nonce de 128 bits em base64 (novo a cada requisição). */
export function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('base64');
}

/**
 * A requisição chegou por HTTPS? Atrás do Caddy o Next recebe HTTP; vale o
 * `X-Forwarded-Proto` que o Caddy grava.
 */
export function isHttpsRequest(protocol: string, forwardedProto: string | null): boolean {
  const proto = forwardedProto?.split(',')[0]?.trim().toLowerCase();
  if (proto !== undefined && proto !== '') {
    return proto === 'https';
  }
  return protocol === 'https:';
}
