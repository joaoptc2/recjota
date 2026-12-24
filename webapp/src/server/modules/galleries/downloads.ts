import 'server-only';
import { createWriteStream } from 'node:fs';
import { rm, statfs } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { ZipArchive } from 'archiver';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { RATE_LIMITS, throttle } from '@/server/auth/rate-limit';
import type { RequestContext } from '@/server/authz/context';
import { galleryDownloadPolicy } from '@/server/authz/policies';
import { assertCan, isAgency } from '@/server/authz/policy';
import { type DbOrTx, getDb, type Transaction, withTransaction } from '@/server/db/client';
import {
  clients,
  galleries,
  galleryDownloads,
  galleryItems,
  galleryReviewers,
  mediaAssets,
} from '@/server/db/schema';
import { enqueue, JobName, jobIdFor } from '@/server/jobs/queues';
import { type Env, getEnv } from '@/server/lib/env';
import {
  ConflictError,
  describeWait,
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  ServiceUnavailableError,
} from '@/server/lib/errors';
import type { RequestEvidence } from '@/server/lib/evidence';
import { type Logger, logger as rootLogger } from '@/server/lib/logger';
import { isUlid } from '@/server/lib/ulid';
import { appendStoredFile } from '@/server/lib/zip-stream';
import { displayTimezone } from '@/server/modules/clients/queries';
import { getAgencyBranding } from '@/server/modules/settings/agency';
import { getStorage } from '@/server/storage';
import { GalleryDownloadStatus, GalleryEventKind, GalleryStatus } from '@/shared/enums';
import {
  GALLERY_LIMITS,
  GALLERY_MESSAGES,
  galleryDeliverySource,
  ZIP64_THRESHOLD_BYTES,
  zipEntryName,
  zipHasRoom,
  zipRequiredFreeBytes,
} from '@/shared/rules/galleries';
import { type GalleryAccess, resolveGalleryActor } from './access';
import { recordGalleryEvent } from './activity';
import type { GalleryFile } from './delivery';
import { resolveVisitorSession } from './delivery';
import { galleryAudience, sendAudienceMail } from './notify';
import { galleryStorageFolder } from './proofs';
import { assertClientActive, findGalleryByUlid, type GalleryRow } from './records';

/**
 * O .zip das fotos liberadas (ESPEC-FASES-2-4, F.5.2 `requestGalleryZip`, F.7 e G-D18): um por
 * versão liberada (`release_version`), só com as liberadas (a editada, senão o original, byte a
 * byte, `store`, sem marca d'água), montado pelo job `build-gallery-zip` na fila `deliveries` e
 * guardado 7 dias em `clients/<id>/galerias/<galeria>/zip/<pedido>.zip`. O unique parcial
 * `(gallery_id, release_version) where status in ('pending','ready')` faz dois pedidos ao mesmo
 * tempo virarem um. Liberar de novo expira o .zip velho (`expireActiveDownloads`) e o job que
 * ainda montava o velho descarta o arquivo no fim (o `UPDATE … WHERE status = 'pending'` não acha
 * nada). Falha → `failed` com a mensagem da tela e o job vai para "Jobs falhados" ("Tentar de
 * novo" reabre o pedido, `reopenFailedGalleryZip`).
 */

/** Sobra por entrada no .zip (cabeçalho local + central + ZIP64), para a estimativa. */
const ZIP_ENTRY_OVERHEAD_BYTES = 256;

export type ZipAccess =
  | GalleryAccess
  | { kind: 'session'; ctx: RequestContext; galleryUlid: string };

export interface ZipRequestResult {
  downloadUlid: string;
  status: GalleryDownloadStatus;
  /** Já existia um pedido para esta liberação (nada novo foi enfileirado). */
  existing: boolean;
  message: string;
}

interface ZipActor {
  gallery: GalleryRow;
  client: { id: number; ulid: string; name: string; timezone: string | null };
  reviewerId: number | null;
  userId: number | null;
  agency: boolean;
  /** Quem pede recebe o aviso por e-mail quando o .zip fica pronto. */
  hasEmail: boolean;
}

