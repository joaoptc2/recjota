import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { RATE_LIMITS, throttle } from '@/server/auth/rate-limit';
import type { RequestContext } from '@/server/authz/context';
import { galleryItemPolicy } from '@/server/authz/policies';
import { assertCan, isAgency } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import {
  clients,
  galleries,
  galleryItems,
  galleryReviewers,
  mediaAssets,
} from '@/server/db/schema';
import { ForbiddenError, NotFoundError, RateLimitedError } from '@/server/lib/errors';
import type { RequestEvidence } from '@/server/lib/evidence';
import { logger } from '@/server/lib/logger';
import { isUlid } from '@/server/lib/ulid';
import { getStorage, type StoredFileInfo } from '@/server/storage';
import { GalleryEventKind, GalleryItemKind, GalleryMode, GalleryStatus } from '@/shared/enums';
import type { GalleryItemVariant, GalleryVisitorVariant } from '@/shared/galleries-view';
import {
  GALLERY_MESSAGES,
  galleryDeliverySource,
  galleryHasReleased,
  galleryTimeState,
  visitorAccessState,
} from '@/shared/rules/galleries';
import { verifyGallerySession } from './access';
import { recordGalleryEvent } from './activity';
import type { GalleryItemRow, GalleryReviewerRow, GalleryRow } from './records';

/**
 * Entrega dos arquivos das galerias (ESPEC-FASES-2-4, F.6.1 e F.8.3/F.8.6):
 *
 * - **visitante** (`/galeria/s/[pessoa]/…`): o cookie `rjg_<pessoa>` é conferido a cada pedido
 *   (assinatura, versões do link e do PIN), a pessoa (não revogada, não travada), a galeria
 *   (`open`/`submitted`/`delivered`, sem vencer), o cliente ativo e o item da galeria da pessoa
 *   **e** do mesmo cliente. Qualquer falha é 404 (rota pública não confirma o que existe). Antes
 *   da liberação só saem a prova e a grade (`proof_path`/`grid_path`; vídeo: o export leve e a
 *   miniatura); o download exige `released_at`;
 * - **sessão** (`/api/galerias/itens/[ulid]/…`, agência e portal): `galleryItemPolicy.view`
 *   (ULID de outro cliente → 403); usuário do cliente só baixa o `arquivo` liberado.
 *
 * O download entrega a editada (se houver) ou o original, byte a byte, com o nome do arquivo
 * entregue. Imagens da grade não passam pelo Redis; o download conta no `galleryDownload` e vira
 * evento `downloaded_item` quando começa (sem `Range` ou a partir do byte 0; HEAD não conta).
 */

export interface GalleryFile {
  relativePath: string;
  info: StoredFileInfo;
  contentType: string;
  filename: string;
}

export type GalleryDownload =
  | { kind: 'file'; file: GalleryFile }
  | { kind: 'redirect'; url: string };

const MISSING_FILE = 'O arquivo desta foto não está no servidor.';

function notFound(): NotFoundError {
  return new NotFoundError(GALLERY_MESSAGES.itemsGone);
}

async function statOrNotFound(relativePath: string | null): Promise<StoredFileInfo> {
  if (relativePath === null) {
    throw new NotFoundError(MISSING_FILE);
  }
  const info = await getStorage().stat(relativePath);
  if (info === null) {
    throw new NotFoundError(MISSING_FILE);
  }
  return info;
}

/** O pedido começa um download (conta e registra)? Sem `Range` ou a partir do byte 0; não HEAD. */
export function startsDownload(method: string, rangeHeader: string | null): boolean {
  if (method.toUpperCase() === 'HEAD') {
    return false;
  }
  if (rangeHeader === null || rangeHeader.trim() === '') {
    return true;
  }
  return /^bytes=0-/i.test(rangeHeader.trim());
}

type AssetFile = Pick<
  typeof mediaAssets.$inferSelect,
  | 'id'
  | 'filename'
  | 'mimeType'
  | 'localPath'
  | 'localThumbPath'
  | 'localPreviewPath'
  | 'deletedAt'
  | 'clientId'
>;

const assetColumns = {
  id: mediaAssets.id,
  filename: mediaAssets.filename,
  mimeType: mediaAssets.mimeType,
  localPath: mediaAssets.localPath,
  localThumbPath: mediaAssets.localThumbPath,
  localPreviewPath: mediaAssets.localPreviewPath,
  deletedAt: mediaAssets.deletedAt,
  clientId: mediaAssets.clientId,
};

