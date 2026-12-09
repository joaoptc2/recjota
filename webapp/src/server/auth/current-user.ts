import 'server-only';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { homeFor, loginUrl, ROUTES } from '@/shared/routes';
import type { AuthUser } from './auth-user';
import {
  clearSessionCookie,
  readSessionToken,
  type SessionValidation,
  sessionExpiryFrom,
  setSessionCookie,
  touchSession,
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
  const result = await validateSessionToken(token, { touch: false });
  if (result.status !== 'active') {
    await clearSessionCookie();
    return result;
  }
  if (!result.renewalDue) {
    return result;
  }
  // Cookie e banco andam juntos (seção 4.1): primeiro o cookie, com a validade
  // nova; o banco só é renovado se o cookie foi gravado. Num Server Component
  // o Next não deixa gravar cookie — e renovar só o banco deixaria a sessão
  // valendo no servidor (e os avisos chegando ao aparelho, seção 23) depois
  // de o cookie vencer no navegador. As páginas são renovadas pelo
  // `src/proxy.ts`, que grava o cookie na resposta.
  const now = new Date();
  const expiresAt = sessionExpiryFrom(now);
  if (!(await setSessionCookie(token, expiresAt, { throwIfReadOnly: false }))) {
    return result;
  }
  const renewed = await touchSession(result.session.id, now);
  return { ...result, session: renewed ?? result.session, renewed: true, renewalDue: false };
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
