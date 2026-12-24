import 'server-only';
import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, withTransaction } from '@/server/db/client';
import { clients, galleries, galleryItems, mediaAssets } from '@/server/db/schema';
import {
  type EnqueueItem,
  enqueueMany,
  getQueue,
  getRedis,
  JobName,
  jobIdFor,
  QueueName,
  REDIS_COMMAND_TIMEOUT_MS,
  whenRedisReady,
  withTimeout,
} from '@/server/jobs/queues';
import { type Logger, logger as rootLogger } from '@/server/lib/logger';
import { getStorage } from '@/server/storage';
import { GalleryItemKind, GalleryProofStatus } from '@/shared/enums';
import { watermarkHash8 } from '@/shared/rules/galleries';
import { renderGalleryProof, WatermarkLogoMissingError } from './watermark';
import { loadWatermarkLogo } from './watermark-settings';

/**
 * Provas das galerias (ESPEC-FASES-2-4, F.7): o job `generate-gallery-proof` (fila `galleries`,
 * concorrência 1) gera a prova (1600 px com marca d'água) e a grade (480 px) de uma foto e grava
 * em `clients/<id>/galerias/<ulid da galeria>/{prova,grade}/<ulid do item>-<hash8>.webp`.
 *
 * - **Idempotente:** o `jobId` é o item + 12 caracteres do hash da marca; rodar de novo com a
 *   mesma marca regrava os mesmos arquivos. A marca mudou depois do pedido → descarta (o job da
 *   marca nova cuida). O `UPDATE` confere o hash da galeria na mesma instrução.
 * - **A prova anterior continua no ar** até a nova ficar pronta: os caminhos têm o hash, então o
 *   arquivo novo não sobrescreve o antigo, e o antigo só é apagado depois do commit.
 * - **Falhas:** defeito do arquivo (o sharp não decodifica, original sumiu) → `failed`; servidor
 *   (disco, banco, logo da marca ausente) → o job falha e a prova fica como estava (`pending`, ou
 *   a anterior no ar); a rotina reenfileira o que fica pendente há mais de 15 min.
 * - Item ou cliente que sumiu no meio do caminho → o que foi gravado é apagado.
 *
 * Vídeo não passa por aqui: a prova é o próprio export leve, e a grade usa a miniatura da
 * biblioteca.
 */

export type ProofOutcome = 'ready' | 'failed' | 'skipped';

/** Pasta da galeria no armazenamento (sai inteira na exclusão da galeria). */
export function galleryStorageFolder(clientId: number, galleryUlid: string): string {
  return `clients/${clientId}/galerias/${galleryUlid}`;
}

/** Caminhos da prova e da grade de um item para uma marca. */
export function proofPaths(
  clientId: number,
  galleryUlid: string,
  itemUlid: string,
  hash: string,
): { proof: string; grid: string } {
  const folder = galleryStorageFolder(clientId, galleryUlid);
  const name = `${itemUlid}-${watermarkHash8(hash)}.webp`;
  return { proof: `${folder}/prova/${name}`, grid: `${folder}/grade/${name}` };
}

/** Id do job da prova: item + 12 caracteres do hash (+ a tentativa da rotina, se houver). */
export function proofJobId(itemId: number, hash: string, attempt?: string): string {
  const parts: Array<string | number> = [itemId, hash.slice(0, 12)];
  if (attempt !== undefined) {
    parts.push(attempt);
  }
  return jobIdFor(JobName.GenerateGalleryProof, ...parts);
}

/** Os jobs das provas destes itens para a marca `hash` (para `enqueueMany` ou `outbox.job`). */
export function proofJobs(
  itemIds: readonly number[],
  hash: string,
  attempt?: string,
): EnqueueItem<typeof JobName.GenerateGalleryProof>[] {
  return [...new Set(itemIds)].map((itemId) => ({
    name: JobName.GenerateGalleryProof,
    payload: { itemId, watermarkHash: hash },
    options: { jobId: proofJobId(itemId, hash, attempt) },
  }));
}

/**
 * Enfileira as provas (depois do commit). Redis fora não desfaz o que foi gravado: a falha vai
 * para o log e a rotina horária reenfileira as provas que ficaram para trás.
 */
export async function enqueueGalleryProofs(
  itemIds: readonly number[],
  hash: string,
  options: { attempt?: string; logger?: Logger } = {},
): Promise<boolean> {
  if (itemIds.length === 0) {
    return true;
  }
  try {
    await enqueueMany(proofJobs(itemIds, hash, options.attempt));
    return true;
  } catch (error) {
    (options.logger ?? rootLogger).warn(
      { err: error, items: itemIds.length },
      'Não foi possível enfileirar as provas da galeria; a rotina tenta de novo',
    );
    return false;
  }
}

