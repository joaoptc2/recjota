import 'server-only';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { homeFor, loginUrl, ROUTES } from '@/shared/routes';
import type { AuthUser } from './auth-user';
import {
  clearSessionCookie,
  readSessionToken,
  type SessionValidation,
  setSessionCookie,
  validateSessionToken,
} from './session';

/**
 * Usuário da requisição atual, para páginas, layouts, Server Actions e
 * Route Handlers. A validação da sessão roda uma vez por requisição (React
 * `cache`) e cada guarda redireciona como os middlewares do Laravel:
 *
 * - `requireUser()`        visitante → /entrar (guardando a URL pretendida);
 *                          conta desativada → /entrar com o aviso (AUTH-012);
 * - `requireAgency()`      usuário do cliente → /portal (AUTH-088);
 * - `requireClientUser()`  usuário da agência → /painel (AUTH-089);
 * - `redirectIfAuthenticated()` telas de visitante: logado → sua área (AUTH-010).
 */

export const getSessionState = cache(async (): Promise<SessionValidation> => {
  const token = await readSessionToken();
  if (token === null) {
    return { status: 'none' };
  }
  const result = await validateSessionToken(token);
  if (result.status === 'active') {
    if (result.renewed) {
      // Renova o cookie junto com o banco; em Server Component o Next não
      // deixa gravar cookie e a renovação fica para a próxima ação.
      await setSessionCookie(token, result.session.expiresAt, { throwIfReadOnly: false });
    }
  } else {
    await clearSessionCookie();
  }
  return result;
});

/** Usuário logado (ativo) ou `null`. */
export async function getCurrentUser(): Promise<AuthUser | null> {
  const state = await getSessionState();
  return state.status === 'active' ? state.user : null;
}

export interface GuardOptions {
  /** Caminho para voltar depois do login (só caminhos relativos do próprio site). */
  returnTo?: string;
}

export async function requireUser(options: GuardOptions = {}): Promise<AuthUser> {
  const state = await getSessionState();
  if (state.status === 'active') {
    return state.user;
  }
  if (state.status === 'deactivated') {
    redirect(loginUrl(null, 'desativada'));
  }
  redirect(loginUrl(options.returnTo));
}

/** Área da agência (`/painel`): usuário do cliente vai para `/portal`. */
export async function requireAgency(options: GuardOptions = {}): Promise<AuthUser> {
  const user = await requireUser(options);
  if (user.type !== 'agency') {
    redirect(ROUTES.clientHome);
  }
  return user;
}

/** Portal do cliente (`/portal`): usuário da agência vai para `/painel`. */
export async function requireClientUser(options: GuardOptions = {}): Promise<AuthUser> {
  const user = await requireUser(options);
  if (user.type !== 'client') {
    redirect(ROUTES.agencyHome);
  }
  return user;
}

/** Telas de visitante (login, convite, redefinição): logado vai para a sua área. */
export async function redirectIfAuthenticated(): Promise<void> {
  const user = await getCurrentUser();
  if (user !== null) {
    redirect(homeFor(user.type));
  }
}
