'use server';

import { refresh } from 'next/cache';
import type { ActionResult } from '@/server/lib/action-result';
import {
  createFolderAction,
  deleteFolderAction,
  deleteMediaAction,
  moveMediaAction,
  renameFolderAction,
} from '@/server/modules/media/form-actions';

/**
 * Server Actions da biblioteca: só repassam para
 * `src/server/modules/media/form-actions.ts` (casos de uso) e, no sucesso,
 * atualizam a tela (`refresh()`). O envio de arquivos não é Server Action:
 * vai para `POST /api/midia/enviar` (stream para o disco, até 100 MB).
 */

export type FormState = ActionResult<unknown> | null;

export async function excluirMidias(clientUlid: string, formData: FormData) {
  const result = await deleteMediaAction(clientUlid, formData);
  if (result.ok || (!result.ok && result.status === 207)) {
    refresh();
  }
  return result;
}

export async function moverMidias(clientUlid: string, formData: FormData) {
  const result = await moveMediaAction(clientUlid, formData);
  if (result.ok) {
    refresh();
  }
  return result;
}

export async function criarPasta(
  clientUlid: string,
  parentUlid: string | null,
  _previous: FormState,
  formData: FormData,
) {
  const result = await createFolderAction(clientUlid, parentUlid, formData);
  if (result.ok) {
    refresh();
  }
  return result;
}

export async function renomearPasta(folderUlid: string, _previous: FormState, formData: FormData) {
  const result = await renameFolderAction(folderUlid, formData);
  if (result.ok) {
    refresh();
  }
  return result;
}

export async function excluirPasta(folderUlid: string) {
  return deleteFolderAction(folderUlid);
}
