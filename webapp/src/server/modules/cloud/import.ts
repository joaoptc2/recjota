import 'server-only';
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { RequestContext } from '@/server/authz/context';
import { systemContext } from '@/server/authz/context';
import { cloudConnectionPolicy } from '@/server/authz/policies/cloud-connection';
import { assertCan } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { type DbOrTx, getDb, withTransaction } from '@/server/db/client';
import { clients, cloudConnections, mediaAssets, mediaFolders } from '@/server/db/schema';
import {
  CloudApiError,
  CloudDownloadTooLargeError,
  type CloudStorageFactory,
  getCloudStorage,
} from '@/server/integrations/cloud';
import { deleteRedisKeys, escapeRedisGlob } from '@/server/jobs/purge';
import { enqueueMany, getRedis, JobName, whenRedisReady } from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import { ValidationError } from '@/server/lib/errors';
import { createLogger, type Logger } from '@/server/lib/logger';
import { newUlid } from '@/server/lib/ulid';
import { assertCanUploadToClient } from '@/server/modules/media/access';
import {
  detectMime,
  extractVideoFrame,
  type MediaDimensions,
  MediaReadError,
  probeVideo,
  readImageDimensions,
  renderDerivatives,
} from '@/server/modules/media/media-tools';
import { findFolderInClient } from '@/server/modules/media/queries';
import { derivativeRelativePath } from '@/server/modules/media/rules';
import { getStorage } from '@/server/storage';
import type { CloudImportStatus } from '@/shared/cloud-view';
import { MediaProcessingStatus } from '@/shared/enums';
import { CloudProvider } from '@/shared/enums/cloud-provider';
import {
  CLOUD_IMPORT_MAX_BYTES,
  CLOUD_MESSAGES,
  cloudFileMayHaveChanged,
  cloudImportProblem,
  cloudNeedsReconnection,
} from '@/shared/rules/cloud';
import {
  cleanUploadedFilename,
  isAcceptedMediaMime,
  isVideoMime,
  MEDIA_DERIVATIVES,
  MEDIA_FILENAME_MAX,
} from '@/shared/rules/media';
import { cloudImportSchema, cloudImportStatusSchema } from '@/shared/schemas/cloud';
import { findCloudConnectionByUlid, findConnectionClient } from './records';
import { cloudTokenSession } from './tokens';

/**
 * Importação de arquivo da nuvem para a biblioteca (`ImportCloudFile` + `CloudPicker::import`,
 * MIDIA-081 a MIDIA-089, MIDIA-095, MIDIA-257, MIDIA-258, MIDIA-349, MIDIA-350, MIDIA-365,
 * MIDIA-399, MIDIA-401, MIDIA-406; Adaptações para a VPS, item 8).
 *
 * **Trabalho lento vai para job.** O pedido (Server Action) autoriza, confere a conexão e
 * enfileira um job `import-cloud-file` por arquivo, com a situação de cada um num registro de
 * leitura do próprio usuário no Redis (resultado por arquivo, MIDIA-350; a tela consulta até
 * terminar). O job (worker): metadados no provedor → arquivo já vinculado (MIDIA-085) sem
 * mudança no provedor (tamanho e data de alteração), ou com o provedor sem responder → o
 * existente, sem baixar (MIDIA-349); mudou → baixa e confere o SHA-256 logo depois do download
 * (conteúdo igual → o existente, sem ler o arquivo nem gerar derivados), e o conteúdo novo vira
 * outra mídia (a saída da recusa de MIDIA-400) → recusa antes de baixar (pasta, não é mídia,
 * acima de 100 MB) → download em stream para
 * `STORAGE_PATH/tmp` com o teto de 100 MB conferido também no tamanho **real** (MIDIA-257) →
 * MIME real pela assinatura (desconhecido = recusado, nunca o MIME do provedor, MIDIA-406) →
 * dimensões (vídeo pelo ffprobe, com a duração; imagem acima de 120 MP recusada) → miniatura e
 * preview no próprio worker (vídeo pelo quadro de capa do ffmpeg, MIDIA-245) → numa transação
 * travada por conexão + arquivo e por cliente + SHA-256 (dois imports do mesmo arquivo ao mesmo
 * tempo criam uma mídia só, MIDIA-399): já vinculado com o mesmo SHA-256 ou duplicata → o
 * existente; senão a mídia
 * com a referência (origem, id do arquivo, conexão), `local_path` nulo (o original não fica no
 * servidor, R8) e `ready`. O temporário é sempre apagado.
 */

const STATUS_TTL_SECONDS = 3600;
const log = createLogger({ module: 'cloud', action: 'import' });

