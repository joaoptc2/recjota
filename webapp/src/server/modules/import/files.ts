import 'server-only';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import {
  type FileHandle,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rm,
  stat,
} from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';
import { getEnv } from '@/server/lib/env';
import { newUlid } from '@/server/lib/ulid';
import { resolveStoragePath } from '@/server/storage';
import { MediaProcessingStatus } from '@/shared/enums';
import type { ImportReport } from './report';
import { checkLaravelPath } from './rules';

/**
 * Cópia dos arquivos do Laravel para o `STORAGE_PATH` (importador, ARQUITETURA §31), depois do
 * commit dos dados e do `setval`.
 *
 * - **Origem:** a pasta `storage/app` do Laravel (`--arquivos`); o disco `local` do Laravel 11+ é
 *   `storage/app/private`, então a raiz é `<pasta>/private` quando ela existe (senão a própria
 *   pasta, para quem apontar direto para a `private`).
 * - **Caminho:** o do banco (já conferido na importação: relativo, `clients/{dono}/…`, sem `..`),
 *   conferido de novo aqui, porque o modo `--so-arquivos` lê do Postgres. No disco, a pasta real
 *   (realpath) tem de ser exatamente a do caminho, dentro da raiz — nenhum link simbólico no
 *   caminho, nem para dentro nem para fora — e o arquivo abre com `O_NOFOLLOW` (link simbólico no
 *   lugar do arquivo é recusado). O mesmo vale no destino, dentro do `STORAGE_PATH`.
 * - **Gravação atômica e sem sobrescrever:** grava `<destino>.<ulid>.importacao.part` (`wx`),
 *   `fsync`, e publica com `link()` (falha se o destino já existe) e apaga o temporário. Um
 *   processo morto no meio deixa só o `.importacao.part`, nunca um arquivo pela metade com o nome
 *   final; a próxima cópia daquele destino (`--so-arquivos`) apaga esses temporários antes de
 *   copiar. Só o importador grava esse sufixo (o armazenamento do webapp usa `.<ulid>.part`), e a
 *   trava `IMPORT_LOCK` garante um importador por vez, então nenhum é de uma cópia em andamento.
 * - **Idempotente e retomável:** destino igual à origem (tamanho e SHA-256) é pulado; diferente é
 *   mantido e entra no relatório (o webapp pode ter gerado aquele arquivo depois da importação).
 * - **Arquivo que falta no Laravel** não derruba nada: entra no relatório e a tela mostra
 *   indisponível (a rota de mídia responde 404). **Mídia excluída no Laravel** (`deleted_at`) não
 *   é procurada: o `DeleteMediaAsset` apaga os arquivos antes do soft delete (ela só é contada). Falha de cópia (disco, permissão) faz a
 *   importação terminar com erro e o relatório manda rodar `--so-arquivos` de novo.
 *
 * O relatório leva tabela, id e coluna — nunca o caminho (o nome do arquivo pode ter nome de
 * pessoa).
 */

export type FileOutcome = 'copied' | 'present' | 'missing' | 'refused' | 'conflict' | 'failed';

/** Linhas lidas do Postgres por consulta na fase de arquivos. */
export const FILES_BATCH_SIZE = 500;

const COPY_BUFFER_BYTES = 1 << 20;

/** Onde estão os arquivos do Laravel: `<pasta>/private` (Laravel 11+) ou a própria pasta. */
export async function resolveLaravelFilesRoot(
  dir: string,
): Promise<{ ok: true; root: string } | { ok: false; message: string }> {
  let base: string;
  try {
    base = await realpath(path.resolve(dir));
  } catch {
    return {
      ok: false,
      message:
        'A pasta de --arquivos não existe ou não pode ser lida. Aponte para a cópia da pasta storage/app do Laravel (montada no container, só leitura).',
    };
  }
  try {
    const privateDir = await realpath(path.join(base, 'private'));
    if ((await stat(privateDir)).isDirectory()) {
      return { ok: true, root: privateDir };
    }
  } catch {
    // sem a subpasta private: a pasta informada já é a raiz do disco
  }
  if (!(await stat(base)).isDirectory()) {
    return {
      ok: false,
      message:
        'O valor de --arquivos não é uma pasta: use a cópia da pasta storage/app do Laravel.',
    };
  }
  return { ok: true, root: base };
}

function escapes(relative: string): boolean {
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}

/**
 * Abre um arquivo dentro de `root` sem seguir link simbólico em nenhum ponto do caminho. Devolve
 * o handle, `missing` (não existe) ou `refused` (link simbólico, fora da raiz, não é arquivo).
 */
