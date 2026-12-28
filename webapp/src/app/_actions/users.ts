'use server';

import { refresh } from 'next/cache';
import type { ActionResult } from '@/server/lib/action-result';
import {
  changeUserRoleAction,
  inviteUserAction,
  linkUserToClientAction,
  resendInvitationAction,
  revokeInvitationAction,
  setUserModulesAction,
  toggleUserActiveAction,
  unlinkUserFromClientAction,
} from '@/server/modules/users/form-actions';

/**
 * Server Actions de usuários e convites (Configurações e página do
 * cliente): repassam para `src/server/modules/users/form-actions.ts` e, no
 * sucesso, atualizam a tela (`refresh()`).
 */

async function withRefresh<T extends ActionResult<unknown>>(work: Promise<T>): Promise<T> {
  const result = await work;
  if (result.ok) {
    refresh();
  }
  return result;
}

/** Convite da página do cliente (o cliente vem no formulário). */
export async function convidar(
  _previous: ActionResult<{ role: string }> | null,
  formData: FormData,
) {
  return withRefresh(inviteUserAction(formData));
}

/** Convite de Configurações: só papéis da equipe da agência (AUTH-117). */
export async function convidarEquipe(
  _previous: ActionResult<{ role: string }> | null,
  formData: FormData,
) {
  return withRefresh(inviteUserAction(formData, { scope: 'agency' }));
}

export async function cancelarConvite(invitationUlid: string) {
  return withRefresh(revokeInvitationAction(invitationUlid));
}

export async function reenviarConvite(invitationUlid: string) {
  return withRefresh(resendInvitationAction(invitationUlid));
}

/** "Desativar" (`active` falso) ou "Ativar" (verdadeiro): o estado pretendido, não "inverter". */
export async function alternarUsuario(userUlid: string, active: boolean) {
  return withRefresh(toggleUserActiveAction(userUlid, active));
}

export async function mudarPapel(
  userUlid: string,
  _previous: ActionResult<{ reviewHref: string | null }> | null,
  formData: FormData,
) {
  return withRefresh(changeUserRoleAction(userUlid, formData));
}

/** "Salvar módulos" na página "Acesso de {nome}" (ESPEC-FASE-5, P.5). */
export async function salvarModulos(
  userUlid: string,
  _previous: ActionResult | null,
  formData: FormData,
) {
  return withRefresh(setUserModulesAction(userUlid, formData));
}

export async function darAcesso(
  clientUlid: string,
  _previous: ActionResult | null,
  formData: FormData,
) {
  return withRefresh(linkUserToClientAction(clientUlid, formData));
}

export async function removerAcesso(clientUlid: string, userUlid: string) {
  return withRefresh(unlinkUserFromClientAction(clientUlid, userUlid));
}