const storedStatusSchema = z.object({
  userId: z.number().int().positive(),
  /** O cliente da importação: a exclusão definitiva apaga a situação dele (o nome do arquivo). */
  clientId: z.number().int().positive(),
  state: z.enum(['pending', 'imported', 'already', 'failed']),
  name: z.string().nullable(),
  message: z.string().nullable(),
  assetUlid: z.string().nullable(),
});
type StoredStatus = z.infer<typeof storedStatusSchema>;

function statusKey(id: string): string {
  return `${getEnv().REDIS_PREFIX}:cloud-import:${id}`;
}

function toView(id: string, stored: StoredStatus): CloudImportStatus {
  if (stored.state === 'pending') {
    return { id, state: 'pending', name: stored.name };
  }
  if (stored.state === 'failed') {
    return {
      id,
      state: 'failed',
      name: stored.name,
      message: stored.message ?? CLOUD_MESSAGES.unexpected,
    };
  }
  return {
    id,
    state: stored.state,
    name: stored.name ?? '',
    message: stored.message ?? '',
    assetUlid: stored.assetUlid ?? '',
  };
}

async function writeStatus(id: string, status: StoredStatus): Promise<void> {
  const redis = getRedis();
  await whenRedisReady(redis);
  await redis.set(statusKey(id), JSON.stringify(status), 'EX', STATUS_TTL_SECONDS);
}

/**
 * Apaga a situação das importações do cliente (`cloud-import:{id}`, que guarda o nome do arquivo
 * por até 1 h): a exclusão definitiva (LGPD) o chama (revisão E6, rodada 1, LGPD-RESTO-CACHE;
 * ARQUITETURA §30). Devolve quantas saíram; Redis fora lança.
 */
export async function forgetClientCloudImports(clientId: number): Promise<number> {
  return deleteRedisKeys(`${escapeRedisGlob(getEnv().REDIS_PREFIX)}:cloud-import:*`, (raw) => {
    try {
      return (JSON.parse(raw) as { clientId?: unknown } | null)?.clientId === clientId;
    } catch {
      return false;
    }
  });
}

export interface CloudImportJob {
  importId: string;
  connectionId: number;
  clientId: number;
  fileId: string;
  folderId: number | null;
  userId: number;
}

/** Pedido de importação (Server Action): devolve a situação inicial de cada arquivo. */
export async function requestCloudImport(
  ctx: RequestContext,
  input: unknown,
): Promise<{ statuses: CloudImportStatus[] }> {
  const parsed = cloudImportSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues.find((issue) => issue.path[0] === 'fileIds');
    throw ValidationError.field('cloud', first?.message ?? CLOUD_MESSAGES.noConnection);
  }
  const { connectionUlid, folderUlid } = parsed.data;
  const fileIds = [...new Set(parsed.data.fileIds)];
  const connection = await findCloudConnectionByUlid(connectionUlid);
  assertCan(ctx, cloudConnectionPolicy, 'view', connection);
  const client = await findConnectionClient(connection.clientId);
  assertCanUploadToClient(ctx, client);
  const folder = folderUlid === null ? null : await findFolderInClient(ctx, client.id, folderUlid);
  if (cloudNeedsReconnection(connection.status)) {
    throw ValidationError.field('cloud', CLOUD_MESSAGES.connectionBroken(connection.provider));
  }
  if (ctx.user === null) {
    throw new Error('Importar da nuvem exige um usuário logado.');
  }
  const userId = ctx.user.id;
  // Um job por arquivo, inclusive o já vinculado: o job confere no provedor se ele mudou desde o
  // import (MIDIA-085, MIDIA-400) e, sem mudança, devolve o existente sem baixar (MIDIA-349).
  const statuses: CloudImportStatus[] = [];
  const jobs: CloudImportJob[] = [];
  for (const fileId of fileIds) {
    const importId = randomBytes(16).toString('base64url');
    await writeStatus(importId, {
      userId,
      clientId: client.id,
      state: 'pending',
      name: null,
      message: null,
      assetUlid: null,
    });
    statuses.push({ id: importId, state: 'pending', name: null });
    jobs.push({
      importId,
      connectionId: connection.id,
      clientId: client.id,
      fileId,
      folderId: folder?.id ?? null,
      userId,
    });
  }
  if (jobs.length > 0) {
    // O job some do Redis ao terminar: o payload não tem segredo, mas não precisa ficar.
    await enqueueMany(
      jobs.map((data) => ({
        name: JobName.ImportCloudFile,
        payload: data,
        options: { removeOnComplete: true, removeOnFail: true },
      })),
    );
  }
  return { statuses };
}

