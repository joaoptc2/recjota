import 'server-only';
import { getEnv } from './env';
import { ForbiddenError } from './errors';

/**
 * Proteção CSRF dos Route Handlers que mudam estado e usam o cookie de
 * sessão (upload de mídia, assinatura de push, ações de mídia...). As Server
 * Actions já têm a checagem de Origin do próprio Next; os route handlers não.
 * O cookie SameSite=Lax não basta: um subdomínio irmão é "mesmo site" e o
 * navegador manda o cookie. **Uso obrigatório** em todo route handler
 * POST/PUT/PATCH/DELETE com cookie:
 *
 *   export async function POST(request: Request) {
 *     assertSameOrigin(request);
 *     ...
 *   }
 *
 * Webhooks autenticados por HMAC (Instagram) e callbacks OAuth (GET) ficam
 * de fora.
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const CROSS_ORIGIN_MESSAGE =
  'Esta ação foi recusada porque não veio de uma página do próprio sistema. Recarregue a página e tente de novo.';

/**
 * `true` quando a requisição veio da origem de APP_URL: pelo cabeçalho
 * `Origin` ou, na falta dele, por `Sec-Fetch-Site: same-origin`. Sem nenhum
 * dos dois (cliente antigo ou fora do navegador), recusa.
 */
export function isSameOrigin(request: Request, appUrl: string = getEnv().APP_URL): boolean {
  const expected = new URL(appUrl).origin;
  const origin = request.headers.get('origin');
  if (origin !== null) {
    return origin === expected;
  }
  return request.headers.get('sec-fetch-site') === 'same-origin';
}

/** Lança `ForbiddenError` (403) se um método que muda estado vier de outra origem. */
export function assertSameOrigin(request: Request, appUrl?: string): void {
  if (SAFE_METHODS.has(request.method.toUpperCase())) {
    return;
  }
  if (!isSameOrigin(request, appUrl)) {
    throw new ForbiddenError(CROSS_ORIGIN_MESSAGE, { details: { reason: 'cross_origin' } });
  }
}
