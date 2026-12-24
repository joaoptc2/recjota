import 'server-only';
import { and, count, eq, inArray, isNull, max, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { galleryPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { getDb, type Transaction, withTransaction } from '@/server/db/client';
import { galleries, galleryItems, mediaAssets } from '@/server/db/schema';
import { ConflictError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { getStorage } from '@/server/storage';
import { GalleryItemKind, GalleryProofStatus, GalleryStatus } from '@/shared/enums';
import {
  filenameStem,
  GALLERY_LIMITS,
  GALLERY_MESSAGES,
  matchFinal,
  naturalCompare,
} from '@/shared/rules/galleries';
import { isVideoMime } from '@/shared/rules/media';
import {
  addItemsFromLibrarySchema,
  removeGalleryItemsSchema,
  setItemHighlightSchema,
} from '@/shared/schemas/galleries';
import { removeDownloadFiles } from '../downloads';
import { enqueueGalleryProofs } from '../proofs';
import {
  assertClientActive,
  findItemByUlid,
  type GalleryItemRow,
  type GalleryRow,
  lockGallery,
} from '../records';
import { bumpReleaseIfReleased } from './release';
import { formError, galleryForAction } from './shared';

/** Papel do arquivo enviado com `?galeria=`: foto da prova ou editada da entrega. */
export const GALLERY_UPLOAD_ROLES = Object.freeze(['proof', 'final'] as const);
export type GalleryUploadRole = (typeof GALLERY_UPLOAD_ROLES)[number];

/** Situações em que a galeria aceita fotos novas (prova). */
const ACCEPTS_PROOFS: readonly GalleryStatus[] = [
  GalleryStatus.Draft,
  GalleryStatus.Open,
  GalleryStatus.Delivered,
];

/** Situações em que dá para tirar fotos (a escolha ainda não foi enviada). */
const ALLOWS_REMOVAL: readonly GalleryStatus[] = [GalleryStatus.Draft, GalleryStatus.Open];

/** A mídia da biblioteca como entra na galeria (o que o item copia dela). */
interface AssetForItem {
  id: number;
  filename: string;
  mimeType: string | null;
}

function itemKind(asset: AssetForItem): GalleryItemKind {
  return isVideoMime(asset.mimeType) ? GalleryItemKind.Video : GalleryItemKind.Photo;
}

/**
 * Grava os itens de uma vez (`ON CONFLICT (gallery_id, media_asset_id) DO NOTHING`): a mídia que já
 * está na galeria não duplica. Foto nasce com a prova pendente (o job faz); vídeo não tem prova
 * gerada (o player usa o export leve da biblioteca), então nasce pronto. Posição: depois da
 * última, na ordem natural dos nomes.
 */
async function insertItems(
  tx: Transaction,
  gallery: Pick<GalleryRow, 'id' | 'clientId'>,
  assets: readonly AssetForItem[],
): Promise<Array<Pick<GalleryItemRow, 'id' | 'kind'>>> {
  if (assets.length === 0) {
    return [];
  }
  const [{ last } = { last: 0 }] = await tx
    .select({ last: max(galleryItems.position) })
    .from(galleryItems)
    .where(eq(galleryItems.galleryId, gallery.id));
  const start = (last ?? 0) + 1;
  const ordered = [...assets].sort((a, b) => naturalCompare(a.filename, b.filename));
  return tx
    .insert(galleryItems)
    .values(
      ordered.map((asset, index) => {
        const kind = itemKind(asset);
        return {
          clientId: gallery.clientId,
          galleryId: gallery.id,
          mediaAssetId: asset.id,
          kind,
          originalFilename: asset.filename,
          filenameStem: filenameStem(asset.filename),
          position: start + index,
          proofStatus:
            kind === GalleryItemKind.Photo ? GalleryProofStatus.Pending : GalleryProofStatus.Ready,
        };
      }),
    )
    .onConflictDoNothing({ target: [galleryItems.galleryId, galleryItems.mediaAssetId] })
    .returning({ id: galleryItems.id, kind: galleryItems.kind });
}

async function itemCount(tx: Transaction, galleryId: number): Promise<number> {
  const [{ total } = { total: 0 }] = await tx
    .select({ total: count() })
    .from(galleryItems)
    .where(eq(galleryItems.galleryId, galleryId));
  return total;
}

function lockedForProofs(status: GalleryStatus, closed: string, submitted: string): void {
  if (status === GalleryStatus.Closed) {
    throw new ConflictError(closed);
  }
  if (!ACCEPTS_PROOFS.includes(status)) {
    throw new ConflictError(submitted);
  }
}

function photosOf(items: ReadonlyArray<Pick<GalleryItemRow, 'id' | 'kind'>>): number[] {
  return items.filter((item) => item.kind === GalleryItemKind.Photo).map((item) => item.id);
}

/**
 * Antes de ler o corpo do envio com `?galeria=` (F.9): a galeria existe, o cliente segue ativo, a
 * pessoa pode montar a galeria (`update`) e o envio vai para o cliente da galeria. Devolve a
 * galeria para o `attachUploadedItem` depois de gravada a mídia.
 */
export async function resolveGalleryUploadTarget(
  ctx: RequestContext,
  input: { galleryUlid: string; clientId: number },
): Promise<GalleryRow> {
  const gallery = await galleryForAction(ctx, input.galleryUlid, 'update');
  if (gallery.clientId !== input.clientId) {
    throw new NotFoundError(GALLERY_MESSAGES.galleryNotFound);
  }
  return gallery;
}

/**
 * A foto enviada (já gravada na biblioteca por `storeUploadedMedia`, duplicata inclusive) entra na
 * galeria, em transação própria (F.5.1):
 *
 * - `proof`: galeria em rascunho, aberta ou entregue (enviada → 409 "A foto foi para a biblioteca,
 *   mas não entrou…"; encerrada → 409 com "Reative"); mídia do mesmo cliente, não excluída (FOR
 *   SHARE); teto de 1.000 (422); a mesma mídia não entra duas vezes. Depois do commit, a prova
 *   vai para a fila;
 * - `final`: a editada é pareada pelo nome (`matchFinal`) com a foto da galeria; achou uma, vira a
 *   editada dela (foto já liberada soma `release_version`, o .zip antigo deixa de valer); nenhuma
 *   ou mais de uma, a foto fica na biblioteca e a tela pede para escolher na aba Entrega.
 */
export async function attachUploadedItem(
  ctx: RequestContext,
  input: { galleryUlid: string; role: GalleryUploadRole },
  stored: { asset: AssetForItem & { ulid: string }; duplicate: boolean },
): Promise<{ message: string; attached: boolean }> {
  const found = await galleryForAction(ctx, input.galleryUlid, 'update');
  const role = input.role;
  const result = await withTransaction(async (tx) => {
    const gallery = await lockGallery(tx, found.id);
    if (role === 'proof') {
      lockedForProofs(
        gallery.status,
        GALLERY_MESSAGES.notAttachedClosed,
        GALLERY_MESSAGES.notAttachedSubmitted,
      );
    } else if (gallery.status === GalleryStatus.Closed) {
      throw new ConflictError(GALLERY_MESSAGES.notAttachedClosed);
    }
    const [asset] = await tx
      .select({
        id: mediaAssets.id,
        filename: mediaAssets.filename,
        mimeType: mediaAssets.mimeType,
      })
      .from(mediaAssets)
      .where(
        and(
          eq(mediaAssets.id, stored.asset.id),
          eq(mediaAssets.clientId, gallery.clientId),
          isNull(mediaAssets.deletedAt),
        ),
      )
      .for('share')
      .limit(1);
    await assertClientActive(tx, gallery.clientId);
    if (asset === undefined) {
      throw new NotFoundError(GALLERY_MESSAGES.libraryItemsGone);
    }
    // O nome que a pessoa enviou (a duplicata guarda o nome do primeiro envio).
    const filename = stored.asset.filename;

    if (role === 'final') {
      const candidates = await tx
        .select({
          id: galleryItems.id,
          ulid: galleryItems.ulid,
          stem: galleryItems.filenameStem,
          releasedAt: galleryItems.releasedAt,
          mediaAssetId: galleryItems.mediaAssetId,
          finalMediaAssetId: galleryItems.finalMediaAssetId,
        })
        .from(galleryItems)
        .where(eq(galleryItems.galleryId, gallery.id));
      const match = matchFinal(
        filename,
        candidates.filter((candidate) => candidate.mediaAssetId !== asset.id),
      );
      if (match.kind === 'none') {
        return {
          message: GALLERY_MESSAGES.finalNoMatch(filename),
          attached: false,
          photos: [],
          oldZips: [],
        };
      }
      if (match.kind === 'ambiguous') {
        return {
          message: GALLERY_MESSAGES.finalAmbiguous(filename),
          attached: false,
          photos: [],
          oldZips: [],
        };
      }
      const target = candidates.find((candidate) => candidate.ulid === match.ulid);
      if (target === undefined) {
        throw new NotFoundError(GALLERY_MESSAGES.itemsGone);
      }
      if (target.finalMediaAssetId === asset.id) {
        // A mesma editada de novo: nada muda (nem a versão da liberação).
        return {
          message: GALLERY_MESSAGES.finalMatched(filename),
          attached: true,
          photos: [],
          oldZips: [],
        };
      }
      const now = new Date();
      await tx
        .update(galleryItems)
        .set({ finalMediaAssetId: asset.id, updatedAt: now })
        .where(eq(galleryItems.id, target.id));
      // Foto já liberada: como "Trocar editada", soma a versão e expira os .zip ativos
      // (pronto e pendente; os arquivos saem depois do commit). Revisão G13-04.
      const oldZips = await bumpReleaseIfReleased(tx, gallery, target, now);
      return {
        message: GALLERY_MESSAGES.finalMatched(filename),
        attached: true,
        photos: [],
        oldZips,
      };
    }

    const [already] = await tx
      .select({ id: galleryItems.id })
      .from(galleryItems)
      .where(and(eq(galleryItems.galleryId, gallery.id), eq(galleryItems.mediaAssetId, asset.id)))
      .limit(1);
    if (already !== undefined) {
      return {
        message: GALLERY_MESSAGES.alreadyInGallery(filename),
        attached: true,
        photos: [],
        oldZips: [],
      };
    }
    if ((await itemCount(tx, gallery.id)) >= GALLERY_LIMITS.maxItems) {
      throw formError(GALLERY_MESSAGES.tooManyItems);
    }
    const inserted = await insertItems(tx, gallery, [{ ...asset, filename }]);
    return {
      message: stored.duplicate
        ? GALLERY_MESSAGES.alreadyInLibrary(filename)
        : GALLERY_MESSAGES.itemsAdded(inserted.length, 0),
      attached: true,
      photos: photosOf(inserted),
      oldZips: [] as string[],
    };
  });
  await removeDownloadFiles(result.oldZips, logger);
  await enqueueGalleryProofs(result.photos, found.watermarkHash, { logger });
  return { message: result.message, attached: result.attached };
}

/**
 * "Adicionar da biblioteca" (F.5.1): as mídias escolhidas (até 500, do mesmo cliente, não
 * excluídas, travadas FOR SHARE) entram de uma vez; a que já estava fica de fora e é contada.
 * Alguma sumiu ou é de outro cliente → 404 sem gravar nada. Teto de 1.000 fotos (422).
 */
export async function addItemsFromLibrary(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string; added: number; already: number }> {
  const data = parseInput(addItemsFromLibrarySchema, input);
  const found = await galleryForAction(ctx, data.galleryUlid, 'update');
  const result = await withTransaction(async (tx) => {
    const gallery = await lockGallery(tx, found.id);
    lockedForProofs(
      gallery.status,
      GALLERY_MESSAGES.itemsLockedClosed,
      GALLERY_MESSAGES.addLockedSubmitted,
    );
    const assets = await tx
      .select({
        id: mediaAssets.id,
        filename: mediaAssets.filename,
        mimeType: mediaAssets.mimeType,
      })
      .from(mediaAssets)
      .where(
        and(
          inArray(mediaAssets.ulid, data.assetUlids),
          eq(mediaAssets.clientId, gallery.clientId),
          isNull(mediaAssets.deletedAt),
        ),
      )
      .for('share');
    await assertClientActive(tx, gallery.clientId);
    if (assets.length !== data.assetUlids.length) {
      throw new NotFoundError(GALLERY_MESSAGES.libraryItemsGone);
    }
    const present = await tx
      .select({ mediaAssetId: galleryItems.mediaAssetId })
      .from(galleryItems)
      .where(
        and(
          eq(galleryItems.galleryId, gallery.id),
          inArray(
            galleryItems.mediaAssetId,
            assets.map((asset) => asset.id),
          ),
        ),
      );
    const presentIds = new Set(present.map((row) => row.mediaAssetId));
    const fresh = assets.filter((asset) => !presentIds.has(asset.id));
    if ((await itemCount(tx, gallery.id)) + fresh.length > GALLERY_LIMITS.maxItems) {
      throw formError(GALLERY_MESSAGES.tooManyItems);
    }
    const inserted = await insertItems(tx, gallery, fresh);
    return {
      added: inserted.length,
      already: assets.length - inserted.length,
      photos: photosOf(inserted),
    };
  });
  await enqueueGalleryProofs(result.photos, found.watermarkHash, { logger });
  return {
    message: GALLERY_MESSAGES.itemsAdded(result.added, result.already),
    added: result.added,
    already: result.already,
  };
}

/**
 * "Tirar da galeria" (F.5.1): só com a escolha ainda aberta (rascunho ou aguardando escolha). A
 * cascata leva o ♥, as sugestões e os pedidos de ajuste do item; `selection_version` sobe (quem
 * está revisando a escolha confere de novo). A mídia continua na biblioteca; a prova e a grade são
 * apagadas do disco depois do commit.
 */
export async function removeGalleryItems(
  ctx: RequestContext,
  input: unknown,
): Promise<{ message: string; removed: number }> {
  const data = parseInput(removeGalleryItemsSchema, input);
  const found = await galleryForAction(ctx, data.galleryUlid, 'update');
  const removed = await withTransaction(async (tx) => {
    const gallery = await lockGallery(tx, found.id);
    if (gallery.status === GalleryStatus.Closed) {
      throw new ConflictError(GALLERY_MESSAGES.itemsLockedClosed);
    }
    if (!ALLOWS_REMOVAL.includes(gallery.status)) {
      throw new ConflictError(GALLERY_MESSAGES.removeLockedSubmitted);
    }
    const items = await tx
      .select({
        id: galleryItems.id,
        proofPath: galleryItems.proofPath,
        gridPath: galleryItems.gridPath,
      })
      .from(galleryItems)
      .where(
        and(eq(galleryItems.galleryId, gallery.id), inArray(galleryItems.ulid, data.itemUlids)),
      )
      .for('update');
    await assertClientActive(tx, gallery.clientId);
    if (items.length !== data.itemUlids.length) {
      throw new NotFoundError(GALLERY_MESSAGES.itemsGone);
    }
    await tx.delete(galleryItems).where(
      inArray(
        galleryItems.id,
        items.map((item) => item.id),
      ),
    );
    await tx
      .update(galleries)
      .set({ selectionVersion: sql`${galleries.selectionVersion} + 1`, updatedAt: new Date() })
      .where(eq(galleries.id, gallery.id));
    return items;
  });
  const storage = getStorage();
  for (const item of removed) {
    for (const relative of [item.proofPath, item.gridPath]) {
      if (relative !== null) {
        await storage.delete(relative).catch((error: unknown) => {
          logger.warn(
            { err: error },
            'Não foi possível apagar a prova de um item tirado da galeria',
          );
        });
      }
    }
  }
  return { message: GALLERY_MESSAGES.itemsRemoved(removed.length), removed: removed.length };
}

/** "☆ Destacar" / "★ Destaque" (F.2.1-B): `update` na galeria do item. */
export async function setItemHighlight(
  ctx: RequestContext,
  input: unknown,
): Promise<{ item: GalleryItemRow; message: string }> {
  const data = parseInput(setItemHighlightSchema, input);
  const { item: found, gallery } = await findItemByUlid(data.itemUlid);
  await assertClientActive(getDb(), gallery.clientId);
  assertCan(ctx, galleryPolicy, 'update', gallery);
  const item = await withTransaction(async (tx) => {
    await lockGallery(tx, gallery.id);
    const [updated] = await tx
      .update(galleryItems)
      .set({ highlighted: data.highlighted, updatedAt: new Date() })
      .where(and(eq(galleryItems.id, found.id), eq(galleryItems.galleryId, gallery.id)))
      .returning();
    await assertClientActive(tx, gallery.clientId);
    if (updated === undefined) {
      throw new NotFoundError(GALLERY_MESSAGES.itemsGone);
    }
    return updated;
  });
  return { item, message: GALLERY_MESSAGES.itemHighlighted(data.highlighted) };
}

/** Erros de validação do envio com `?galeria=` (papel inválido). */
export function parseGalleryUploadRole(value: string | null): GalleryUploadRole {
  if (value === null || value === '' || value === 'prova' || value === 'proof') {
    return 'proof';
  }
  if (value === 'final' || value === 'editada') {
    return 'final';
  }
  throw ValidationError.field('papel', GALLERY_MESSAGES.invalidChoice);
}
