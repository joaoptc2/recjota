'use server';

import { refresh } from 'next/cache';
import { retryFailedPostAction } from '@/server/modules/publishing/form-actions';

/**
 * Server Actions do motor de publicação: repassam para
 * `src/server/modules/publishing/form-actions.ts`. "Publicar de novo" atualiza a tela no
 * sucesso (`refresh()`), com a situação nova do post.
 */
export async function publicarDeNovo(postUlid: string) {
  const result = await retryFailedPostAction(postUlid);
  if (result.ok) {
    refresh();
  }
  return result;
}