export async function openInside(
  root: string,
  relative: string,
): Promise<{ handle: FileHandle; size: number } | 'missing' | 'refused'> {
  const absolute = path.resolve(root, relative);
  const fromRoot = path.relative(root, absolute);
  if (fromRoot === '' || escapes(fromRoot)) {
    return 'refused';
  }
  let realDir: string;
  try {
    realDir = await realpath(path.dirname(absolute));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return 'missing';
    }
    throw error;
  }
  // A pasta real tem de ser exatamente a do caminho: nenhum link simbólico no meio.
  if (path.relative(root, realDir) !== path.dirname(fromRoot)) {
    return 'refused';
  }
  let handle: FileHandle;
  try {
    handle = await open(
      path.join(realDir, path.basename(absolute)),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return 'missing';
    }
    if (code === 'ELOOP' || code === 'EISDIR') {
      return 'refused';
    }
    throw error;
  }
  const info = await handle.stat();
  if (!info.isFile()) {
    await handle.close();
    return 'refused';
  }
  return { handle, size: info.size };
}

async function sha256Of(handle: FileHandle): Promise<string> {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(COPY_BUFFER_BYTES);
  let position = 0;
  for (;;) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) {
      return hash.digest('hex');
    }
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
}

async function copyContent(source: FileHandle, target: FileHandle): Promise<void> {
  const buffer = Buffer.allocUnsafe(COPY_BUFFER_BYTES);
  let position = 0;
  for (;;) {
    const { bytesRead } = await source.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) {
      break;
    }
    let written = 0;
    while (written < bytesRead) {
      const { bytesWritten } = await target.write(buffer, written, bytesRead - written);
      written += bytesWritten;
    }
    position += bytesRead;
  }
  await target.sync();
}

/** O destino (já existente) é igual à origem? `null` se não é um arquivo comum. */
async function sameAsExisting(
  source: { handle: FileHandle; size: number },
  destination: string,
): Promise<boolean | null> {
  const info = await lstat(destination);
  if (!info.isFile()) {
    return null;
  }
  if (info.size !== source.size) {
    return false;
  }
  const existing = await open(destination, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return (await sha256Of(existing)) === (await sha256Of(source.handle));
  } finally {
    await existing.close();
  }
}

/** Sufixo dos temporários do importador (o armazenamento do webapp usa só `.part`). */
const PARTIAL_SUFFIX = '.importacao.part';
const ULID_TEXT = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** `<nome>.<ulid>.importacao.part` deste destino? */
function isLeftoverPartial(entry: string, basename: string): boolean {
  if (!entry.startsWith(`${basename}.`) || !entry.endsWith(PARTIAL_SUFFIX)) {
    return false;
  }
  const middle = entry.slice(basename.length + 1, entry.length - PARTIAL_SUFFIX.length);
  return ULID_TEXT.test(middle);
}

/**
 * Apaga os temporários de uma cópia interrompida (processo morto, disco cheio) ao lado do destino.
 * Só arquivos comuns com o sufixo do importador; devolve quantos saíram.
 */
async function removeLeftoverPartials(destination: string): Promise<number> {
  const directory = path.dirname(destination);
  const basename = path.basename(destination);
  let removed = 0;
  for (const entry of await readdir(directory)) {
    if (!isLeftoverPartial(entry, basename)) {
      continue;
    }
    const absolute = path.join(directory, entry);
    if ((await lstat(absolute)).isFile()) {
      await rm(absolute, { force: true });
      removed += 1;
    }
  }
  return removed;
}

/** Pasta de destino real dentro do `STORAGE_PATH`, exatamente a do caminho (sem link simbólico). */
async function destinationFor(relative: string): Promise<string | 'refused'> {
  const destination = resolveStoragePath(relative);
  const storageRoot = await realpath(path.resolve(getEnv().STORAGE_PATH));
  await mkdir(path.dirname(destination), { recursive: true, mode: 0o750 });
  const realDir = await realpath(path.dirname(destination));
  if (path.relative(storageRoot, realDir) !== path.dirname(relative)) {
    return 'refused';
  }
  return path.join(realDir, path.basename(destination));
}

/**
 * Copia um arquivo do Laravel para o mesmo caminho relativo no `STORAGE_PATH`. Nunca lança por
 * causa do arquivo: devolve o resultado (falha inesperada = `failed`). `onPartialsRemoved`
 * recebe quantos temporários de uma cópia interrompida saíram de perto do destino.
 */
