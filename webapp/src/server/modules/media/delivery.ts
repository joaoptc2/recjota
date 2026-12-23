import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { mediaAssetPolicy } from '@/server/authz/policies';
import { assertCan, isAgency } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { isUnreleasedGalleryMedia } from '@/server/modules/galleries/media-guard';
import { getStorage, type StoredFileInfo } from '@/server/storage';
import type { MediaVariant } from '@/shared/media-routes';
import { isImageMime } from '@/shared/rules/media';
import { findMediaAssetByUlid } from './queries';
import { MEDIA_MESSAGES } from './rules';

export interface MediaFile {
  relativePath: string;
  info: StoredFileInfo;
  contentType: string;
  /** Nome para o download do original (o nome original da mídia). */
  filename: string;
}

const MISSING_FILE = 'O arquivo desta mídia não está no servidor.';

/**
 * Arquivo da entrega autenticada (`MediaController`, MIDIA-103 a MIDIA-106):
 * mídia por ULID sem escopo (excluída fica de fora → 404), `view` na mídia
 * (`media.view` + alcança o cliente; de outro cliente → 403, MIDIA-104).
 *
 * - miniatura: `local_thumb_path` (WebP); sem ela, o original **só se for
 *   imagem**, com o MIME real dele (o Laravel mandava sempre `image/webp`,
 *   MIDIA-105: errado para um JPEG). No Laravel o fallback valia para tudo e o
 *   vídeo sem miniatura saía como `image/webp` (MIDIA-244); aqui o vídeo
 *   ganha quadro de capa no worker e, sem ele, a resposta é 404 (a tela
 *   mostra o marcador "sem miniatura");
 * - preview: `local_preview_path`, com o mesmo fallback;
 * - original: `local_path` com o `mime_type` (ou `application/octet-stream`).
 *
 * Foto (ou editada) de galeria ainda não liberada, fora de post não excluído, é 404 em todas as
 * variantes para quem não é da agência (ESPEC-FASES-2-4, F.8.6): o arquivo em alta só sai depois
 * da liberação, e as rotas públicas da galeria leem só a prova e a grade.
 *
 * Caminho nulo ou arquivo ausente no disco → 404. Mídia de cliente arquivado também é 404, antes
 * da policy (o arquivado não existe para as telas, como no route binding do Laravel; owner e admin,
 * que alcançam todos os clientes, também recebem 404; ARQUITETURA §30). Cliente excluído de vez
 * leva a mídia junto (cascata) → 404.
 */
export async function resolveMediaFile(
  ctx: RequestContext,
  assetUlid: string,
  variant: MediaVariant,
): Promise<MediaFile> {
  const asset = await findMediaAssetByUlid(assetUlid);
  const [client] = await getDb()
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.id, asset.clientId), isNull(clients.deletedAt)))
    .limit(1);
  if (client === undefined) {
    throw new NotFoundError(MEDIA_MESSAGES.assetNotFound);
  }
  assertCan(ctx, mediaAssetPolicy, 'view', asset);
  if (!isAgency(ctx) && (await isUnreleasedGalleryMedia(asset.id))) {
    throw new NotFoundError(MEDIA_MESSAGES.assetNotFound);
  }

  const originalType = asset.mimeType ?? 'application/octet-stream';
  const derived = variant === 'miniatura' ? asset.localThumbPath : asset.localPreviewPath;
  let relativePath: string | null;
  let contentType: string;
  if (variant === 'original') {
    relativePath = asset.localPath;
    contentType = originalType;
  } else if (derived !== null) {
    relativePath = derived;
    contentType = 'image/webp';
  } else {
    relativePath = isImageMime(asset.mimeType) ? asset.localPath : null;
    contentType = originalType;
  }
  if (relativePath === null) {
    throw new NotFoundError(MISSING_FILE);
  }
  const info = await getStorage().stat(relativePath);
  if (info === null) {
    throw new NotFoundError(MISSING_FILE);
  }
  return { relativePath, info, contentType, filename: asset.filename };
}