async function assetById(id: number | null, clientId: number): Promise<AssetFile | null> {
  if (id === null) {
    return null;
  }
  const [asset] = await getDb()
    .select(assetColumns)
    .from(mediaAssets)
    .where(and(eq(mediaAssets.id, id), eq(mediaAssets.clientId, clientId)))
    .limit(1);
  return asset ?? null;
}

/** Prova ou grade de um item (com marca d'água quando a galeria pede); vídeo: export leve e capa. */
async function previewFile(
  item: GalleryItemRow,
  variant: GalleryVisitorVariant,
  options: { agencyFallback: boolean },
): Promise<GalleryFile> {
  if (item.kind === GalleryItemKind.Video) {
    const asset = await assetById(item.mediaAssetId, item.clientId);
    if (asset === null || asset.deletedAt !== null) {
      throw notFound();
    }
    if (variant === 'prova') {
      const info = await statOrNotFound(asset.localPath);
      return {
        relativePath: asset.localPath as string,
        info,
        contentType: asset.mimeType ?? 'video/mp4',
        filename: item.originalFilename,
      };
    }
    const path = asset.localThumbPath ?? asset.localPreviewPath;
    const info = await statOrNotFound(path);
    return {
      relativePath: path as string,
      info,
      contentType: 'image/webp',
      filename: item.originalFilename,
    };
  }
  const own = variant === 'prova' ? item.proofPath : item.gridPath;
  if (own !== null) {
    const info = await getStorage().stat(own);
    if (info !== null) {
      return {
        relativePath: own,
        info,
        contentType: 'image/webp',
        filename: item.originalFilename,
      };
    }
  }
  if (!options.agencyFallback) {
    // Prova ainda não gerada (ou expurgada): o visitante nunca recebe o original no lugar.
    throw new NotFoundError(MISSING_FILE);
  }
  const asset = await assetById(item.mediaAssetId, item.clientId);
  if (asset === null || asset.deletedAt !== null) {
    throw notFound();
  }
  const derived = variant === 'prova' ? asset.localPreviewPath : asset.localThumbPath;
  const path = derived ?? asset.localPath;
  const info = await statOrNotFound(path);
  return {
    relativePath: path as string,
    info,
    contentType: derived !== null ? 'image/webp' : (asset.mimeType ?? 'application/octet-stream'),
    filename: item.originalFilename,
  };
}

/**
 * O arquivo entregue (editada não excluída, senão o link externo do vídeo, senão o original), pela
 * mesma regra do .zip (`galleryDeliverySource`).
 */
async function deliveredFile(item: GalleryItemRow): Promise<GalleryDownload> {
  const final = await assetById(item.finalMediaAssetId, item.clientId);
  const validFinal = final !== null && final.deletedAt === null ? final : null;
  const source = galleryDeliverySource({
    hasValidFinal: validFinal !== null,
    externalFinalUrl: item.externalFinalUrl,
  });
  if (source === 'link' && item.externalFinalUrl !== null) {
    return { kind: 'redirect', url: item.externalFinalUrl };
  }
  const asset = validFinal ?? (await assetById(item.mediaAssetId, item.clientId));
  if (asset === null || asset.deletedAt !== null) {
    throw notFound();
  }
  const info = await statOrNotFound(asset.localPath);
  return {
    kind: 'file',
    file: {
      relativePath: asset.localPath as string,
      info,
      contentType: asset.mimeType ?? 'application/octet-stream',
      filename: asset.filename,
    },
  };
}

// ---------------------------------------------------------------------------
// Visitante do link

export interface VisitorSession {
  reviewer: GalleryReviewerRow;
  gallery: GalleryRow;
  client: { id: number; ulid: string; name: string };
}

/**
 * A sessão do cookie vale agora para esta pessoa? Pessoa do link (não do portal), cliente ativo,
 * estado `ok` do link com a sessão válida (com ou sem PIN). Falha → 404.
 */