/** Quem pede: visitante (sessão do link), usuário do portal ou da agência (`download`). */
async function zipActor(access: ZipAccess, now: Date): Promise<ZipActor> {
  if (access.kind === 'session') {
    const gallery = await findGalleryByUlid(access.galleryUlid);
    const client = await assertClientActive(getDb(), gallery.clientId);
    assertCan(access.ctx, galleryDownloadPolicy, 'request', { gallery });
    const agency = isAgency(access.ctx);
    if (!agency) {
      const expired = gallery.expiresAt !== null && gallery.expiresAt.getTime() <= now.getTime();
      if (!GalleryStatus.isLive(gallery.status) || expired) {
        throw new ForbiddenError(GALLERY_MESSAGES.selectionNotOpen);
      }
    }
    const userId = access.ctx.user?.id ?? null;
    const [reviewer] =
      userId === null || agency
        ? []
        : await getDb()
            .select({ id: galleryReviewers.id })
            .from(galleryReviewers)
            .where(
              and(eq(galleryReviewers.galleryId, gallery.id), eq(galleryReviewers.userId, userId)),
            )
            .limit(1);
    return {
      gallery,
      client,
      reviewerId: reviewer?.id ?? null,
      userId,
      agency,
      hasEmail: !agency && reviewer !== undefined,
    };
  }
  const actor = await resolveGalleryActor(access, now);
  return {
    gallery: actor.gallery,
    client: actor.client,
    reviewerId: actor.reviewer.id,
    userId: actor.userId,
    agency: false,
    hasEmail: actor.email !== null,
  };
}

interface ReleasedFile {
  itemId: number;
  path: string;
  filename: string;
  size: number;
}

/**
 * As liberadas com o arquivo entregue (editada não excluída, senão o original), na ordem da grade.
 * Vídeo entregue pelo link `https://` do master fica de fora (`linkOnly`): o export leve guardado
 * na biblioteca não é o arquivo final (revisão G13-03).
 */
async function releasedFiles(
  db: DbOrTx,
  gallery: Pick<GalleryRow, 'id' | 'clientId'>,
): Promise<{ files: ReleasedFile[]; linkOnly: number }> {
  const finalAsset = alias(mediaAssets, 'final_asset');
  const rows = await db
    .select({
      itemId: galleryItems.id,
      externalFinalUrl: galleryItems.externalFinalUrl,
      originalPath: mediaAssets.localPath,
      originalName: mediaAssets.filename,
      originalSize: mediaAssets.sizeBytes,
      originalDeleted: mediaAssets.deletedAt,
      finalPath: finalAsset.localPath,
      finalName: finalAsset.filename,
      finalSize: finalAsset.sizeBytes,
      finalDeleted: finalAsset.deletedAt,
    })
    .from(galleryItems)
    .innerJoin(mediaAssets, eq(mediaAssets.id, galleryItems.mediaAssetId))
    .leftJoin(
      finalAsset,
      and(
        eq(finalAsset.id, galleryItems.finalMediaAssetId),
        eq(finalAsset.clientId, galleryItems.clientId),
      ),
    )
    .where(
      and(
        eq(galleryItems.galleryId, gallery.id),
        eq(galleryItems.clientId, gallery.clientId),
        isNotNull(galleryItems.releasedAt),
      ),
    )
    .orderBy(asc(galleryItems.position), asc(galleryItems.id));
  const files: ReleasedFile[] = [];
  let linkOnly = 0;
  for (const row of rows) {
    const source = galleryDeliverySource({
      hasValidFinal: row.finalPath !== null && row.finalDeleted === null,
      externalFinalUrl: row.externalFinalUrl,
    });
    if (source === 'link') {
      linkOnly++;
      continue;
    }
    const useFinal = source === 'final';
    const path = useFinal ? row.finalPath : row.originalDeleted === null ? row.originalPath : null;
    if (path === null) {
      // Original fora da biblioteca (excluído): não entra no .zip.
      continue;
    }
    files.push({
      itemId: row.itemId,
      path,
      filename: (useFinal ? row.finalName : row.originalName) ?? 'foto',
      size: Number((useFinal ? row.finalSize : row.originalSize) ?? 0),
    });
  }
  return { files, linkOnly };
}

/** Tamanho estimado do .zip (arquivos + cabeçalhos de cada entrada + fim do diretório). */
function estimateZipBytes(files: readonly ReleasedFile[]): number {
  return files.reduce(
    (total, file) => total + file.size + ZIP_ENTRY_OVERHEAD_BYTES + file.filename.length * 2,
    22,
  );
}

