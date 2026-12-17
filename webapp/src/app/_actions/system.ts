'use server';

import { refresh } from 'next/cache';
import { retryFailedJobAction } from '@/server/modules/system/form-actions';

/**
 * Server Actions da saúde do sistema (Configurações): repassam para
 * `src/server/modules/system/form-actions.ts` e, no sucesso, atualizam a tela (`refresh()`).
 */

/** "Tentar de novo" num job falhado. */
export async function tentarDeNovo(ref: string) {
  const result = await retryFailedJobAction(ref);
  // 409: o job já saiu da lista (outra pessoa o reenfileirou); a lista relida também o tira.
  if (result.ok || result.status === 409) {
    refresh();
  }
  return result;
}
