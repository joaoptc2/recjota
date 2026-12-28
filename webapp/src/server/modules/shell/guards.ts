import 'server-only';
import { cache } from 'react';
import { requireAgency, requireClientUser } from '@/server/auth/current-user';
import { buildRequestContext, type RequestContext } from '@/server/authz/context';
import { currentRequestPath } from '@/server/lib/request-path';

/**
 * Guardas das áreas logadas, para layouts e páginas (memoizados por
 * requisição): visitante → /entrar guardando a URL pretendida; usuário do
 * cliente no painel → /portal; usuário da agência no portal → /painel
 * (AUTH-011, AUTH-088, AUTH-089). Devolvem o `RequestContext`.
 */
export const requireAgencyContext = cache(async (): Promise<RequestContext> => {
  const user = await requireAgency({ returnTo: await currentRequestPath() });
  return buildRequestContext(user);
});

export const requireClientContext = cache(async (): Promise<RequestContext> => {
  const user = await requireClientUser({ returnTo: await currentRequestPath() });
  return buildRequestContext(user);
});