/** Situação das importações do próprio usuário (ids de outra pessoa ou vencidos somem). */
export async function cloudImportStatuses(
  ctx: RequestContext,
  input: unknown,
): Promise<CloudImportStatus[]> {
  const parsed = cloudImportStatusSchema.safeParse(input);
  if (!parsed.success || ctx.user === null) {
    return [];
  }
  const redis = getRedis();
  await whenRedisReady(redis);
  const raws = await redis.mget(...parsed.data.ids.map(statusKey));
  const result: CloudImportStatus[] = [];
  parsed.data.ids.forEach((id, index) => {
    const raw = raws[index];
    if (raw === null || raw === undefined) {
      result.push({ id, state: 'failed', name: null, message: CLOUD_MESSAGES.importLost });
      return;
    }
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      return;
    }
    const stored = storedStatusSchema.safeParse(value);
    if (stored.success && stored.data.userId === ctx.user?.id) {
      result.push(toView(id, stored.data));
    }
  });
  return result;
}

/**
 * A mídia mais recente (não excluída) ligada ao arquivo pela conexão: depois de uma versão nova
 * (MIDIA-400) há mais de uma, e vale a última.
 */
async function findLinkedAsset(db: DbOrTx, data: CloudImportJob, fileId: string) {
  const [linked] = await db
    .select()
    .from(mediaAssets)
    .where(
      and(
        tenantScope(systemContext(), mediaAssets.clientId),
        eq(mediaAssets.clientId, data.clientId),
        eq(mediaAssets.externalAccountId, data.connectionId),
        eq(mediaAssets.externalFileId, fileId),
        isNull(mediaAssets.deletedAt),
      ),
    )
    .orderBy(desc(mediaAssets.id))
    .limit(1);
  return linked;
}

/** Recusa de regra do import (vira a mensagem por arquivo, sem log de erro). */
class ImportRefused extends Error {}

async function readDimensions(path: string, mime: string, name: string): Promise<MediaDimensions> {
  try {
    return isVideoMime(mime) ? await probeVideo(path) : await readImageDimensions(path);
  } catch (error) {
    if (error instanceof MediaReadError && error.reason === 'too_many_pixels') {
      throw new ImportRefused(CLOUD_MESSAGES.imageTooBig);
    }
    if (error instanceof MediaReadError && error.reason === 'tool_missing') {
      throw error;
    }
    throw new ImportRefused(CLOUD_MESSAGES.unreadable(name));
  }
}

export type CloudImportOutcome = 'imported' | 'already' | 'failed';

