'use server';

import type { ActionResult } from '@/server/lib/action-result';
import {
  commentOnItemAction,
  enterGalleryAction,
  registerOpenAction,
  requestZipAction,
  setSelectedAction,
  setSuggestedAction,
  submitSelectionAction,
} from '@/server/modules/galleries/link-actions';

/**
 * Server Actions do link público da galeria (`/galeria/[token]`): só repassam para
 * `src/server/modules/galleries/link-actions.ts`. A página faz o `.bind(null, token)` (como
 * `decidirPorLink`); o token nunca volta no retorno. `entrarNaGaleria` é a única que grava o
 * cookie `rjg_<pessoa>` (F.8.3).
 */

type State<T = undefined> = ActionResult<T> | null;

export async function entrarNaGaleria(
  token: string,
  _previous: State<{ entered: boolean }>,
  formData: FormData,
) {
  return enterGalleryAction(token, formData);
}

export async function marcarFoto(token: string, _previous: State<unknown>, formData: FormData) {
  return setSelectedAction({ kind: 'link', token }, formData);
}

export async function sugerirFoto(token: string, _previous: State, formData: FormData) {
  return setSuggestedAction({ kind: 'link', token }, formData);
}

export async function pedirAjuste(token: string, _previous: State, formData: FormData) {
  return commentOnItemAction({ kind: 'link', token }, formData);
}

export async function enviarEscolha(token: string, _previous: State<unknown>, formData: FormData) {
  return submitSelectionAction({ kind: 'link', token }, formData);
}

export async function baixarTodas(token: string) {
  return requestZipAction({ kind: 'link', token });
}

export async function registrarAbertura(token: string) {
  return registerOpenAction(token);
}