/**
 * Tira de "Jobs falhados" os jobs falhos da prova de um item **nesta marca** — o do caso de uso
 * (sem tentativa) e o da rotina com esta tentativa — antes de a rotina horária reenfileirar a
 * prévia parada (pendência da Fase 2, polimento): com o mesmo `jobId` ainda no conjunto dos falhos,
 * o BullMQ ignora o `add` em silêncio e a prévia ficava parada até alguém usar "Tentar de novo" na
 * Saúde do sistema. Só o job **falho** sai: o que espera, está atrasado ou em andamento fica (o
 * `add` seguinte não o duplica), e o de outra marca não é tocado. Devolve quantos saíram; Redis
 * fora lança (a rotina para a passada e tenta na hora seguinte).
 */
export async function removeFailedProofJobs(
  itemId: number,
  hash: string,
  attempt?: string,
): Promise<number> {
  await whenRedisReady(getRedis(), REDIS_COMMAND_TIMEOUT_MS);
  const queue = getQueue(QueueName.Galleries);
  const ids = new Set([proofJobId(itemId, hash)]);
  if (attempt !== undefined) {
    ids.add(proofJobId(itemId, hash, attempt));
  }
  let removed = 0;
  for (const id of ids) {
    const job = await withTimeout(queue.getJob(id), REDIS_COMMAND_TIMEOUT_MS);
    if (job === undefined || job === null) {
      continue;
    }
    if ((await withTimeout(job.getState(), REDIS_COMMAND_TIMEOUT_MS)) !== 'failed') {
      continue;
    }
    await withTimeout(job.remove(), REDIS_COMMAND_TIMEOUT_MS);
    removed += 1;
  }
  return removed;
}

/**
 * Fotos de uma galeria cuja prova não é da marca atual (`proof_watermark_hash` diferente, ou
 * nula), para refazer depois de trocar a marca ou de reativar com as provas expurgadas.
 */
export async function itemsNeedingProof(galleryId: number, hash: string): Promise<number[]> {
  const rows = await getDb()
    .select({ id: galleryItems.id })
    .from(galleryItems)
    .where(
      and(
        tenantScope(systemContext(), galleryItems.clientId),
        eq(galleryItems.galleryId, galleryId),
        eq(galleryItems.kind, GalleryItemKind.Photo),
        or(isNull(galleryItems.proofWatermarkHash), ne(galleryItems.proofWatermarkHash, hash)),
      ),
    );
  return rows.map((row) => row.id);
}

async function loadProofTarget(itemId: number) {
  const [row] = await getDb()
    .select({
      item: galleryItems,
      gallery: {
        id: galleries.id,
        ulid: galleries.ulid,
        watermark: galleries.watermark,
        watermarkHash: galleries.watermarkHash,
        watermarkOnGrid: galleries.watermarkOnGrid,
      },
      asset: {
        localPath: mediaAssets.localPath,
        deletedAt: mediaAssets.deletedAt,
      },
    })
    .from(galleryItems)
    .innerJoin(galleries, eq(galleries.id, galleryItems.galleryId))
    .innerJoin(mediaAssets, eq(mediaAssets.id, galleryItems.mediaAssetId))
    .innerJoin(clients, and(eq(clients.id, galleryItems.clientId), isNull(clients.deletedAt)))
    .where(and(tenantScope(systemContext(), galleryItems.clientId), eq(galleryItems.id, itemId)))
    .limit(1);
  return row;
}

/** Condição do `UPDATE`: a galeria do item ainda tem a marca pedida. */
function galleryStillHas(hash: string) {
  return sql`(select ${galleries.watermarkHash} from ${galleries} where ${galleries.id} = ${galleryItems.galleryId}) = ${hash}`;
}

async function markProofFailed(itemId: number, hash: string): Promise<void> {
  await getDb()
    .update(galleryItems)
    .set({ proofStatus: GalleryProofStatus.Failed, updatedAt: new Date() })
    .where(and(eq(galleryItems.id, itemId), galleryStillHas(hash)));
}

