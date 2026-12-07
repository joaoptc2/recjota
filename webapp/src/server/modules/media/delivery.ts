import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { mediaAssetPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { NotFoundError } from '@/server/lib/errors';
import { getStorage, type StoredFileInfo } from '@/server/storage';
import type { MediaVariant } from '@/shared/media-routes';
import { isImageMime } from '@/shared/rules/media';
import { findMediaAssetByUlid } from './queries';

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
 * Caminho nulo ou arquivo ausente no disco → 404.
 */
export async function resolveMediaFile(
  ctx: RequestContext,
  assetUlid: string,
  variant: MediaVariant,
): Promise<MediaFile> {
  const asset = await findMediaAssetByUlid(assetUlid);
  assertCan(ctx, mediaAssetPolicy, 'view', asset);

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
