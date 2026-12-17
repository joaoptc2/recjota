'use server';

import { redirect } from 'next/navigation';
import type { ActionResult } from '@/server/lib/action-result';
import { autosaveAction, saveDraftAction } from '@/server/modules/posts/form-actions';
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
