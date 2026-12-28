import 'server-only';
import { and, eq, isNull, or } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import {
  galleryPolicy,
  materialRequestItemPolicy,
  mediaAssetPolicy,
  postPolicy,
} from '@/server/authz/policies';
import { assertCan, can, isAgency } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import {
  clients,
  galleries,
  galleryItems,
  materialRequestItems,
  materialRequests,
  type mediaAssets,
  postMedia,
  posts,
} from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { postsDeliveringMedia } from '@/server/modules/approvals/rounds';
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

/** Quantas referências (posts, galerias) a conferência lê por mídia: basta uma que a pessoa veja. */
const REFERENCES_CHECKED = 50;

/**
 * Mídia que o usuário do cliente vê pelos módulos (ESPEC-FASE-5, P-D6, revisão adversarial): só a
 * que está num post que ele vê (`postPolicy.view`: `posts.view`, módulo Calendário) ou numa galeria
 * que ele vê (`galleryPolicy.view`: `galleries.view`, módulo Fotos, galeria publicada, paciente só
 * para quem decide). `media.view` é base, então sem este corte quem perdeu "Fotos" ainda baixaria
 * por ULID a foto liberada que já conhecia. Também a que ele mandou (ou a agência registrou) num
 * item de pedido de material que ele vê (`materialRequestItemPolicy.view`: `briefs.view`, módulo
 * Pedidos, pedido fora de rascunho; trilha A2, `media_assets.material_request_item_id`).
 * Revisão de vídeo (trilha V, V-D10): também a mídia de uma **entrega anterior** (V1) de um post
 * que ele vê, que a V2 tirou de `post_media` ("Ver vídeo da V1"): a foto da versão entregue a
 * guarda (`postsDeliveringMedia`).
 *
 * Telas do portal que mostram mídia pela rota autenticada (inventário na nota `f5-p1.md`): o
 * calendário, a fila e a página do post (posts) e os melhores posts de Relatórios (posts; sem
 * Calendário, a miniatura cai no quadrado cinza da `TopPostThumb`). As galerias do portal usam a
 * rota própria dos itens (`/api/galerias/itens/...`, `galleryPolicy`), e o link mágico a dele (o
 * link é a credencial).
 */
async function clientUserSeesMedia(
  ctx: RequestContext,
  asset: typeof mediaAssets.$inferSelect,
): Promise<boolean> {
  const db = getDb();
  const postRows = await db
    .select({ clientId: posts.clientId, status: posts.status, deletedAt: posts.deletedAt })
    .from(postMedia)
    .innerJoin(posts, eq(posts.id, postMedia.postId))
    .where(and(eq(postMedia.mediaAssetId, asset.id), isNull(posts.deletedAt)))
    .limit(REFERENCES_CHECKED);
  if (postRows.some((post) => can(ctx, postPolicy, 'view', post))) {
    return true;
  }
  const delivered = await postsDeliveringMedia(db, asset, REFERENCES_CHECKED);
  if (delivered.some((post) => can(ctx, postPolicy, 'view', post))) {
    return true;
  }
  const galleryRows = await db
    .select({
      clientId: galleries.clientId,
      status: galleries.status,
      containsPatients: galleries.containsPatients,
    })
    .from(galleryItems)
    .innerJoin(galleries, eq(galleries.id, galleryItems.galleryId))
    .where(
      or(eq(galleryItems.mediaAssetId, asset.id), eq(galleryItems.finalMediaAssetId, asset.id)),
    )
    .limit(REFERENCES_CHECKED);
  if (galleryRows.some((gallery) => can(ctx, galleryPolicy, 'view', gallery))) {
    return true;
  }
  if (asset.materialRequestItemId === null) {
    return false;
  }
  const [item] = await db
    .select({
      status: materialRequestItems.status,
      clientId: materialRequests.clientId,
      requestStatus: materialRequests.status,
    })
    .from(materialRequestItems)
    .innerJoin(materialRequests, eq(materialRequests.id, materialRequestItems.requestId))
    .where(eq(materialRequestItems.id, asset.materialRequestItemId))
    .limit(1);
  return (
    item !== undefined &&
    can(ctx, materialRequestItemPolicy, 'view', {
      request: { clientId: item.clientId, status: item.requestStatus },
      status: item.status,
    })
  );
}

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
 * Para o usuário do cliente, a mídia só sai se ele vê pelos módulos um post, uma galeria ou um item
 * de pedido de material que a usa (`clientUserSeesMedia`, ESPEC-FASE-5 P-D6 e A-D22); fora disso,
 * 404 (como a de galeria não liberada).
 * A agência continua como antes.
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
  if (
    !isAgency(ctx) &&
    (!(await clientUserSeesMedia(ctx, asset)) || (await isUnreleasedGalleryMedia(asset.id)))
  ) {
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