export async function copyLaravelFile(
  root: string,
  relative: string,
  onPartialsRemoved: (count: number) => void = () => undefined,
): Promise<FileOutcome> {
  let source: Awaited<ReturnType<typeof openInside>>;
  try {
    source = await openInside(root, relative);
  } catch {
    return 'failed';
  }
  if (source === 'missing' || source === 'refused') {
    return source;
  }
  const opened = source;
  let partial: string | null = null;
  try {
    const destination = await destinationFor(relative);
    if (destination === 'refused') {
      return 'refused';
    }
    const removed = await removeLeftoverPartials(destination);
    if (removed > 0) {
      onPartialsRemoved(removed);
    }
    try {
      const same = await sameAsExisting(opened, destination);
      return same === true ? 'present' : 'conflict';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
    partial = `${destination}.${newUlid()}${PARTIAL_SUFFIX}`;
    const target = await open(partial, 'wx', 0o640);
    try {
      await copyContent(opened.handle, target);
    } finally {
      await target.close();
    }
    try {
      // `link` não sobrescreve: se alguém gravou o destino no meio, compara de novo.
      await link(partial, destination);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
      const same = await sameAsExisting(opened, destination);
      return same === true ? 'present' : 'conflict';
    }
    return 'copied';
  } catch {
    return 'failed';
  } finally {
    await opened.handle.close();
    if (partial !== null) {
      await rm(partial, { force: true }).catch(() => undefined);
    }
  }
}

/** Só confere se o arquivo existe e pode ser copiado (`--simular`). */
export async function checkLaravelFile(
  root: string,
  relative: string,
): Promise<'present' | 'missing' | 'refused' | 'failed'> {
  try {
    const source = await openInside(root, relative);
    if (source === 'missing' || source === 'refused') {
      return source;
    }
    await source.handle.close();
    return 'present';
  } catch {
    return 'failed';
  }
}

/** Uma referência de arquivo: a linha, a coluna e o cliente dono (para conferir o caminho). */
export interface FileRef {
  table: string;
  id: number;
  column: string;
  clientId: number;
  path: string;
}

const OUTCOME_MESSAGES: Record<Exclude<FileOutcome, 'copied' | 'present'>, string> = {
  missing: 'arquivo que não existe na pasta do Laravel (a tela mostra indisponível)',
  refused:
    'arquivo recusado: link simbólico, caminho fora da pasta do cliente ou que não é um arquivo comum',
  conflict:
    'já existe um arquivo diferente no destino do webapp: mantido (confira se é o que deveria estar lá)',
  failed:
    'falha ao copiar (disco cheio, permissão ou leitura): corrija e rode de novo com --so-arquivos',
};

/** Registra o resultado de um arquivo no relatório. */
export function recordFileOutcome(report: ImportReport, ref: FileRef, outcome: FileOutcome): void {
  const files = report.files;
  switch (outcome) {
    case 'copied':
      files.copied += 1;
      return;
    case 'present':
      files.alreadyPresent += 1;
      return;
    case 'missing':
      files.missing += 1;
      break;
    case 'refused':
      files.refused += 1;
      break;
    case 'conflict':
      files.conflict += 1;
      break;
    case 'failed':
      files.failed += 1;
      break;
  }
  report.fileIssue(outcome, OUTCOME_MESSAGES[outcome], `${ref.table} #${ref.id} (${ref.column})`);
}

/** As consultas das referências de arquivo no Postgres (keyset por id). */
const FILE_QUERIES: ReadonlyArray<{
  table: string;
  sql: string;
  columns: readonly string[];
}> = [
  {
    table: 'clients',
    sql: 'select id, id as client_id, logo_path from clients where id > $1 and logo_path is not null order by id limit $2',
    columns: ['logo_path'],
  },
  {
    table: 'media_assets',
    // A excluída no Laravel fica de fora (os arquivos foram apagados com ela): só é contada.
    sql: 'select id, client_id, local_path, local_thumb_path, local_preview_path, processing_status from media_assets where id > $1 and deleted_at is null order by id limit $2',
    columns: ['local_path', 'local_thumb_path', 'local_preview_path'],
  },
  {
    table: 'post_media',
    sql: 'select pm.id, p.client_id, pm.cover_path from post_media pm join posts p on p.id = pm.post_id where pm.id > $1 and pm.cover_path is not null order by pm.id limit $2',
    columns: ['cover_path'],
  },
  {
    table: 'reports',
    sql: 'select id, client_id, path from reports where id > $1 order by id limit $2',
    columns: ['path'],
  },
];

/**
 * A fase de arquivos: percorre as referências gravadas no Postgres (importação recém-confirmada
 * ou `--so-arquivos`) e copia cada arquivo. A mídia cujo original veio mas a miniatura não (sumiu
 * do disco do Laravel) volta a `pending`, com os caminhos dos derivados vazios, para o worker
 * gerar de novo (`cli media:derivatives`); a que o worker marcou `failed` sem derivados porque o
 * original ainda não tinha chegado também volta a `pending` quando o original está no lugar
 * (copiado agora ou já presente de uma execução anterior).
 *
 * `beforeCopy` (só testes) roda antes de cada cópia, depois da leitura do lote: é onde o teste
 * de corrida põe o worker agindo no meio da cópia.
 */
export async function copyImportedFiles(
  client: pg.ClientBase,
  root: string,
  report: ImportReport,
  progress: (line: string) => void = () => undefined,
  beforeCopy?: (ref: FileRef) => Promise<void>,
): Promise<void> {
  let handled = 0;
  for (const query of FILE_QUERIES) {
    let after = 0;
    for (;;) {
      const { rows } = await client.query<Record<string, unknown>>(query.sql, [
        after,
        FILES_BATCH_SIZE,
      ]);
      if (rows.length === 0) {
        break;
      }
      for (const row of rows) {
        const id = Number(row.id);
        const clientId = Number(row.client_id);
        const outcomes = new Map<string, FileOutcome>();
        for (const column of query.columns) {
          const value = row[column];
          if (typeof value !== 'string' || value === '') {
            continue;
          }
          const ref: FileRef = { table: query.table, id, column, clientId, path: value };
          const check = checkLaravelPath(value, clientId);
          if (beforeCopy !== undefined) {
            await beforeCopy(ref);
          }
          const outcome = check.ok
            ? await copyLaravelFile(root, check.path, (count) => {
                report.files.partialsRemoved += count;
              })
            : 'refused';
          outcomes.set(column, outcome);
          recordFileOutcome(report, ref, outcome);
          handled += 1;
          if (handled % 200 === 0) {
            progress(`Arquivos: ${handled} conferido(s)…`);
          }
        }
        if (query.table === 'media_assets') {
          await requeueMissingDerivatives(client, row, outcomes, report);
        }
      }
      after = Number(rows[rows.length - 1]?.id ?? after);
      if (rows.length < FILES_BATCH_SIZE) {
        break;
      }
    }
  }
  const deleted = await client.query<{ n: string }>(
    'select count(*)::text as n from media_assets where deleted_at is not null and (local_path is not null or local_thumb_path is not null or local_preview_path is not null)',
  );
  report.files.deletedMedia = Number(deleted.rows[0]?.n ?? 0);
}

const ORIGINAL_OK = new Set<FileOutcome>(['copied', 'present']);

async function requeueMissingDerivatives(
  client: pg.ClientBase,
  row: Record<string, unknown>,
  outcomes: Map<string, FileOutcome>,
  report: ImportReport,
): Promise<void> {
  const original = outcomes.get('local_path');
  if (original === undefined || !ORIGINAL_OK.has(original)) {
    return;
  }
  if ((row.local_thumb_path ?? null) === null && (row.local_preview_path ?? null) === null) {
    // O worker ligado antes de os arquivos chegarem procurou o original, não achou e marcou a
    // mídia como falha (sem derivados): antes da leitura deste lote, entre a leitura e a cópia
    // (worker ligado com a cópia em andamento), ou numa execução anterior (o `--so-arquivos` de
    // agora acha o original já presente). Com o original no lugar, volta a `pending` para o
    // worker gerar a miniatura. A condição vale no próprio UPDATE, nunca no status lido no lote
    // (que pode ser de antes da marca do worker): só se ainda está falha e sem derivados — se o
    // worker já gerou a miniatura (ou a mídia mudou) desde então, nada é sobrescrito.
    const revived = await client.query(
      `update media_assets set processing_status = $1
       where id = $2 and processing_status = $3
         and local_thumb_path is null and local_preview_path is null`,
      [MediaProcessingStatus.Pending, Number(row.id), MediaProcessingStatus.Failed],
    );
    if ((revived.rowCount ?? 0) > 0) {
      report.files.pendingDerivatives += 1;
    }
    return;
  }
  const thumb = outcomes.get('local_thumb_path');
  const preview = outcomes.get('local_preview_path');
  const derivativeLost =
    (thumb !== undefined && !ORIGINAL_OK.has(thumb)) ||
    (preview !== undefined && !ORIGINAL_OK.has(preview));
  if (!derivativeLost || row.processing_status !== MediaProcessingStatus.Ready) {
    return;
  }
  const result = await client.query(
    `update media_assets set processing_status = $1, local_thumb_path = null, local_preview_path = null
     where id = $2 and processing_status = $3
       and local_thumb_path is not distinct from $4 and local_preview_path is not distinct from $5`,
    [
      MediaProcessingStatus.Pending,
      Number(row.id),
      MediaProcessingStatus.Ready,
      row.local_thumb_path ?? null,
      row.local_preview_path ?? null,
    ],
  );
  if ((result.rowCount ?? 0) > 0) {
    report.files.pendingDerivatives += 1;
  }
}
