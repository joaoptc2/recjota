import { redirect } from 'next/navigation';
import { getSessionState } from '@/server/auth/current-user';
import { homeFor, loginUrl, ROUTES } from '@/shared/routes';

/**
 * `/` (TELAS-001, AUTH-009): visitante → /entrar; agência → /painel;
 * cliente → /portal; conta desativada com sessão aberta → /entrar com o aviso.
 */
export default async function HomePage(): Promise<never> {
  const state = await getSessionState();
  if (state.status === 'active') {
    redirect(homeFor(state.user.type));
  }
  redirect(state.status === 'deactivated' ? loginUrl(null, 'desativada') : ROUTES.login);
}