/** O processador do job `import-cloud-file` (contexto de sistema explícito). */
export async function runCloudImport(
  data: CloudImportJob,
  deps: { storage?: CloudStorageFactory; logger?: Logger; now?: () => Date } = {},
): Promise<CloudImportOutcome> {
  const logger = deps.logger ?? log;
  const ctx = systemContext();
  const db = getDb();
  let name: string | null = null;
  let temp: string | null = null;
  // Derivados gravados que ainda não pertencem a nenhuma mídia: o `catch` só apaga estes. Depois
  // do commit a lista é esvaziada (a mídia criada referencia os arquivos).
  const written: string[] = [];
  const finish = async (status: Omit<StoredStatus, 'userId' | 'clientId'>): Promise<void> => {
    await writeStatus(data.importId, { userId: data.userId, clientId: data.clientId, ...status });
  };
  const alreadyInLibrary = (asset: { filename: string; ulid: string }) =>
    finish({
      state: 'already',
      name: asset.filename,
      message: CLOUD_MESSAGES.alreadyInLibrary(asset.filename),
      assetUlid: asset.ulid,
    });
  try {
    const [connection] = await db
      .select()
      .from(cloudConnections)
      .where(
        and(
          tenantScope(ctx, cloudConnections.clientId),
          eq(cloudConnections.id, data.connectionId),
        ),
      )
      .limit(1);
    if (connection === undefined || connection.clientId !== data.clientId) {
      throw new ImportRefused(CLOUD_MESSAGES.connectionGone);
    }
    if (cloudNeedsReconnection(connection.status)) {
      throw new ImportRefused(CLOUD_MESSAGES.connectionBroken(connection.provider));
    }
    const client = await findConnectionClient(data.clientId).catch(() => null);
    if (client === null) {
      throw new ImportRefused(CLOUD_MESSAGES.importClientGone);
    }
    const factory =
      deps.storage ?? ((provider: CloudProvider) => getCloudStorage(provider, { logger }));
    const storage = factory(connection.provider);
    // Já vinculado (MIDIA-085): sem mudança no provedor, devolve o existente sem baixar; se o
    // provedor não responde ou o arquivo sumiu lá, também (o existente está na biblioteca,
    // MIDIA-349). Mudou (tamanho ou data de alteração depois do import) → baixa e confere o
    // SHA-256 na transação; conteúdo novo vira outra mídia (MIDIA-400).
    const linked = await findLinkedAsset(db, data, data.fileId);
    // Token renovado se vence; 401 com o token ainda válido é confirmado pela renovação e, se
    // recusado, a conexão vira `expired` com o aviso (MIDIA-262; `cloudTokenSession`).
    const session = cloudTokenSession(connection, { storage: factory, logger, now: deps.now });
    let file: Awaited<ReturnType<typeof storage.file>>;
    try {
      file = await session.call((token) => storage.file(token, data.fileId));
    } catch (error) {
      if (linked !== undefined && error instanceof CloudApiError) {
        logger.info(
          { importId: data.importId, asset_id: linked.id, erro: error.message },
          'Nuvem: arquivo já vinculado; o provedor não confirmou mudança, fica o existente',
        );
        await alreadyInLibrary(linked);
        return 'already';
      }
      throw error;
    }
    if (linked !== undefined && !cloudFileMayHaveChanged(file, linked)) {
      await alreadyInLibrary(linked);
      return 'already';
    }
    name = file.name;
    const problem = cloudImportProblem(file, connection.provider);
    if (problem !== null) {
      throw new ImportRefused(problem);
    }
    const filename = cleanUploadedFilename(file.name) ?? 'arquivo';
    name = filename;
    if (filename.length > MEDIA_FILENAME_MAX) {
      throw new ImportRefused(CLOUD_MESSAGES.nameTooLong);
    }
    const files = getStorage();
    try {
      temp = await files.temporaryPath('nuvem-import');
    } catch (error) {
      logger.error({ err: error }, 'Nuvem: não foi possível criar o temporário do import');
      throw new ImportRefused(CLOUD_MESSAGES.tempWriteFailed);
    }
    let downloaded: Awaited<ReturnType<typeof storage.download>>;
    const target = temp;
    try {
      downloaded = await session.call((token) =>
        storage.download(token, file.id, target, { maxBytes: CLOUD_IMPORT_MAX_BYTES }),
      );
    } catch (error) {
      if (error instanceof CloudDownloadTooLargeError) {
        throw new ImportRefused(CLOUD_MESSAGES.tooLargeDownloaded(filename, connection.provider));
      }
      throw error;
    }
    if (downloaded.size === 0) {
      throw new ImportRefused(CLOUD_MESSAGES.unreadable(filename));
    }
    // Já vinculado com o mesmo conteúdo (só os metadados mudaram no provedor: renomeado,
    // movido): o existente na hora, sem ler o arquivo de novo (MIME, dimensões, quadro do vídeo)
    // nem gerar derivados que seriam apagados. A transação abaixo confere de novo (outro import
    // pode ter criado a versão nova enquanto este baixava).
    if (linked !== undefined && linked.checksum === downloaded.sha256) {
      await alreadyInLibrary(linked);
      return 'already';
    }
    const mime = await detectMime(temp);
    if (!isAcceptedMediaMime(mime)) {
      throw new ImportRefused(CLOUD_MESSAGES.wrongRealType(filename, mime));
    }
    const dimensions = await readDimensions(temp, mime, filename);
    let buffers: Buffer[];
    try {
      const input = isVideoMime(mime) ? await extractVideoFrame(temp, dimensions.durationMs) : temp;
      buffers = await renderDerivatives(input, [
        MEDIA_DERIVATIVES.thumb,
        MEDIA_DERIVATIVES.preview,
      ]);
    } catch (error) {
      if (error instanceof MediaReadError && error.reason === 'tool_missing') {
        throw error;
      }
      throw new ImportRefused(CLOUD_MESSAGES.unreadable(filename));
    }
    const [thumb, preview] = buffers;
    if (thumb === undefined || preview === undefined) {
      throw new ImportRefused(CLOUD_MESSAGES.unreadable(filename));
    }
    const ulid = newUlid();
    const thumbPath = derivativeRelativePath(data.clientId, ulid, 'thumb');
    const previewPath = derivativeRelativePath(data.clientId, ulid, 'preview');
    await files.write(thumbPath, thumb);
    written.push(thumbPath);
    await files.write(previewPath, preview);
    written.push(previewPath);

    const result = await withTransaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`cloud-import:${connection.id}:${file.id}`}, 0))`,
      );
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`media-upload:${data.clientId}:${downloaded.sha256}`}, 0))`,
      );
      // O cliente segue ativo até o commit (FOR KEY SHARE: a exclusão definitiva, que trava a
      // linha com FOR UPDATE, espera este commit ou é esperada; ARQUITETURA §30). Excluído ou
      // arquivado no meio do download → recusa com a mensagem, e o `catch` apaga os derivados.
      const [alive] = await tx
        .select({ id: clients.id })
        .from(clients)
        .where(and(eq(clients.id, data.clientId), isNull(clients.deletedAt)))
        .for('key share')
        .limit(1);
      if (alive === undefined) {
        throw new ImportRefused(CLOUD_MESSAGES.importClientGone);
      }
      // Já vinculado com o mesmo conteúdo (outro import terminou antes, ou só os metadados
      // mudaram) → o existente. Conteúdo diferente → segue e cria a versão nova (MIDIA-400).
      const current = await findLinkedAsset(tx, data, file.id);
      if (current !== undefined && current.checksum === downloaded.sha256) {
        return { asset: current, duplicate: true, replaces: false };
      }
      const replaces = current !== undefined;
      // Duplicata por checksum no cliente, de qualquer origem (MIDIA-087, MIDIA-258).
      const [same] = await tx
        .select()
        .from(mediaAssets)
        .where(
          and(
            eq(mediaAssets.clientId, data.clientId),
            eq(mediaAssets.checksum, downloaded.sha256),
            isNull(mediaAssets.deletedAt),
          ),
        )
        .limit(1);
      if (same !== undefined) {
        return { asset: same, duplicate: true, replaces: false };
      }
      let folderId = data.folderId;
      if (folderId !== null) {
        const [folder] = await tx
          .select({ id: mediaFolders.id })
          .from(mediaFolders)
          .where(eq(mediaFolders.id, folderId))
          .for('share')
          .limit(1);
        folderId = folder?.id ?? null;
      }
      const [created] = await tx
        .insert(mediaAssets)
        .values({
          ulid,
          clientId: data.clientId,
          uploadedBy: data.userId,
          folderId,
          source: CloudProvider.mediaSource(connection.provider),
          externalFileId: file.id,
          externalAccountId: connection.id,
          filename,
          mimeType: mime,
          sizeBytes: downloaded.size,
          width: dimensions.width,
          height: dimensions.height,
          durationMs: dimensions.durationMs,
          checksum: downloaded.sha256,
          localPath: null,
          localThumbPath: thumbPath,
          localPreviewPath: previewPath,
          processingStatus: MediaProcessingStatus.Ready,
        })
        .returning();
      if (created === undefined) {
        throw new Error('Não foi possível gravar a mídia importada.');
      }
      return { asset: created, duplicate: false, replaces };
    });
    if (result.duplicate) {
      for (const path of written.splice(0)) {
        await files.delete(path);
      }
      await alreadyInLibrary(result.asset);
      return 'already';
    }
    // Commit feito: os derivados agora são da mídia. Daqui em diante nada os apaga, e a falha ao
    // gravar a situação (Redis oscilando) só vai para o log — a tela, sem resposta, avisa que
    // está demorando; a mídia já está na biblioteca.
    written.length = 0;
    try {
      await finish({
        state: 'imported',
        name: result.asset.filename,
        message: result.replaces
          ? CLOUD_MESSAGES.importedNewVersion(result.asset.filename, connection.provider)
          : CLOUD_MESSAGES.imported(result.asset.filename),
        assetUlid: result.asset.ulid,
      });
    } catch (error) {
      logger.warn(
        {
          importId: data.importId,
          asset_id: result.asset.id,
          erro: error instanceof Error ? error.message : String(error),
        },
        'Nuvem: mídia importada, mas a situação não foi gravada',
      );
    }
    return 'imported';
  } catch (error) {
    for (const path of written) {
      await getStorage().delete(path);
    }
    if (error instanceof ImportRefused) {
      await finish({ state: 'failed', name, message: error.message, assetUlid: null });
      return 'failed';
    }
    if (error instanceof CloudApiError) {
      await finish({ state: 'failed', name, message: error.actionableMessage(), assetUlid: null });
      return 'failed';
    }
    logger.error({ err: error, importId: data.importId }, 'Nuvem: falha inesperada ao importar');
    await finish({
      state: 'failed',
      name,
      message: CLOUD_MESSAGES.unexpected,
      assetUlid: null,
    }).catch(() => undefined);
    throw error;
  } finally {
    if (temp !== null) {
      await rm(temp, { force: true });
    }
  }
}
