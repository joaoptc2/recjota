import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { mediaAssets } from '@/server/db/schema';
import { enqueue, JobName, jobIdFor } from '@/server/jobs/queues';
import { type Logger, logger as rootLogger } from '@/server/lib/logger';
import { sweepOrphanClientFolders } from '@/server/modules/lgpd/erase';
import { getStorage } from '@/server/storage';
import { MediaProcessingStatus } from '@/shared/enums';
import { isVideoMime, MEDIA_DERIVATIVES } from '@/shared/rules/media';
import { extractVideoFrame, MediaReadError, probeVideo, renderDerivatives } from './media-tools';
import { listStalePendingAssets } from './queries';
import { derivativeRelativePath } from './rules';

/**
 * Jobs do worker do módulo de mídia (fila `default`):
 *
 * - `generate-media-derivatives`: miniatura (320 px, q72) e preview (1080 px,
 *   q82) em WebP; em vídeo, a partir de um quadro de capa tirado com o
 *   ffmpeg. Idempotente: só age sobre mídia `pending`, grava os arquivos de
 *   forma atômica com nome fixo pelo ULID e marca `ready` com um UPDATE
 *   condicional. O que é defeito do arquivo (o sharp não decodifica, o
 *   ffprobe/ffmpeg sai com erro ou passa do tempo limite, original sumiu)
 *   marca `failed`: a mídia continua na biblioteca, sem miniatura, e a tela
 *   diz para excluir e enviar de novo. O que é do servidor (ffmpeg/ffprobe
 *   fora do PATH do worker, falha ao gravar no disco ou no banco) faz o job
 *   falhar sem marcar nada: a mídia fica `pending` e a limpeza horária
 *   reenfileira, e ela se resolve sozinha quando o servidor volta ao normal.
 *   Mídia excluída no meio do caminho tem os derivados apagados.
 * - `cleanup-temp-media` (agendamento `limpar-temporarios`, de hora em
 *   hora): apaga de `STORAGE_PATH/tmp` o que não muda há 6 h (envio
 *   interrompido, temporário esquecido) e reenfileira as mídias que ficaram
 *   `pending` (o enfileiramento falhou no envio, ou o worker morreu); por
 *   fim, recolhe as pastas `clients/{id}` de cliente excluído que a exclusão
 *   definitiva não conseguiu apagar (`sweepOrphanClientFolders`, §30).
 */

/** Temporários sem mudança há mais que isto saem na limpeza horária. */
export const TEMP_FILES_TTL_MS = 6 * 60 * 60 * 1000;

/** Mídia `pending` há mais que isto é reenfileirada pela limpeza horária. */
export const STALE_PENDING_MS = 15 * 60 * 1000;

export type DerivativesOutcome = 'ready' | 'failed' | 'skipped';

/** Enfileira os derivados de uma mídia recém-enviada (id fixo: não duplica). */
export async function enqueueDerivatives(assetId: number, attempt?: string): Promise<void> {
  const parts: Array<string | number> = attempt === undefined ? [assetId] : [assetId, attempt];
  await enqueue(
    JobName.GenerateMediaDerivatives,
    { assetId },
    { jobId: jobIdFor(JobName.GenerateMediaDerivatives, ...parts) },
  );
}

async function loadAsset(assetId: number) {
  const [asset] = await getDb()
    .select()
    .from(mediaAssets)
    .where(and(tenantScope(systemContext(), mediaAssets.clientId), eq(mediaAssets.id, assetId)))
    .limit(1);
  return asset;
}

async function markFailed(assetId: number): Promise<void> {
  await getDb()
    .update(mediaAssets)
    .set({ processingStatus: MediaProcessingStatus.Failed })
    .where(
      and(
        eq(mediaAssets.id, assetId),
        eq(mediaAssets.processingStatus, MediaProcessingStatus.Pending),
      ),
    );
}