/** Nada para juntar: o motivo (só vídeos por link, ou nada liberado) com o próximo passo. */
function nothingToZip(linkOnly: number, agency: boolean, agencyName: string): ConflictError {
  if (linkOnly > 0) {
    return new ConflictError(GALLERY_MESSAGES.zipOnlyLinks);
  }
  return new ConflictError(
    agency
      ? GALLERY_MESSAGES.zipNothingReleasedAgency
      : GALLERY_MESSAGES.zipNothingReleased(agencyName),
  );
}

/**
 * Reserva de disco livre do .zip além da estimativa: a de produção (5 GiB, `GALLERY_LIMITS`), salvo
 * no servidor do e2e (`E2E_GALLERY_ZIP_DISK_RESERVE_BYTES`, que o env.ts recusa em produção).
 */
export function zipDiskReserveBytes(
  value: Pick<Env, 'E2E_GALLERY_ZIP_DISK_RESERVE_BYTES'> = getEnv(),
): number {
  return value.E2E_GALLERY_ZIP_DISK_RESERVE_BYTES ?? GALLERY_LIMITS.zipDiskReserveBytes;
}

/** Bytes livres no volume do `STORAGE_PATH`. */
export async function storageFreeBytes(): Promise<number> {
  const info = await statfs(getEnv().STORAGE_PATH);
  return Number(info.bavail) * Number(info.bsize);
}

async function throttleZip(galleryUlid: string): Promise<void> {
  try {
    await throttle(RATE_LIMITS.galleryZip, `galeria:${galleryUlid}`);
  } catch (error) {
    if (error instanceof RateLimitedError) {
      throw new RateLimitedError(
        error.retryAfterSeconds,
        GALLERY_MESSAGES.rateLimited(describeWait(Math.max(1, error.retryAfterSeconds))),
      );
    }
    throw error;
  }
}

async function activeDownload(db: DbOrTx, gallery: Pick<GalleryRow, 'id' | 'releaseVersion'>) {
  const [row] = await db
    .select()
    .from(galleryDownloads)
    .where(
      and(
        eq(galleryDownloads.galleryId, gallery.id),
        eq(galleryDownloads.releaseVersion, gallery.releaseVersion),
        inArray(galleryDownloads.status, [
          GalleryDownloadStatus.Pending,
          GalleryDownloadStatus.Ready,
        ]),
      ),
    )
    .limit(1);
  return row;
}

function zipMessage(status: GalleryDownloadStatus, hasEmail: boolean): string {
  if (status === GalleryDownloadStatus.Ready) {
    return 'O arquivo .zip está pronto. Toque em "Baixar todas" para salvar.';
  }
  return hasEmail ? GALLERY_MESSAGES.zipPreparing : GALLERY_MESSAGES.zipPreparingNoEmail;
}

/**
 * "Baixar todas" (F.5.2): `download`, ≥ 1 liberada, galeria não encerrada, 5 por hora por galeria,
 * estimativa ≤ 8 GiB e disco livre ≥ estimativa × 1,1 + 5 GiB. Pedido já existente para a mesma
 * liberação → devolve o mesmo (sem enfileirar de novo).
 */
