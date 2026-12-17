import 'server-only';
import { getEnv } from '@/server/lib/env';

/**
 * Hosts das APIs externas (fixos em produção) e a troca pelo servidor falso dos testes.
 *
 * Com `INTEGRATIONS_FAKE_BASE_URL` (só fora de produção e só em loopback: `env.ts` recusa o
 * resto), toda chamada feita **pelo servidor** a um destes hosts vai para
 * `<base>/<host>/<caminho>` — ex.: `http://127.0.0.1:4100/graph.instagram.com/v23.0/me`. O
 * e2e sobe esse servidor (`scripts/e2e-fake-apis.mjs`), que responde com as fixtures de
 * `tests/fixtures`. A tela de autorização do provedor (`www.instagram.com`,
 * `accounts.google.com`, `login.microsoftonline.com`) é aberta pelo navegador e nunca é
 * trocada: o e2e intercepta o redirecionamento com `page.route` (ARQUITETURA, seção 24).
 */
export const INTEGRATION_ORIGINS = Object.freeze({
  instagramGraph: 'https://graph.instagram.com',
  instagramOauth: 'https://api.instagram.com',
  instagramAuthorize: 'https://www.instagram.com',
  googleAccounts: 'https://accounts.google.com',
  googleOauth: 'https://oauth2.googleapis.com',
  googleApis: 'https://www.googleapis.com',
  microsoftLogin: 'https://login.microsoftonline.com',
  microsoftGraph: 'https://graph.microsoft.com',
});

/** Hosts aceitos em produção (para conferência nos testes e na revisão). */
export const PRODUCTION_INTEGRATION_HOSTS: readonly string[] = Object.freeze(
  Object.values(INTEGRATION_ORIGINS).map((origin) => new URL(origin).host),
);

/**
 * Origem efetiva de uma API chamada pelo servidor: a de produção ou, com o servidor falso
 * configurado, `<base>/<host>`.
 */
export function apiOrigin(origin: string): string {
  const fake = getEnv().INTEGRATIONS_FAKE_BASE_URL;
  return fake === undefined ? origin : `${fake}/${new URL(origin).host}`;
}
