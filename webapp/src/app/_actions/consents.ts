'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/server/lib/action-result';
import {
  acknowledgeTakedownAction,
  type CreatedConsentData,
  createConsentAction,
  deleteConsentAction,
  linkConsentMediaAction,
  revokeConsentAction,
  setPatientPresenceAction,
  unlinkConsentMediaAction,
  updateConsentAction,
} from '@/server/modules/consents/form-actions';

/**
 * Server Actions das autorizações de imagem (ESPEC-FASE-5, C.5; trilha C1): só repassam para
 * `src/server/modules/consents/form-actions.ts` (casos de uso). "Cadastrar autorização" devolve onde
 * enviar o termo (o navegador envia o arquivo e vai para o detalhe); os botões atualizam a tela
 * (`refresh()`), também quando a recusa é por o termo ter mudado (409) ou sumido (404).
 */

export type ConsentCreateState = ActionResult<CreatedConsentData> | null;
export type ConsentFormState = ActionResult | null;

function refreshAfter<T>(result: ActionResult<T>): ActionResult<T> {
  if (result.ok || result.status === 404 || result.status === 409) {
    refresh();
  }
  return result;
}

export async function cadastrarAutorizacao(
  _previous: ConsentCreateState,
  formData: FormData,
): Promise<ConsentCreateState> {
  return createConsentAction(formData);
}

export async function salvarAutorizacao(
  _previous: ConsentFormState,
  formData: FormData,
): Promise<ConsentFormState> {
  return refreshAfter(await updateConsentAction(formData));
}

export async function excluirAutorizacao(
  _previous: ConsentFormState,
  formData: FormData,
): Promise<ConsentFormState> {
  const result = await deleteConsentAction(formData);
  if (result.ok && result.redirectTo !== undefined) {
    redirect(result.redirectTo);
  }
  return result;
}

export async function revogarAutorizacao(
  consentUlid: string,
  note: string | null,
): Promise<ActionResult> {
  return refreshAfter(await revokeConsentAction(consentUlid, note));
}

export async function ligarMidiasAutorizacao(
  consentUlid: string,
  mediaUlids: string[],
): Promise<ActionResult> {
  return refreshAfter(await linkConsentMediaAction(consentUlid, mediaUlids));
}

export async function desligarMidiaAutorizacao(
  consentUlid: string,
  mediaUlid: string,
): Promise<ActionResult> {
  return refreshAfter(await unlinkConsentMediaAction(consentUlid, mediaUlid));
}

export async function registrarRetirada(
  consentUlid: string,
  postUlid: string,
  note: string | null,
): Promise<ActionResult> {
  return refreshAfter(await acknowledgeTakedownAction(consentUlid, postUlid, note));
}

export async function marcarPacienteNaMidia(input: {
  mediaUlid: string;
  presence: string;
  expectedPresence: string;
  origin?: string;
}): Promise<ActionResult<{ presence: string }>> {
  return refreshAfter(await setPatientPresenceAction(input));
}