export async function requestGalleryZip(
  access: ZipAccess,
  options: {
    now?: Date;
    meta?: RequestEvidence;
    freeBytes?: () => Promise<number>;
    logger?: Logger;
  } = {},
): Promise<ZipRequestResult> {
  const now = options.now ?? new Date();
  const log = options.logger ?? rootLogger;
  const actor = await zipActor(access, now);
  const { gallery } = actor;
  const agency = (await getAgencyBranding()).name;
  if (gallery.status === GalleryStatus.Closed) {
    throw new ConflictError(GALLERY_MESSAGES.zipClosed(agency));
  }
  const existing = await activeDownload(getDb(), gallery);
  if (existing !== undefined) {
    return {
      downloadUlid: existing.ulid,
      status: existing.status,
      existing: true,
      message: zipMessage(existing.status, actor.hasEmail),
    };
  }
  await throttleZip(gallery.ulid);
  const released = await releasedFiles(getDb(), gallery);
  if (released.files.length === 0) {
    throw nothingToZip(released.linkOnly, actor.agency, agency);
  }
  const estimated = estimateZipBytes(released.files);
  if (estimated > GALLERY_LIMITS.zipMaxBytes) {
    throw new ConflictError(GALLERY_MESSAGES.zipTooLarge);
  }
  let free: number;
  try {
    free = await (options.freeBytes ?? storageFreeBytes)();
  } catch (error) {
    log.warn({ err: error }, 'Espaço em disco ilegível para o .zip da galeria');
    free = 0;
  }
  const reserve = zipDiskReserveBytes();
  if (!zipHasRoom(free, estimated, reserve)) {
    log.warn(
      {
        gallery_ulid: gallery.ulid,
        estimated,
        free,
        required: zipRequiredFreeBytes(estimated, reserve),
      },
      'Sem espaço em disco para montar o .zip da galeria',
    );
    throw new ServiceUnavailableError(GALLERY_MESSAGES.zipNoDisk(agency));
  }

  const created = await withTransaction(async (tx) => {
    // A liberação pode ter mudado desde a leitura acima (revisão G13-07): relê a versão com
    // FOR SHARE (espera um `releaseDownloads` em curso e o impede até o commit) e, se mudou,
    // refaz a lista para o pedido nascer na versão atual em vez de expirar sem aviso.
    const [locked] = await tx
      .select({ releaseVersion: galleries.releaseVersion, status: galleries.status })
      .from(galleries)
      .where(eq(galleries.id, gallery.id))
      .for('share')
      .limit(1);
    if (locked === undefined) {
      throw new NotFoundError(GALLERY_MESSAGES.galleryNotFound);
    }
    if (locked.status === GalleryStatus.Closed) {
      throw new ConflictError(GALLERY_MESSAGES.zipClosed(agency));
    }
    const target = { id: gallery.id, releaseVersion: locked.releaseVersion };
    let files = released.files;
    let estimatedBytes = estimated;
    if (locked.releaseVersion !== gallery.releaseVersion) {
      const already = await activeDownload(tx, target);
      if (already !== undefined) {
        return { row: already, fresh: false };
      }
      const fresh = await releasedFiles(tx, gallery);
      if (fresh.files.length === 0) {
        throw nothingToZip(fresh.linkOnly, actor.agency, agency);
      }
      files = fresh.files;
      estimatedBytes = estimateZipBytes(files);
      if (estimatedBytes > GALLERY_LIMITS.zipMaxBytes) {
        throw new ConflictError(GALLERY_MESSAGES.zipTooLarge);
      }
    }
    const [row] = await tx
      .insert(galleryDownloads)
      .values({
        clientId: gallery.clientId,
        galleryId: gallery.id,
        releaseVersion: locked.releaseVersion,
        status: GalleryDownloadStatus.Pending,
        itemCount: files.length,
        estimatedBytes,
        requestedByReviewerId: actor.reviewerId,
        requestedByUserId: actor.userId,
      })
      .onConflictDoNothing({
        target: [galleryDownloads.galleryId, galleryDownloads.releaseVersion],
        where: sql`status in ('pending', 'ready')`,
      })
      .returning();
    if (row === undefined) {
      return { row: await activeDownload(tx, target), fresh: false };
    }
    await recordGalleryEvent(tx, {
      gallery,
      kind: GalleryEventKind.ZipRequested,
      reviewerId: actor.reviewerId,
      userId: actor.userId,
      meta: options.meta ?? null,
      details: { items: files.length },
    });
    await assertClientActive(tx, gallery.clientId);
    return { row, fresh: true };
  });
  if (created.row === undefined) {
    // Outro pedido terminou e expirou no meio: o próximo clique cria de novo.
    throw new ConflictError(
      actor.agency ? GALLERY_MESSAGES.zipChangedAgency : GALLERY_MESSAGES.zipChanged,
    );
  }
  if (created.fresh) {
    await enqueue(
      JobName.BuildGalleryZip,
      { downloadId: created.row.id },
      { jobId: jobIdFor(JobName.BuildGalleryZip, created.row.id) },
    );
  }
  return {
    downloadUlid: created.row.ulid,
    status: created.row.status,
    existing: !created.fresh,
    message: zipMessage(created.row.status, actor.hasEmail),
  };
}

