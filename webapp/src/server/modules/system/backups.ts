import 'server-only';
import { constants } from 'node:fs';
import { type FileHandle, lstat, open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { RequestContext } from '@/server/authz/context';
import { settingPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTimeout } from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import { NotFoundError, ServiceUnavailableError } from '@/server/lib/errors';
import {
  BACKUP_LIST_LIMIT,
  parseBackupFilename,
  SYSTEM_HEALTH_TEXT,
} from '@/shared/rules/system-health';

/**
 * Backups do banco (ARQUITETURA §29). Quem gera é o serviço `backup` do compose
 * (`docker/backup.sh`: `pg_dump` diário às 02:30 UTC, `recjota-AAAAMMDD-HHMMSS.sql.gz`, 14 dias de
 * retenção) em `BACKUP_PATH`, montado **só leitura** no `web`. O web nunca roda `pg_dump`: aqui só
 * se lista e se entrega (a `backups()` do `AgencySettings` e o `BackupController` do Laravel).
 *
 * - Leitura de disco com prazo (`BACKUP_READ_TIMEOUT_MS`): pasta ausente, sem permissão ou um
 *   disco que não responde viram um estado que a tela explica, nunca 500 nem página pendurada.
 * - A lista e o download aceitam só nomes da allowlist estrita (`parseBackupFilename`) e só
 *   arquivos comuns (link simbólico fica de fora, mesmo com o nome certo).
 */

export const BACKUP_READ_TIMEOUT_MS = 1_500;

export interface BackupFileView {
  name: string;
  bytes: number;
  /** Data de modificação do arquivo (a que o Laravel mostra; CLIENTES-205). */
  modifiedAt: Date;
}

export type BackupListRead =
  | { status: 'ok'; files: BackupFileView[]; total: number }
  | { status: 'missing' }
  | { status: 'unreadable'; reason: string };

function errorCode(error: unknown): string {
  if (error instanceof ServiceUnavailableError) {
    return 'o disco não respondeu a tempo';
  }
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{2,20}$/.test(code) ? code : 'erro de leitura';
}

async function listBackupFiles(root: string): Promise<{ files: BackupFileView[]; total: number }> {
  const entries = await readdir(root, { withFileTypes: true });
  const found: BackupFileView[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || parseBackupFilename(entry.name) === null) {
      continue;
    }
    try {
      const info = await lstat(path.join(root, entry.name));
      if (info.isFile()) {
        found.push({ name: entry.name, bytes: info.size, modifiedAt: info.mtime });
      }
    } catch {
      // Apagado pela retenção entre a listagem e o lstat: fica de fora.
    }
  }
  found.sort(
    (a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime() || b.name.localeCompare(a.name),
  );
  return { files: found.slice(0, BACKUP_LIST_LIMIT), total: found.length };
}

/**
 * Os backups do mais novo para o mais velho (pela data do arquivo), no máximo 14, e quantos há.
 * Só para quem administra as configurações (`viewAny` em Setting, como o download).
 */
export async function listBackups(ctx: RequestContext): Promise<BackupListRead> {
  assertCan(ctx, settingPolicy, 'viewAny');
  const root = getEnv().BACKUP_PATH;
  try {
    return { status: 'ok', ...(await withTimeout(listBackupFiles(root), BACKUP_READ_TIMEOUT_MS)) };
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'ENOENT') {
      return { status: 'missing' };
    }
    return { status: 'unreadable', reason: errorCode(error) };
  }
}

export class BackupNotFoundError extends NotFoundError {
  constructor() {
    super(SYSTEM_HEALTH_TEXT.backupNotFound);
  }
}

export interface OpenedBackup {
  name: string;
  size: number;
  modifiedAt: Date;
  /** Corpo em stream (nunca o arquivo inteiro na memória); fecha o arquivo ao terminar. */
  stream(): ReadableStream<Uint8Array>;
  /** Fecha sem ler (HEAD, erro antes de responder). */
  close(): Promise<void>;
}

/**
 * Abre um backup para download (o `BackupController::download`): autoriza **antes** de olhar o
 * nome (`viewAny` em Setting; gestor e criador → 403 mesmo com nome inválido), aceita só a
 * allowlist estrita e abre o arquivo dentro de `BACKUP_PATH` resolvido (`realpath`) com
 * `O_NOFOLLOW`: link simbólico (para fora ou não) e qualquer coisa que não seja arquivo comum
 * são recusados. Inexistente, nome fora do formato ou recusado → 404 com a mensagem do Laravel
 * ("Este backup não existe mais no servidor."). Pasta ilegível ou disco que não responde → 503.
 */
export async function openBackupDownload(
  ctx: RequestContext,
  name: unknown,
): Promise<OpenedBackup> {
  assertCan(ctx, settingPolicy, 'viewAny');
  const parsed = parseBackupFilename(name);
  if (parsed === null) {
    throw new BackupNotFoundError();
  }
  const opening = (async () => {
    const root = await realpath(getEnv().BACKUP_PATH);
    const target = path.join(root, parsed.name);
    // O nome não tem barra (allowlist): o arquivo só pode estar direto na pasta.
    if (path.dirname(target) !== root) {
      throw new BackupNotFoundError();
    }
    return open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
  })();
  let handle: FileHandle;
  try {
    handle = await withTimeout(opening, BACKUP_READ_TIMEOUT_MS);
  } catch (error) {
    // Prazo estourado com a abertura ainda em curso: o arquivo que abrir depois é fechado.
    opening.then(
      (late) => late.close().catch(() => undefined),
      () => undefined,
    );
    const code = (error as { code?: unknown } | null)?.code;
    if (error instanceof BackupNotFoundError || code === 'ENOENT' || code === 'ELOOP') {
      throw new BackupNotFoundError();
    }
    throw new ServiceUnavailableError(
      'Não foi possível ler a pasta dos backups agora. Confira o volume "backups" do serviço web e tente de novo.',
      { cause: error, details: { reason: errorCode(error) } },
    );
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new BackupNotFoundError();
    }
    return {
      name: parsed.name,
      size: info.size,
      modifiedAt: info.mtime,
      stream: () =>
        Readable.toWeb(
          handle.createReadStream({ autoClose: true }),
        ) as unknown as ReadableStream<Uint8Array>,
      close: () => handle.close(),
    };
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}
