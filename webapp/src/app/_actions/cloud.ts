'use server';

import { refresh } from 'next/cache';
import {
  cloudImportStatusAction,
  disconnectCloudAction,
  importCloudFilesAction,
  listCloudFolderAction,
} from '@/server/modules/cloud/form-actions';

/**
 * Server Actions da nuvem (página do cliente e seletor da biblioteca): repassam para
 * `src/server/modules/cloud/form-actions.ts`. Desconectar atualiza a tela no sucesso; listar e
 * consultar a importação só leem; importar enfileira os jobs.
 */

export async function desconectarNuvem(connectionUlid: string) {
  const result = await disconnectCloudAction(connectionUlid);
  if (result.ok) {
    refresh();
  }
  return result;
}

export async function listarPastaDaNuvem(connectionUlid: string, folderId: string | null) {
  return listCloudFolderAction({ connectionUlid, folderId });
}

export async function importarDaNuvem(
  connectionUlid: string,
  folderUlid: string | null,
  fileIds: string[],
) {
  return importCloudFilesAction({ connectionUlid, folderUlid, fileIds });
}

export async function situacaoDaImportacao(ids: string[]) {
  return cloudImportStatusAction({ ids });
}