export async function resolveVisitorSession(
  reviewerUlid: string,
  sessionValue: string | null | undefined,
  now: Date = new Date(),
): Promise<VisitorSession> {
  if (!isUlid(reviewerUlid)) {
    throw notFound();
  }
  const [row] = await getDb()
    .select({
      reviewer: galleryReviewers,
      gallery: galleries,
      client: {
        id: clients.id,
        ulid: clients.ulid,
        name: clients.name,
        deletedAt: clients.deletedAt,
      },
    })
    .from(galleryReviewers)
    .innerJoin(galleries, eq(galleries.id, galleryReviewers.galleryId))
    .innerJoin(clients, eq(clients.id, galleries.clientId))
    .where(and(eq(galleryReviewers.ulid, reviewerUlid), isNull(galleryReviewers.userId)))
    .limit(1);
  if (row === undefined || row.reviewer.clientId !== row.gallery.clientId) {
    throw notFound();
  }
  const sessionValid = verifyGallerySession(sessionValue, row.reviewer, row.gallery, now);
  const state = visitorAccessState({
    now,
    found: true,
    galleryStatus: row.gallery.status,
    clientActive: row.client.deletedAt === null,
    linkRevokedAt: row.reviewer.linkRevokedAt,
    lockedAt: row.reviewer.lockedAt,
    expiresAt: row.gallery.expiresAt,
    // G5-D7/D9 (G1): prazo vencido sem nada liberado = link expirado (a mídia responde 404).
    selectionDueAt: row.gallery.selectionDueAt,
    mode: row.gallery.mode,
    hasReleased: galleryHasReleased(row.gallery),
    pinRequired: row.gallery.pinEncrypted !== null,
    sessionValid,
  });
  if (state !== 'ok' || !sessionValid || row.reviewer.tokenHash === null) {
    throw notFound();
  }
  const { deletedAt: _deletedAt, ...client } = row.client;
  return { reviewer: row.reviewer, gallery: row.gallery, client };
}

/** O item da galeria da sessão (mesma galeria e mesmo cliente); senão 404. */
async function itemOfSession(
  session: Pick<VisitorSession, 'gallery'>,
  itemUlid: string,
): Promise<GalleryItemRow> {
  if (!isUlid(itemUlid)) {
    throw notFound();
  }
  const [item] = await getDb()
    .select()
    .from(galleryItems)
    .where(
      and(
        eq(galleryItems.ulid, itemUlid),
        eq(galleryItems.galleryId, session.gallery.id),
        eq(galleryItems.clientId, session.gallery.clientId),
      ),
    )
    .limit(1);
  if (item === undefined) {
    throw notFound();
  }
  return item;
}

/** Prova ou grade para o visitante (`/galeria/s/[pessoa]/midia/[item]/[variante]`). */
export async function resolveVisitorMedia(input: {
  reviewerUlid: string;
  itemUlid: string;
  variant: GalleryVisitorVariant;
  sessionValue: string | null | undefined;
  now?: Date;
}): Promise<GalleryFile> {
  const session = await resolveVisitorSession(input.reviewerUlid, input.sessionValue, input.now);
  const item = await itemOfSession(session, input.itemUlid);
  return previewFile(item, input.variant, { agencyFallback: false });
}

async function throttleDownload(key: string): Promise<void> {
  try {
    await throttle(RATE_LIMITS.galleryDownload, key);
  } catch (error) {
    if (error instanceof RateLimitedError) {
      throw new RateLimitedError(error.retryAfterSeconds, GALLERY_MESSAGES.tooManyActions);
    }
    throw error;
  }
}

async function recordDownload(
  gallery: Pick<GalleryRow, 'id' | 'clientId'>,
  input: {
    reviewerId: number | null;
    userId: number | null;
    itemId: number;
    meta?: RequestEvidence;
  },
): Promise<void> {
  try {
    await recordGalleryEvent(getDb(), {
      gallery,
      kind: GalleryEventKind.DownloadedItem,
      reviewerId: input.reviewerId,
      userId: input.userId,
      itemId: input.itemId,
      meta: input.meta ?? null,
    });
  } catch (error) {
    // A trilha não segura o download (o arquivo já foi autorizado).
    logger.warn({ err: error }, 'Download da galeria sem o registro na atividade');
  }
}

/**
 * Download de uma foto liberada pelo visitante (`/galeria/s/[pessoa]/baixar/[item]`). Sem
 * `released_at` → 404 (a rota pública não diz que a foto existe).
 */
