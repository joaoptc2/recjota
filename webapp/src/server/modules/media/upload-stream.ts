import 'server-only';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { PayloadTooLargeError } from '@/server/lib/errors';
import { getStorage } from '@/server/storage';

/** Arquivo recebido e gravado na pasta temporária, ainda sem registro. */
export interface ReceivedFile {
  /** Caminho absoluto em `STORAGE_PATH/tmp`. */
  path: string;
  size: number;
  /** SHA-256 em hex (duplicata por checksum, MIDIA-021). */
  sha256: string;
}

export class UploadInterruptedError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('O envio foi interrompido antes do fim.', options);
    this.name = 'UploadInterruptedError';
  }
}

/**
 * O servidor não conseguiu gravar o temporário (disco cheio, sem permissão, erro de E/S): o
 * arquivo não tem culpa. `code` é o do sistema (ENOSPC, EACCES…), para o log, sem o caminho.
 */
export class UploadWriteError extends Error {
  readonly code: string;
  readonly syscall: string | null;
  constructor(code: string, syscall: string | null, options?: { cause?: unknown }) {
    super('Não foi possível gravar o envio na pasta temporária.', options);
    this.name = 'UploadWriteError';
    this.code = code;
    this.syscall = syscall;
  }
}

/**
 * Códigos do lado da **gravação** (disco, permissão, E/S, limites do sistema). Nenhum vem de
 * quem envia: o navegador que desiste no meio dá `ECONNRESET`, `aborted` ou `terminated`.
 */
const WRITE_SIDE_CODES = new Set([
  'ENOSPC',
  'EDQUOT',
  'EACCES',
  'EPERM',
  'EROFS',
  'EIO',
  'EFBIG',
  'EMFILE',
  'ENFILE',
  'ENOENT',
  'ENOTDIR',
  'EISDIR',
]);

/** O erro (ou a causa dele) veio do sistema de arquivos ao gravar? */
function writeSideError(error: unknown): UploadWriteError | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const { code, syscall } = current as NodeJS.ErrnoException;
    if (typeof code === 'string' && WRITE_SIDE_CODES.has(code)) {
      return new UploadWriteError(code, typeof syscall === 'string' ? syscall : null, {
        cause: error,
      });
    }
    current = current.cause;
  }
  return null;
}

/**
 * Grava o corpo da requisição na pasta temporária **em stream**, sem guardar
 * o arquivo na memória, calculando o SHA-256 no caminho. Teto de tamanho:
 * `Content-Length` acima → `PayloadTooLargeError` sem ler nada; envio maior
 * que o declarado (ou em partes, sem `Content-Length`) → para de ler assim
 * que passa do teto. Qualquer falha apaga o parcial. Falha do lado da gravação (disco cheio,
 * sem permissão, E/S) → `UploadWriteError`; do lado de quem envia (corpo interrompido) →
 * `UploadInterruptedError`.
 *
 * O route handler do envio fica fora do `matcher` do `src/proxy.ts`: o proxy
 * guarda em memória o corpo de toda requisição que passa por ele (até 3 MB)
 * e corta o resto em silêncio.
 */
export async function receiveToTemporary(
  body: ReadableStream<Uint8Array> | null,
  options: { maxBytes: number; declaredLength: string | null },
): Promise<ReceivedFile> {
  const declared = options.declaredLength?.trim() ?? '';
  if (/^\d+$/.test(declared) && Number(declared) > options.maxBytes) {
    await body?.cancel().catch(() => undefined);
    throw new PayloadTooLargeError(options.maxBytes);
  }
  if (body === null) {
    throw new UploadInterruptedError();
  }

  let target: string;
  try {
    target = await getStorage().temporaryPath('envio', 'part');
  } catch (error) {
    await body.cancel().catch(() => undefined);
    throw writeSideError(error) ?? error;
  }
  const hash = createHash('sha256');
  let size = 0;
  const limit = options.maxBytes;
  const output = createWriteStream(target, { flags: 'wx', mode: 0o640 });

  try {
    await pipeline(
      Readable.fromWeb(body as unknown as NodeWebReadableStream<Uint8Array>),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          size += chunk.length;
          if (size > limit) {
            throw new PayloadTooLargeError(limit);
          }
          hash.update(chunk);
          yield chunk;
        }
      },
      output,
    );
  } catch (error) {
    // O pipeline rejeita assim que o corpo falha, mas a abertura do arquivo (`open`, assíncrona)
    // pode terminar depois: apagar antes do `close` deixava o `.part` criado por último, órfão
    // até a limpeza horária (falha intermitente "sobrou envio-….part").
    await outputClosed(output);
    await rm(target, { force: true }).catch(() => undefined);
    if (error instanceof PayloadTooLargeError) {
      throw error;
    }
    // Disco cheio, sem permissão ou E/S: falha do servidor, não do arquivo (revisão E3).
    throw writeSideError(error) ?? new UploadInterruptedError({ cause: error });
  }

  return { path: target, size, sha256: hash.digest('hex') };
}

/** Espera o arquivo de destino fechar (já fechado: na hora). Nunca rejeita. */
function outputClosed(output: ReturnType<typeof createWriteStream>): Promise<void> {
  if (output.closed) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    output.once('close', () => resolve());
    if (!output.destroyed) {
      output.destroy();
    }
  });
}

/** Apaga o temporário (ausente não é erro). */
export async function discardReceived(file: Pick<ReceivedFile, 'path'> | null): Promise<void> {
  if (file !== null) {
    await rm(file.path, { force: true });
  }
}
