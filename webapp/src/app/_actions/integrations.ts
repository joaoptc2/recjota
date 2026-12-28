'use server';

import { refresh } from 'next/cache';
import {
  disconnectInstagramAction,
  loadPublishLogsAction,
} from '@/server/modules/instagram/form-actions';

/**
 * Server Actions das telas de integrações (página do cliente e Saúde das integrações):
 * repassam para `src/server/modules/instagram/form-actions.ts`. Desconectar atualiza a tela
 * no sucesso (`refresh()`); o histórico só lê.
 */

export async function desconectarInstagram(accountUlid: string) {
  const result = await disconnectInstagramAction(accountUlid);
  if (result.ok) {
    refresh();
  }
  return result;
}

export async function historicoPublicacao(accountUlid: string) {
  return loadPublishLogsAction(accountUlid);
}
