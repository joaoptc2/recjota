'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/server/lib/action-result';
import {
  createClientAction,
  removeClientLogoAction,
  saveClientSettingsAction,
  updateClientAction,
} from '@/server/modules/clients/form-actions';
import { CLIENT_ROUTES } from '@/shared/panel-notices';

/**
 * Server Actions do módulo de clientes: só repassam para
 * `src/server/modules/clients/form-actions.ts` (casos de uso) e, no sucesso,
 * redirecionam ou atualizam a tela (`refresh()`). O envio da logo não é
 * Server Action: vai para `POST /api/clientes/<ulid>/logo` (corpo maior que
 * o limite de 1 MB das Server Actions).
 */

export type FormState = ActionResult | null;

export async function cadastrarCliente(_previous: FormState, formData: FormData) {
  const result = await createClientAction(formData);
  if (result.ok) {
    redirect(result.redirectTo ?? CLIENT_ROUTES.list);
  }
  return result;
}

export async function salvarCliente(clientUlid: string, _previous: FormState, formData: FormData) {
  const result = await updateClientAction(clientUlid, formData);
  if (result.ok) {
    refresh();
  }
  return result;
}

export async function salvarConfiguracaoCliente(
  clientUlid: string,
  _previous: FormState,
  formData: FormData,
) {
  const result = await saveClientSettingsAction(clientUlid, formData);
  if (result.ok) {
    refresh();
  }
  return result;
}

export async function removerLogoCliente(clientUlid: string) {
  const result = await removeClientLogoAction(clientUlid);
  if (result.ok) {
    refresh();
  }
  return result;
}