/** Gera e grava a prova e a grade de uma foto (o processador do job). */
export async function generateGalleryProof(
  itemId: number,
  hash: string,
  log: Logger = rootLogger,
): Promise<ProofOutcome> {
  const target = await loadProofTarget(itemId);
  if (target === undefined) {
    return 'skipped';
  }
  const { item, gallery, asset } = target;
  if (gallery.watermarkHash !== hash) {
    // A marca mudou depois do pedido: o job da marca nova faz a prova.
    return 'skipped';
  }
  if (item.kind !== GalleryItemKind.Photo) {
    return 'skipped';
  }
  if (
    item.proofStatus === GalleryProofStatus.Ready &&
    item.proofWatermarkHash === hash &&
    item.proofPath !== null &&
    item.gridPath !== null
  ) {
    return 'skipped';
  }

  const storage = getStorage();
  if (
    asset.deletedAt !== null ||
    asset.localPath === null ||
    (await storage.stat(asset.localPath)) === null
  ) {
    log.warn({ item: item.ulid }, 'Foto da galeria sem original no disco: prova não gerada');
    await markProofFailed(item.id, hash);
    return 'failed';
  }

  let logo: Buffer | null = null;
  if (gallery.watermark.kind === 'logo') {
    logo = await loadWatermarkLogo(gallery.watermark.logoSha256);
    if (logo === null) {
      // Problema de configuração, não da foto: a prova fica como estava e o job falha.
      throw new WatermarkLogoMissingError();
    }
  }

  let rendered: Awaited<ReturnType<typeof renderGalleryProof>>;
  try {
    rendered = await renderGalleryProof({
      source: storage.absolutePath(asset.localPath),
      itemUlid: item.ulid,
      config: gallery.watermark,
      logo,
      watermarkOnGrid: gallery.watermarkOnGrid,
    });
  } catch (error) {
    log.warn({ err: error, item: item.ulid }, 'Não foi possível preparar a prova da foto');
    await markProofFailed(item.id, hash);
    return 'failed';
  }

  const paths = proofPaths(item.clientId, gallery.ulid, item.ulid, hash);
  await storage.write(paths.proof, rendered.proof);
  await storage.write(paths.grid, rendered.grid);

  const outcome = await withTransaction(async (tx) => {
    const [before] = await tx
      .select({ proofPath: galleryItems.proofPath, gridPath: galleryItems.gridPath })
      .from(galleryItems)
      .where(eq(galleryItems.id, item.id))
      .for('update')
      .limit(1);
    if (before === undefined) {
      return { updated: false as const, current: null };
    }
    const updated = await tx
      .update(galleryItems)
      .set({
        proofPath: paths.proof,
        gridPath: paths.grid,
        proofWidth: rendered.width,
        proofHeight: rendered.height,
        proofWatermarkHash: hash,
        proofStatus: GalleryProofStatus.Ready,
        updatedAt: new Date(),
      })
      .where(and(eq(galleryItems.id, item.id), galleryStillHas(hash)))
      .returning({ id: galleryItems.id });
    return updated.length === 0
      ? { updated: false as const, current: before }
      : { updated: true as const, previous: before };
  });

  if (!outcome.updated) {
    // Item excluído ou marca trocada no meio: o que foi gravado não serve (sem apagar o
    // arquivo que, por acaso, já seja o atual do item).
    const keep = new Set([outcome.current?.proofPath, outcome.current?.gridPath]);
    for (const written of [paths.proof, paths.grid]) {
      if (!keep.has(written)) {
        await storage.delete(written);
      }
    }
    return 'skipped';
  }
  for (const old of [outcome.previous.proofPath, outcome.previous.gridPath]) {
    if (old !== null && old !== paths.proof && old !== paths.grid) {
      await storage.delete(old);
    }
  }
  return 'ready';
}

/** Resumo das provas de uma galeria (publicar, aba Fotos, progresso das prévias refeitas). */
export async function proofCounts(
  galleryId: number,
  hash: string,
): Promise<{ total: number; pending: number; failed: number; current: number }> {
  const rows = await getDb()
    .select({ status: galleryItems.proofStatus, proofHash: galleryItems.proofWatermarkHash })
    .from(galleryItems)
    .where(
      and(
        tenantScope(systemContext(), galleryItems.clientId),
        eq(galleryItems.galleryId, galleryId),
        inArray(galleryItems.kind, [GalleryItemKind.Photo, GalleryItemKind.Video]),
      ),
    );
  let pending = 0;
  let failed = 0;
  let current = 0;
  for (const row of rows) {
    if (row.status === GalleryProofStatus.Pending) pending++;
    if (row.status === GalleryProofStatus.Failed) failed++;
    if (
      row.status === GalleryProofStatus.Ready &&
      (row.proofHash === hash || row.proofHash === null)
    )
      current++;
  }
  return { total: rows.length, pending, failed, current };
}