/** Gera e grava os derivados de uma mídia (o processador do job). */
export async function generateMediaDerivatives(
  assetId: number,
  log: Logger = rootLogger,
): Promise<DerivativesOutcome> {
  const asset = await loadAsset(assetId);
  if (
    asset === undefined ||
    asset.deletedAt !== null ||
    asset.processingStatus !== MediaProcessingStatus.Pending
  ) {
    return 'skipped';
  }
  const storage = getStorage();
  if (asset.localPath === null || (await storage.stat(asset.localPath)) === null) {
    log.warn({ asset: asset.ulid }, 'Mídia sem original no disco: derivados não gerados');
    await markFailed(asset.id);
    return 'failed';
  }
  const source = storage.absolutePath(asset.localPath);

  let probed: { width: number | null; height: number | null; durationMs: number | null } | null =
    null;
  let buffers: Buffer[];
  try {
    let input: string | Buffer = source;
    if (isVideoMime(asset.mimeType)) {
      // Sem dimensões (ffprobe ausente na hora do envio): lê de novo aqui.
      if (asset.width === null || asset.height === null) {
        probed = await probeVideo(source);
      }
      input = await extractVideoFrame(source, probed?.durationMs ?? asset.durationMs);
    }
    buffers = await renderDerivatives(input, [MEDIA_DERIVATIVES.thumb, MEDIA_DERIVATIVES.preview]);
  } catch (error) {
    if (error instanceof MediaReadError && error.reason === 'tool_missing') {
      // Falha do servidor, não do arquivo: marcar `failed` mandaria excluir e enviar
      // de novo, o que não resolve. Fica `pending`; a limpeza horária reenfileira.
      log.error(
        { err: error, asset: asset.ulid },
        'ffmpeg/ffprobe não encontrado no PATH do worker: a miniatura do vídeo fica pendente até instalar o ffmpeg (a limpeza de hora em hora tenta de novo)',
      );
      throw error;
    }
    log.warn({ err: error, asset: asset.ulid }, 'Não foi possível gerar a miniatura da mídia');
    await markFailed(asset.id);
    return 'failed';
  }

  const thumbPath = derivativeRelativePath(asset.clientId, asset.ulid, 'thumb');
  const previewPath = derivativeRelativePath(asset.clientId, asset.ulid, 'preview');
  const [thumb, preview] = buffers;
  if (thumb === undefined || preview === undefined) {
    await markFailed(asset.id);
    return 'failed';
  }
  await storage.write(thumbPath, thumb);
  await storage.write(previewPath, preview);

  const updated = await getDb()
    .update(mediaAssets)
    .set({
      localThumbPath: thumbPath,
      localPreviewPath: previewPath,
      processingStatus: MediaProcessingStatus.Ready,
      ...(probed === null
        ? {}
        : { width: probed.width, height: probed.height, durationMs: probed.durationMs }),
    })
    .where(
      and(
        eq(mediaAssets.id, asset.id),
        isNull(mediaAssets.deletedAt),
        eq(mediaAssets.processingStatus, MediaProcessingStatus.Pending),
      ),
    )
    .returning({ id: mediaAssets.id });

  if (updated.length === 0) {
    // Excluída enquanto o worker trabalhava: os derivados não ficam no disco.
    const current = await loadAsset(asset.id);
    if (current === undefined || current.deletedAt !== null) {
      await storage.delete(thumbPath);
      await storage.delete(previewPath);
    }
    return 'skipped';
  }
  return 'ready';
}

export interface CleanupOutcome {
  removedTemporary: number;
  requeued: number;
  /** Pastas `clients/{id}` de cliente excluído recolhidas (ARQUITETURA §30). */
  orphanFolders: number;
}

/** Limpeza horária (`limpar-temporarios`). */
export async function cleanupTemporaryMedia(
  now: Date = new Date(),
  log: Logger = rootLogger,
): Promise<CleanupOutcome> {
  const removedTemporary = await getStorage().purgeTemporary(TEMP_FILES_TTL_MS, now);
  const stale = await listStalePendingAssets(systemContext(), STALE_PENDING_MS, now);
  // Id com a hora: o job antigo com o mesmo id (concluído, guardado por 24 h)
  // não impede o novo.
  const bucket = `r${Math.floor(now.getTime() / 3_600_000)}`;
  let requeued = 0;
  for (const asset of stale) {
    await enqueueDerivatives(asset.id, bucket);
    requeued++;
  }
  const orphanFolders = await sweepOrphanClientFolders({ now, logger: log });
  log.info(
    { removedTemporary, requeued, orphanFolders },
    `${removedTemporary} arquivo(s) temporário(s) removido(s); ${requeued} mídia(s) reenfileirada(s) para gerar a miniatura; ${orphanFolders} pasta(s) de cliente excluído recolhida(s).`,
  );
  return { removedTemporary, requeued, orphanFolders };
}