export async function resolveVisitorDownload(input: {
  reviewerUlid: string;
  itemUlid: string;
  sessionValue: string | null | undefined;
  starts: boolean;
  meta?: RequestEvidence;
  now?: Date;
}): Promise<GalleryDownload> {
  const session = await resolveVisitorSession(input.reviewerUlid, input.sessionValue, input.now);
  const item = await itemOfSession(session, input.itemUlid);
  if (item.releasedAt === null) {
    throw notFound();
  }
  if (input.starts) {
    await throttleDownload(`pessoa:${session.reviewer.ulid}`);
  }
  const download = await deliveredFile(item);
  if (input.starts) {
    await recordDownload(session.gallery, {
      reviewerId: session.reviewer.id,
      userId: null,
      itemId: item.id,
      meta: input.meta,
    });
  }
  return download;
}

// ---------------------------------------------------------------------------
// Sessão (agência e portal)

/**
 * Arquivo de um item para quem tem sessão (`/api/galerias/itens/[ulid]/[variante]`). Inexistente
 * ou cliente arquivado → 404; sem `view` → 403; usuário do cliente: galeria visível e não vencida,
 * `arquivo` só liberado. O download do usuário do cliente conta e vira evento.
 */
export async function resolveSessionItemFile(
  ctx: RequestContext,
  itemUlid: string,
  variant: GalleryItemVariant,
  options: { starts?: boolean; meta?: RequestEvidence; now?: Date } = {},
): Promise<GalleryDownload> {
  if (!isUlid(itemUlid)) {
    throw notFound();
  }
  const now = options.now ?? new Date();
  const [row] = await getDb()
    .select({ item: galleryItems, gallery: galleries, clientDeletedAt: clients.deletedAt })
    .from(galleryItems)
    .innerJoin(galleries, eq(galleries.id, galleryItems.galleryId))
    .innerJoin(clients, eq(clients.id, galleries.clientId))
    .where(eq(galleryItems.ulid, itemUlid))
    .limit(1);
  if (
    row === undefined ||
    row.clientDeletedAt !== null ||
    row.item.clientId !== row.gallery.clientId
  ) {
    throw notFound();
  }
  const { item, gallery } = row;
  assertCan(ctx, galleryItemPolicy, 'view', { gallery });
  const agency = isAgency(ctx);
  if (!agency) {
    const expired = gallery.expiresAt !== null && gallery.expiresAt.getTime() <= now.getTime();
    if (!GalleryStatus.isLive(gallery.status) || expired) {
      throw new ForbiddenError(GALLERY_MESSAGES.selectionNotOpen);
    }
    // G5-D7/D9 (revisão SEG-02): prazo de escolha vencido sem nada liberado = link expirado, também
    // na rota autenticada dos itens. O portal (`getPortalGallery`, `portalGalleryActor`) e o link
    // (`resolveVisitorSession`) já tratam assim; aqui a mídia responde 404, como a do visitante
    // (G.8). Com algo liberado, o portal continua abrindo e a foto liberada continua baixando.
    if (
      gallery.mode === GalleryMode.Selection &&
      galleryTimeState({
        now,
        status: gallery.status,
        selectionDueAt: gallery.selectionDueAt,
        expiresAt: gallery.expiresAt,
        hasReleased: galleryHasReleased(gallery),
      }).linkExpired
    ) {
      throw notFound();
    }
  }
  if (variant !== 'arquivo') {
    return { kind: 'file', file: await previewFile(item, variant, { agencyFallback: agency }) };
  }
  if (!agency && item.releasedAt === null) {
    throw notFound();
  }
  const counts = !agency && options.starts === true;
  if (counts && ctx.user !== null) {
    await throttleDownload(`user:${ctx.user.id}`);
  }
  const download = await deliveredFile(item);
  if (counts) {
    const [reviewer] = await getDb()
      .select({ id: galleryReviewers.id })
      .from(galleryReviewers)
      .where(
        and(
          eq(galleryReviewers.galleryId, gallery.id),
          eq(galleryReviewers.userId, ctx.user?.id ?? 0),
        ),
      )
      .limit(1);
    await recordDownload(gallery, {
      reviewerId: reviewer?.id ?? null,
      userId: ctx.user?.id ?? null,
      itemId: item.id,
      meta: options.meta,
    });
  }
  return download;
}
