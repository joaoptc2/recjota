import 'server-only';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { logger } from '@/server/lib/logger';
import { newUlid } from '@/server/lib/ulid';
import { resolveStoragePath } from '@/server/storage';

export { resolveStoragePath };

/**
 * Arquivo da logo do cliente, no disco privado (`STORAGE_PATH`, fora da
 * pasta pública), entregue só pelo route handler `/api/clientes/<ulid>/logo`
 * com a policy (como `GET /midia/logo/{client}` do Laravel, CLIENTES-011).
 *
 * O Laravel guardava `logo_path` e servia como `image/webp`, mas não tinha
 * tela de envio (CLIENTES-186). Aqui o envio confere o tipo real pela
 * assinatura (file-type), limita o tamanho e regrava como WebP de até
 * 512 px com o sharp (remove metadados e qualquer conteúdo que não seja a
 * imagem). Independe do módulo de mídia.
 *
 * Caminho relativo a `STORAGE_PATH`: `clients/<id>/logo-<ulid>.webp` (ULID
 * novo a cada envio: o endereço da imagem muda e o cache do navegador não
 * mostra a antiga).
 */

export function logoRelativePath(clientId: number): string {
  return path.posix.join('clients', String(clientId), `logo-${newUlid()}.webp`);
}

export async function writeLogoFile(relative: string, content: Buffer): Promise<void> {
  const absolute = resolveStoragePath(relative);
  await mkdir(path.dirname(absolute), { recursive: true, mode: 0o750 });
  await writeFile(absolute, content, { mode: 0o640 });
}

/** Conteúdo da logo, ou `null` se o arquivo não existe mais. */
export async function readLogoFile(relative: string): Promise<Buffer | null> {
  try {
    return await readFile(resolveStoragePath(relative));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

/** Apaga o arquivo (ausente não é erro); falha só vai para o log. */
export async function deleteLogoFile(relative: string | null | undefined): Promise<void> {
  if (!relative) {
    return;
  }
  try {
    await rm(resolveStoragePath(relative), { force: true });
  } catch (error) {
    logger.warn({ err: error }, 'Não foi possível apagar o arquivo antigo da logo');
  }
}
