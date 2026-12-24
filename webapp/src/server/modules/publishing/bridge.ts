import 'server-only';
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import type { DbOrTx } from '@/server/db/client';
import { mediaAssets, postMedia, posts } from '@/server/db/schema';
import {
  cloudPublishPreparer,
  releaseCloudPublishFile,
} from '@/server/modules/cloud/publish-source';
import { issuePublicMediaUrl } from '@/server/modules/media/public-url';
import type { MediaAssetRow } from '@/server/modules/media/queries';
import { PostStatus } from '@/shared/enums';

/**
 * Ponte de mídia pública da publicação (`PublicMediaBridge` + `MediaContainerBuilder::releaseAll`,
 * INSTAGRAM-081, INSTAGRAM-082, MIDIA-107, MIDIA-121, MIDIA-122; Adaptações para a VPS, item 9).
 *
 * - `publish(asset)`: a URL que a Meta baixa é o `/m/<token>.<ext>` assinado (seção 17), **sem
 *   cópia**: confere o MIME real contra a allowlist e o original no disco; vale de 6 a 7 h,
 *   o bastante para a janela de processamento (5 min de checagem e os retries reemitem a URL).
 *   Toda falha é `MediaBridgeError`, permanente.
 *   Mídia da nuvem (Drive/OneDrive, passo C3, seção 26): o original é baixado para
 *   `STORAGE_PATH/tmp` na hora de publicar (`cloudPublishPreparer`), reaproveitando um download
 *   recente, e a `/m/` serve esse temporário.
 * - `release(asset)`: no upload não há o que soltar (a URL expira sozinha); na nuvem, apaga o
 *   temporário (`releaseCloudPublishFile`).
 *
 * `releasePostMedia` solta as mídias do post depois de publicar e depois da falha que descarta
 * o container, **exceto** as que outro post (não excluído) em "Publicando" ainda usa: a URL
 * dele precisa continuar valendo até ele terminar (MIDIA-122, INSTAGRAM-325).
 */
export interface PublicMediaBridge {
  publish(asset: MediaAssetRow, now: Date): Promise<string>;
  release(asset: MediaAssetRow): Promise<void>;
}

export const publicMediaBridge: PublicMediaBridge = Object.freeze({
  async publish(asset: MediaAssetRow, now: Date): Promise<string> {
    return (await issuePublicMediaUrl(asset, { now, cloud: cloudPublishPreparer() })).url;
  },
  async release(asset: MediaAssetRow): Promise<void> {
    // Upload: nada a soltar (URL assinada com vencimento). Nuvem: apaga o temporário.
    await releaseCloudPublishFile(asset);
  },
});

/** Solta as mídias do post (salvo as usadas por outro post publicando); devolve os ids soltos. */
export async function releasePostMedia(
  db: DbOrTx,
  postId: number,
  bridge: PublicMediaBridge,
): Promise<number[]> {
  const items = await db
    .select({ asset: mediaAssets })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(and(tenantScope(systemContext(), mediaAssets.clientId), eq(postMedia.postId, postId)));
  const assets = new Map<number, MediaAssetRow>();
  for (const { asset } of items) {
    assets.set(asset.id, asset);
  }
  if (assets.size === 0) {
    return [];
  }
  const inUse = await db
    .selectDistinct({ id: postMedia.mediaAssetId })
    .from(postMedia)
    .innerJoin(posts, eq(posts.id, postMedia.postId))
    .where(
      and(
        tenantScope(systemContext(), posts.clientId),
        inArray(postMedia.mediaAssetId, [...assets.keys()]),
        ne(postMedia.postId, postId),
        eq(posts.status, PostStatus.Publishing),
        isNull(posts.deletedAt),
      ),
    );
  const busy = new Set(inUse.map((row) => row.id));
  const released: number[] = [];
  for (const [id, asset] of assets) {
    if (busy.has(id)) {
      continue;
    }
    await bridge.release(asset);
    released.push(id);
  }
  return released.sort((a, b) => a - b);
}
