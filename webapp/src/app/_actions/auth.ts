'use server';

import { redirect } from 'next/navigation';
import type { ActionResult } from '@/server/lib/action-result';
import {
  acceptInvitationAction,
  createFirstOwnerAction,
  loginAction,
  logoutAction,
  requestPasswordResetAction,
  resetPasswordAction,
} from '@/server/modules/users/form-actions';
import { loginWithStatus, ROUTES } from '@/shared/routes';

/**
 * Server Actions das telas de acesso. Só repassam para as funções prontas
 * de `src/server/modules/users/form-actions.ts` (casos de uso do passo F3) e
 * redirecionam no sucesso. O Next confere o Origin de toda Server Action.
 * Assinatura de `useActionState`: `(estadoAnterior, formData)`.
 */

export type FormState = ActionResult | null;

export async function entrar(_previous: FormState, formData: FormData): Promise<FormState> {
  const result = await loginAction(formData);
  if (result.ok) {
    redirect(result.redirectTo ?? ROUTES.home);
  }
  return result;
}

/** "Sair" (assinatura de `useActionState`: o botão volta com aviso se a conexão cair). */
export async function sair(_previous: null, formData?: FormData): Promise<null> {
  await logoutAction(formData);
  redirect(ROUTES.login);
}

export async function pedirRedefinicao(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  return requestPasswordResetAction(formData);
}

export async function redefinirSenha(_previous: FormState, formData: FormData): Promise<FormState> {
  const result = await resetPasswordAction(formData);
  if (result.ok) {
    redirect(loginWithStatus('senha-redefinida'));
  }
  return result;
}

export async function aceitarConvite(
  token: string,
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const result = await acceptInvitationAction(token, formData);
  if (result.ok) {
    redirect(result.redirectTo ?? ROUTES.home);
  }
  return result;
}

export async function criarProprietario(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const result = await createFirstOwnerAction(formData);
  if (result.ok) {
    redirect(result.redirectTo ?? ROUTES.agencyHome);
  }
  return result;
}