/** Expira os .zip ativos de uma galeria (liberação nova ou editada trocada); devolve os arquivos. */
export async function expireActiveDownloads(
  tx: Transaction,
  galleryId: number,
  now: Date,
): Promise<string[]> {
  const rows = await tx
    .update(galleryDownloads)
    .set({ status: GalleryDownloadStatus.Expired, updatedAt: now })
    .where(
      and(
        eq(galleryDownloads.galleryId, galleryId),
        inArray(galleryDownloads.status, [
          GalleryDownloadStatus.Pending,
          GalleryDownloadStatus.Ready,
        ]),
      ),
    )
    .returning({ path: galleryDownloads.path });
  return rows.map((row) => row.path).filter((path): path is string => path !== null);
}

/** Apaga os arquivos dos .zip expirados (depois do commit; falha só vai para o log). */
export async function removeDownloadFiles(paths: readonly string[], log: Logger = rootLogger) {
  for (const path of paths) {
    try {
      await getStorage().delete(path);
    } catch (error) {
      log.warn({ err: error }, 'Não foi possível apagar o .zip expirado da galeria');
    }
  }
}

/** Caminho do .zip no storage. */
export function zipStoragePath(
  clientId: number,
  galleryUlid: string,
  downloadUlid: string,
): string {
  return `${galleryStorageFolder(clientId, galleryUlid)}/zip/${downloadUlid}.zip`;
}

async function markFailed(downloadId: number, now: Date): Promise<void> {
  await getDb()
    .update(galleryDownloads)
    .set({
      status: GalleryDownloadStatus.Failed,
      errorMessage: GALLERY_MESSAGES.zipFailed,
      finishedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(galleryDownloads.id, downloadId),
        eq(galleryDownloads.status, GalleryDownloadStatus.Pending),
      ),
    );
}

export interface BuildZipResult {
  status: 'ready' | 'skipped' | 'expired';
  summary: string;
}

/**
 * Processador de `build-gallery-zip`: monta o .zip num temporário (`store`, ZIP64 acima de 4 GiB),
 * move para o lugar final e marca `ready` só se o pedido ainda estiver `pending` (senão apaga o
 * arquivo); avisa quem pediu por e-mail (`gallery-zip-ready`). Erro → `failed` e relança (o job
 * aparece em "Jobs falhados").
 */
