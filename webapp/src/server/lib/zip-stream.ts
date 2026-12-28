import 'server-only';
import type { Readable } from 'node:stream';
import type { ZipArchive } from 'archiver';
import type { Logger } from '@/server/lib/logger';
import { getStorage } from '@/server/storage';

/**
 * Peças do .zip em stream com o archiver 8, comuns à exportação LGPD (resposta HTTP, §30) e ao
 * .zip das galerias (arquivo montado pelo job `build-gallery-zip`, ESPEC-FASES-2-4, F.7):
 *
 * - `appendAndWait`: uma entrada por vez, esperando o archiver gravá-la (contrapressão: o próximo
 *   arquivo só é aberto depois); cancelado no meio, o archiver é destruído sem erro solto;
 * - `appendStoredFile`: um arquivo do storage, aberto sem seguir link simbólico;
 * - `finalizeArchive`: o `finalize` que também termina quando a saída é cancelada;
 * - `zipResponseStream`: o zip como Web Stream de uma resposta, sem `Readable.toWeb`.
 */

/** O zip foi abortado (aba fechada, conexão caída, saída destruída) antes de terminar. */
export class ZipAborted extends Error {
  constructor(message = 'Montagem do .zip abortada antes do fim (a saída foi cancelada).') {
    super(message);
    this.name = 'ZipAborted';
  }
}

/**
 * Acrescenta uma entrada e espera o archiver gravá-la (uma de cada vez: o próximo lote só é lido
 * depois). Se a saída for cancelada no meio, o archiver é destruído sem erro — sem esperar o
 * `close`, a espera nunca terminaria (e uma transação aberta ficaria presa).
 */
export async function appendAndWait(
  archive: ZipArchive,
  source: Readable | string,
  entry: { name: string; store?: boolean; date?: Date },
): Promise<void> {
  if (archive.destroyed) {
    if (typeof source !== 'string') source.destroy();
    throw new ZipAborted();
  }
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      archive.off('entry', onEntry);
      archive.off('error', onError);
      archive.off('close', onClose);
    };
    const onEntry = () => {
      cleanup();
      resolve();
    };
    const onError = (error: Error) => {
      cleanup();
      if (typeof source !== 'string') source.destroy();
      reject(error);
    };
    const onClose = () => {
      cleanup();
      // A entrada em andamento (um arquivo aberto) é fechada junto.
      if (typeof source !== 'string') source.destroy();
      reject(new ZipAborted());
    };
    archive.on('entry', onEntry);
    archive.on('error', onError);
    archive.on('close', onClose);
    archive.append(source, entry);
  });
}

/**
 * Um arquivo do storage como entrada `store` (foto e PDF já vêm comprimidos), lido sem seguir link
 * simbólico. Arquivo ausente → `false` (o chamador decide se pula ou falha); ilegível → registra
 * no log e devolve `false` quando `log` vem, senão propaga o erro.
 */
export async function appendStoredFile(
  archive: ZipArchive,
  relative: string,
  name: string,
  options: { log?: Logger; date?: Date } = {},
): Promise<boolean> {
  let opened: Awaited<ReturnType<ReturnType<typeof getStorage>['openForRead']>>;
  try {
    opened = await getStorage().openForRead(relative);
  } catch (error) {
    if (options.log === undefined) {
      throw error;
    }
    options.log.warn({ err: error, entrada: name }, 'Arquivo ilegível ficou de fora do .zip');
    return false;
  }
  if (opened === null) {
    return false;
  }
  const entry: { name: string; store: boolean; date?: Date } = { name, store: true };
  if (options.date !== undefined) {
    entry.date = options.date;
  }
  await appendAndWait(archive, opened.handle.createReadStream(), entry);
  return true;
}

/** `finalize` que só resolve quando o zip termina de sair; cancelado no meio, rejeita. */
export async function finalizeArchive(archive: ZipArchive): Promise<void> {
  if (archive.destroyed) {
    throw new ZipAborted();
  }
  await new Promise<void>((resolve, reject) => {
    const onClose = () => reject(new ZipAborted());
    archive.once('close', onClose);
    archive.finalize().then(
      () => {
        archive.off('close', onClose);
        resolve();
      },
      (error: unknown) => {
        archive.off('close', onClose);
        reject(error);
      },
    );
  });
}

/**
 * O zip como Web Stream da resposta, **sem** `Readable.toWeb`: o archiver 8 é um Transform do
 * `readable-stream` da comunidade, que ainda emite um `data` agendado (um `resume` de antes) depois
 * de destruído; o `toWeb` do Node chamava `controller.enqueue` nesse evento, já com a resposta
 * cancelada, e a exceção (`ERR_INVALID_STATE`) escapava solta no processo a cada aba fechada no meio
 * do download. Aqui cada parte é pedida pelo `pull` (uma por vez: a contrapressão continua — sem
 * leitura, o archiver para), nada é enfileirado depois do cancelamento, e o `cancel` destrói o
 * archiver (que aborta a montagem, `appendAndWait`).
 */
export function zipResponseStream(archive: Readable | ZipArchive): ReadableStream<Uint8Array> {
  const source = archive as unknown as AsyncIterable<Buffer | Uint8Array | string> & {
    destroy(error?: Error): void;
    destroyed: boolean;
  };
  const iterator = source[Symbol.asyncIterator]();
  let cancelled = false;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        let next: IteratorResult<Buffer | Uint8Array | string>;
        try {
          next = await iterator.next();
        } catch (error) {
          if (!cancelled) controller.error(error);
          return;
        }
        if (cancelled) {
          return;
        }
        if (next.done) {
          controller.close();
          return;
        }
        const chunk = next.value;
        controller.enqueue(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      },
      async cancel() {
        cancelled = true;
        if (!source.destroyed) source.destroy();
        await iterator.return?.().catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
}
