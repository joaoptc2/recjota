import 'server-only';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { getEnv } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';
import { newUlid } from '@/server/lib/ulid';

/**
 * Armazenamento dos arquivos (mídia, derivados, logos, temporários) — o disco
 * `local` do Laravel. Hoje uma pasta (`STORAGE_PATH`, volume `/data/storage`
 * no Docker), fora de qualquer pasta pública: nada é servido direto do
 * disco, tudo passa por um route handler que confere a policy
 * (docs/ARQUITETURA.md, seção 7). A interface `FileStorage` permite trocar
 * por S3 depois sem mexer nos casos de uso.
 *
 * Todo caminho é **relativo** a `STORAGE_PATH` e passa por
 * `resolveStoragePath`, que recusa o que escape da pasta (`..`, absoluto,
 * pasta irmã com o mesmo prefixo): nenhum arquivo fora de `STORAGE_PATH` é
 * lido, gravado ou apagado por aqui.
 *
 * Layout:
 * - `clients/<id>/midia/<ulid>-<nome-seguro>.<ext>` — originais;
 * - `clients/<id>/derivados/<ulid>-thumb.webp` e `-preview.webp`;
 * - `clients/<id>/logo-<ulid>.webp` — logo do cliente;
 * - `tmp/` — envios em andamento e temporários (limpos de hora em hora).
 */

export interface StoredFileInfo {
  size: number;
  modifiedAt: Date;
}

export interface FileStorage {
  /** Caminho absoluto de um arquivo (recusa o que escape de `STORAGE_PATH`). */
  absolutePath(relative: string): string;
  /** Tamanho e data, ou `null` se não existe (ou não é arquivo). */
  stat(relative: string): Promise<StoredFileInfo | null>;
  /** Grava o conteúdo de uma vez (arquivo temporário + rename: nunca fica meio gravado). */
  write(relative: string, content: Buffer): Promise<void>;
  /** Move um arquivo temporário (absoluto, dentro de `tmp/`) para o destino. */
  moveIn(temporaryAbsolutePath: string, relative: string): Promise<void>;
  /** Lê em stream (inteiro ou um intervalo de bytes, inclusivo). */
  createReadStream(relative: string, range?: { start: number; end: number }): Readable;
  /** Apaga (ausente não é erro); falha só vai para o log. */
  delete(relative: string | null | undefined): Promise<void>;
  /** Caminho absoluto novo dentro de `tmp/` (a pasta é criada). */
  temporaryPath(prefix: string, extension?: string): Promise<string>;
  /** Apaga de `tmp/` o que não muda há mais que `olderThanMs`; devolve quantos saíram. */
  purgeTemporary(olderThanMs: number, now?: Date): Promise<number>;
}

const TEMP_DIR = 'tmp';

function root(): string {
  return getEnv().STORAGE_PATH;
}

/**
 * Caminho absoluto dentro de `STORAGE_PATH`. Recusa caminho absoluto de
 * fora, `..` que escape e pasta irmã com o mesmo prefixo (a conferência é
 * pelo caminho relativo, não por "começa com", MIDIA-403).
 */
export function resolveStoragePath(relative: string): string {
  const base = root();
  const absolute = path.resolve(base, relative);
  if (escapes(path.relative(base, absolute))) {
    throw new Error('Caminho de arquivo fora de STORAGE_PATH.');
  }
  return absolute;
}

/** O caminho relativo sai da pasta base? (`..`, `../x` ou absoluto em outro disco.) */
function escapes(relative: string): boolean {
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

/** `true` se o caminho absoluto está dentro de `STORAGE_PATH/tmp`. */
function isInsideTemp(absolute: string): boolean {
  const fromTemp = path.relative(path.join(root(), TEMP_DIR), absolute);
  return fromTemp !== '' && !escapes(fromTemp);
}

async function ensureParent(absolute: string): Promise<void> {
  await mkdir(path.dirname(absolute), { recursive: true, mode: 0o750 });
}

export const localStorage: FileStorage = {
  absolutePath: resolveStoragePath,

  async stat(relative) {
    try {
      const info = await stat(resolveStoragePath(relative));
      return info.isFile() ? { size: info.size, modifiedAt: info.mtime } : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  },

  async write(relative, content) {
    const absolute = resolveStoragePath(relative);
    await ensureParent(absolute);
    const partial = `${absolute}.${newUlid()}.part`;
    try {
      await writeFile(partial, content, { mode: 0o640, flag: 'wx' });
      await rename(partial, absolute);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
  },

  async moveIn(temporaryAbsolutePath, relative) {
    if (!isInsideTemp(path.resolve(temporaryAbsolutePath))) {
      throw new Error('Só arquivos da pasta temporária podem ser movidos para o armazenamento.');
    }
    const absolute = resolveStoragePath(relative);
    await ensureParent(absolute);
    await rename(temporaryAbsolutePath, absolute);
  },

  createReadStream(relative, range) {
    return createReadStream(resolveStoragePath(relative), range ?? {});
  },

  async delete(relative) {
    if (!relative) {
      return;
    }
    try {
      await rm(resolveStoragePath(relative), { force: true });
    } catch (error) {
      logger.warn({ err: error, path: relative }, 'Não foi possível apagar um arquivo do armazenamento');
    }
  },

  async temporaryPath(prefix, extension) {
    const directory = path.join(root(), TEMP_DIR);
    await mkdir(directory, { recursive: true, mode: 0o750 });
    const safePrefix = prefix.replace(/[^A-Za-z0-9_-]/g, '') || 'tmp';
    const suffix = extension && /^[a-z0-9]{1,5}$/.test(extension) ? `.${extension}` : '';
    return path.join(directory, `${safePrefix}-${newUlid()}${suffix}`);
  },

  async purgeTemporary(olderThanMs, now = new Date()) {
    const directory = path.join(root(), TEMP_DIR);
    let entries: string[];
    try {
      entries = await readdir(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return 0;
      }
      throw error;
    }
    const limit = now.getTime() - olderThanMs;
    let removed = 0;
    for (const entry of entries) {
      const absolute = path.join(directory, entry);
      try {
        const info = await stat(absolute);
        if (info.isFile() && info.mtime.getTime() <= limit) {
          await rm(absolute, { force: true });
          removed++;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          logger.warn({ err: error, file: entry }, 'Não foi possível limpar um temporário');
        }
      }
    }
    return removed;
  },
};

/** Armazenamento em uso (hoje, o disco local). */
export function getStorage(): FileStorage {
  return localStorage;
}