export async function buildGalleryZip(
  downloadId: number,
  log: Logger = rootLogger,
  options: { now?: () => Date } = {},
): Promise<BuildZipResult> {
  const clock = options.now ?? (() => new Date());
  const [row] = await getDb()
    .select({ download: galleryDownloads, gallery: galleries, clientDeletedAt: clients.deletedAt })
    .from(galleryDownloads)
    .innerJoin(galleries, eq(galleries.id, galleryDownloads.galleryId))
    .innerJoin(clients, eq(clients.id, galleryDownloads.clientId))
    .where(eq(galleryDownloads.id, downloadId))
    .limit(1);
  if (row === undefined || row.download.status !== GalleryDownloadStatus.Pending) {
    return { status: 'skipped', summary: 'Pedido de .zip já resolvido (ou excluído).' };
  }
  const { download, gallery } = row;
  if (row.clientDeletedAt !== null || gallery.releaseVersion !== download.releaseVersion) {
    await getDb()
      .update(galleryDownloads)
      .set({ status: GalleryDownloadStatus.Expired, updatedAt: clock() })
      .where(
        and(
          eq(galleryDownloads.id, download.id),
          eq(galleryDownloads.status, GalleryDownloadStatus.Pending),
        ),
      );
    return { status: 'expired', summary: 'A liberação mudou: o pedido de .zip expirou.' };
  }
  await getDb()
    .update(galleryDownloads)
    .set({ startedAt: clock(), updatedAt: clock() })
    .where(eq(galleryDownloads.id, download.id));

  const storage = getStorage();
  const temporary = await storage.temporaryPath('galeria-zip', 'zip');
  const finalPath = zipStoragePath(gallery.clientId, gallery.ulid, download.ulid);
  let moved = false;
  try {
    const { files } = await releasedFiles(getDb(), gallery);
    if (files.length === 0) {
      throw new Error('Nenhuma foto liberada com arquivo no servidor para o .zip.');
    }
    const total = files.reduce((sum, file) => sum + file.size, 0);
    const archive = new ZipArchive({ store: true, forceZip64: total > ZIP64_THRESHOLD_BYTES });
    archive.on('warning', (warning) => log.warn({ err: warning }, '.zip da galeria: aviso'));
    const written = pipeline(archive, createWriteStream(temporary, { flags: 'wx' }));
    try {
      const taken = new Set<string>();
      for (const file of files) {
        const appended = await appendStoredFile(
          archive,
          file.path,
          zipEntryName(file.filename, taken),
        );
        if (!appended) {
          throw new Error(
            `Arquivo de uma foto liberada não está no servidor (item ${file.itemId}).`,
          );
        }
      }
      // O arquivo pronto é o fim do `pipeline` (o `close` do archiver pode chegar antes da
      // promessa do `finalize`: aqui não é cancelamento, a saída é um arquivo).
      await Promise.all([archive.finalize(), written]);
    } catch (error) {
      archive.destroy();
      await written.catch(() => undefined);
      throw error;
    }
    await storage.moveIn(temporary, finalPath);
    moved = true;
    const finishedAt = clock();
    const sizeBytes = (await storage.stat(finalPath))?.size ?? 0;
    const [ready] = await getDb()
      .update(galleryDownloads)
      .set({
        status: GalleryDownloadStatus.Ready,
        path: finalPath,
        sizeBytes,
        finishedAt,
        expiresAt: new Date(finishedAt.getTime() + GALLERY_LIMITS.zipTtlDays * 24 * 60 * 60 * 1000),
        errorMessage: null,
        updatedAt: finishedAt,
      })
      .where(
        and(
          eq(galleryDownloads.id, download.id),
          eq(galleryDownloads.status, GalleryDownloadStatus.Pending),
        ),
      )
      .returning();
    if (ready === undefined) {
      await storage.delete(finalPath);
      return {
        status: 'expired',
        summary: 'A liberação mudou durante a montagem: .zip descartado.',
      };
    }
    await notifyZipReady(ready, gallery, log);
    return { status: 'ready', summary: `.zip pronto com ${files.length} arquivo(s).` };
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    if (moved) {
      await storage.delete(finalPath).catch(() => undefined);
    }
    await markFailed(download.id, clock()).catch((markError: unknown) =>
      log.error({ err: markError }, 'Não foi possível marcar o .zip da galeria como falho'),
    );
    log.error({ err: error, download_id: download.id }, 'Falha ao montar o .zip da galeria');
    throw error;
  }
}

async function notifyZipReady(
  download: typeof galleryDownloads.$inferSelect,
  gallery: GalleryRow,
  log: Logger,
): Promise<void> {
  try {
    const reviewerIds: number[] = [];
    if (download.requestedByReviewerId !== null) {
      reviewerIds.push(download.requestedByReviewerId);
    }
    if (reviewerIds.length === 0) {
      return;
    }
    const client = await assertClientActive(getDb(), gallery.clientId);
    const audience = await galleryAudience(getDb(), gallery, { reviewerIds });
    await sendAudienceMail(
      'gallery-zip-ready',
      audience,
      (person) => ({
        recipientName: person.name,
        clientName: client.name,
        galleryTitle: gallery.title,
        galleryUlid: gallery.ulid,
        sizeBytes: download.sizeBytes ?? 0,
        expiresAt: (download.expiresAt ?? new Date()).toISOString(),
        timezone: displayTimezone(client.timezone),
        galleryUrl: person.url,
      }),
      { clientUlid: client.ulid, galleryUlid: gallery.ulid },
    );
  } catch (error) {
    log.warn({ err: error }, '.zip pronto, mas o aviso por e-mail não saiu');
  }
}

/**
 * "Tentar de novo" num `build-gallery-zip` falhado: reabre o pedido (`failed` → `pending`) se a
 * liberação ainda é a dele e não há outro .zip ativo; senão `resolved` (o job só sai da lista).
 */
export async function reopenFailedGalleryZip(
  downloadId: number,
  now: Date = new Date(),
): Promise<'reopened' | 'resolved'> {
  const reopened = await getDb()
    .update(galleryDownloads)
    .set({
      status: GalleryDownloadStatus.Pending,
      errorMessage: null,
      startedAt: null,
      finishedAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(galleryDownloads.id, downloadId),
        eq(galleryDownloads.status, GalleryDownloadStatus.Failed),
        sql`${galleryDownloads.releaseVersion} = (select release_version from galleries where galleries.id = ${galleryDownloads.galleryId})`,
        sql`not exists (select 1 from gallery_downloads other where other.gallery_id = ${galleryDownloads.galleryId} and other.release_version = ${galleryDownloads.releaseVersion} and other.status in ('pending', 'ready') and other.id <> ${galleryDownloads.id})`,
      ),
    )
    .returning({ id: galleryDownloads.id });
  return reopened.length > 0 ? 'reopened' : 'resolved';
}

