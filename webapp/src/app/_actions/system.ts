'use server';

import { refresh } from 'next/cache';
import {
  retryCommercialPdfsAction,
  retryFailedJobAction,
} from '@/server/modules/system/form-actions';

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

/** "Gerar PDF de novo" dos documentos comerciais com falha ou presos (Fase 3, passo C8). */
export async function gerarPdfsComerciaisDeNovo() {
  const result = await retryCommercialPdfsAction();
  if (result.ok) {
    refresh();
  }
  return result;
}
