'use server';

import { refresh } from 'next/cache';
import type { ActionResult } from '@/server/lib/action-result';
import { saveAgencyBrandingAction } from '@/server/modules/settings/form-actions';

/**
 * "Salvar dados da agência": repassa para o caso de uso e atualiza a tela —
 * o nome novo já aparece no cabeçalho na resposta (CLIENTES-043).
 */
export async function salvarBranding(_previous: ActionResult<unknown> | null, formData: FormData) {
  const result = await saveAgencyBrandingAction(formData);
  if (result.ok) {
    refresh();
  }
  return result;
}