/**
 * O .zip pronto para baixar: do visitante (cookie da pessoa) ou de quem tem sessão
 * (`galleryDownloadPolicy.view`). Pronto, não vencido, da liberação atual e da mesma galeria e
 * cliente; senão 404 (o visitante) ou 404/403 (sessão). O começo do download vira evento.
 */
export async function resolveZipDownload(
  access:
    | { kind: 'visitor'; reviewerUlid: string; sessionValue: string | null | undefined }
    | { kind: 'session'; ctx: RequestContext },
  downloadUlid: string,
  options: { starts?: boolean; meta?: RequestEvidence; now?: Date } = {},
): Promise<GalleryFile> {
  const now = options.now ?? new Date();
  if (!isUlid(downloadUlid)) {
    throw new NotFoundError(GALLERY_MESSAGES.downloadNotReady);
  }
  let reviewerId: number | null = null;
  let userId: number | null = null;
  let galleryRow: GalleryRow;
  let download: typeof galleryDownloads.$inferSelect | undefined;
  if (access.kind === 'visitor') {
    const session = await resolveVisitorSession(access.reviewerUlid, access.sessionValue, now);
    galleryRow = session.gallery;
    reviewerId = session.reviewer.id;
    [download] = await getDb()
      .select()
      .from(galleryDownloads)
      .where(
        and(
          eq(galleryDownloads.ulid, downloadUlid),
          eq(galleryDownloads.galleryId, session.gallery.id),
          eq(galleryDownloads.clientId, session.gallery.clientId),
        ),
      )
      .limit(1);
  } else {
    const [row] = await getDb()
      .select({
        download: galleryDownloads,
        gallery: galleries,
        clientDeletedAt: clients.deletedAt,
      })
      .from(galleryDownloads)
      .innerJoin(galleries, eq(galleries.id, galleryDownloads.galleryId))
      .innerJoin(clients, eq(clients.id, galleryDownloads.clientId))
      .where(eq(galleryDownloads.ulid, downloadUlid))
      .limit(1);
    if (row === undefined || row.clientDeletedAt !== null) {
      throw new NotFoundError(GALLERY_MESSAGES.downloadNotReady);
    }
    assertCan(access.ctx, galleryDownloadPolicy, 'view', { gallery: row.gallery });
    galleryRow = row.gallery;
    download = row.download;
    if (!isAgency(access.ctx)) {
      const expired =
        row.gallery.expiresAt !== null && row.gallery.expiresAt.getTime() <= now.getTime();
      if (!GalleryStatus.isLive(row.gallery.status) || expired) {
        throw new ForbiddenError(GALLERY_MESSAGES.selectionNotOpen);
      }
      userId = access.ctx.user?.id ?? null;
    }
  }
  if (
    download === undefined ||
    download.status !== GalleryDownloadStatus.Ready ||
    download.path === null ||
    download.releaseVersion !== galleryRow.releaseVersion ||
    (download.expiresAt !== null && download.expiresAt.getTime() <= now.getTime())
  ) {
    throw new NotFoundError(GALLERY_MESSAGES.downloadNotReady);
  }
  const info = await getStorage().stat(download.path);
  if (info === null) {
    throw new NotFoundError(GALLERY_MESSAGES.downloadNotReady);
  }
  if (options.starts && (reviewerId !== null || userId !== null)) {
    await recordGalleryEvent(getDb(), {
      gallery: galleryRow,
      kind: GalleryEventKind.ZipDownloaded,
      reviewerId,
      userId,
      meta: options.meta ?? null,
    }).catch((error: unknown) =>
      rootLogger.warn({ err: error }, 'Download do .zip sem o registro na atividade'),
    );
  }
  const safeTitle = galleryRow.title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'galeria';
  return {
    relativePath: download.path,
    info,
    contentType: 'application/zip',
    filename: `${safeTitle}.zip`,
  };
}
