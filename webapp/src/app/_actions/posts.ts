'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import type { ActionResult } from '@/server/lib/action-result';
import {
  autosaveAction,
  markPublishedAction,
  saveDraftAction,
} from '@/server/modules/posts/form-actions';
import type { ComposerSaveData } from '@/shared/posts-view';

/**
 * Server Actions do composer: só repassam para
 * `src/server/modules/posts/form-actions.ts` (casos de uso). O "Salvar
 * rascunho" redireciona para a edição do post com o aviso; o salvamento
 * automático devolve a situação do post para a tela.
 */

export type ComposerFormState = ActionResult<ComposerSaveData> | null;

export async function salvarRascunho(_previous: ComposerFormState, formData: FormData) {
  const result = await saveDraftAction(formData);
  if (result.ok && result.redirectTo) {
    redirect(result.redirectTo);
  }
  return result;
}

export async function autosalvarPost(formData: FormData): Promise<ActionResult<ComposerSaveData>> {
  return autosaveAction(formData);
}

export type MarkPublishedFormState = ActionResult | null;

/**
 * "Marcar como publicado" da página do post (Fase 1; ARQUITETURA §34). No sucesso a tela é
 * atualizada (`refresh()`): a seção sai e o post mostra "Publicado em … · Ver no Instagram"; o
 * aviso do sucesso o formulário entrega ao alerta do topo pelo `onResult` (ele desmonta junto).
 */
export async function marcarComoPublicado(
  _previous: MarkPublishedFormState,
  formData: FormData,
): Promise<ActionResult> {
  const result = await markPublishedAction(formData);
  if (result.ok) {
    refresh();
  }
  return result;
}
