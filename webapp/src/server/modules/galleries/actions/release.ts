import 'server-only';
import { and, count, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { galleryItemPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { getDb, type Transaction, withTransaction } from '@/server/db/client';
import {
  galleries,
  galleryItems,
  gallerySelectionItems,
  gallerySubmissions,
  mediaAssets,
} from '@/server/db/schema';
import { ConflictError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { GalleryEventKind, GalleryItemKind, GalleryStatus } from '@/shared/enums';
import { GALLERY_MESSAGES, releaseCheck } from '@/shared/rules/galleries';
import {
  externalFinalUrlSchema,
  releaseDownloadsSchema,
  setItemFinalSchema,
} from '@/shared/schemas/galleries';
import { recordGalleryActivity, recordGalleryEvent } from '../activity';
import { expireActiveDownloads, removeDownloadFiles } from '../downloads';
import { audienceLabel, galleryAudience, sendAudienceMail } from '../notify';
import {
  assertClientActive,
  findItemByUlid,
  type GalleryItemRow,
  type GalleryRow,
  lockGallery,
} from '../records';
import { transitionGallery } from '../transition';
import { clientTimeZone, galleryForAction } from './shared';

/**
 * Entrega (ESPEC-FASES-2-4, F.5.1 e F.2.1-H):
 *
 * - `releaseDownloads` (`deliver`): escolhidas, todas ou as marcadas; `releaseCheck` exige o
 *   motivo quando a liberação passa do pacote sem as extras pagas ("Liberar sem pagamento",
 *   registrado na auditoria); grava `released_at/by`, soma `release_version`, passa para
 *   "Entregue", expira os .zip velhos (arquivos apagados depois do commit) e manda
 *   `gallery-released` a todas as pessoas com e-mail (G-D11);
 * - `setItemFinal` / `setExternalFinalUrl` (`update`): a editada (outra mídia da biblioteca do
 *   mesmo cliente) ou o link `https://` do master de vídeo; foto já liberada soma
 *   `release_version` (o .zip velho expira).
 *
 * Ordem das travas: galeria → itens → mídia (FOR SHARE) → cliente (FOR KEY SHARE).
 */

export interface ReleaseResult {
  released: number;
  releaseVersion: number;
  message: string;
}

/** As extras da última escolha estão pagas? (sem escolha: não.) */
async function lastExtrasPaid(tx: Transaction, galleryId: number): Promise<boolean> {
  const [last] = await tx
    .select({ paidAt: gallerySubmissions.extrasPaidAt, extras: gallerySubmissions.extraCount })
    .from(gallerySubmissions)
    .where(eq(gallerySubmissions.galleryId, galleryId))
    .orderBy(desc(gallerySubmissions.round))
    .limit(1);
  return last !== undefined && (last.extras === 0 || last.paidAt !== null);
}

async function targetItems(
  tx: Transaction,
  gallery: GalleryRow,
  scope: 'selection' | 'all' | 'items',
  itemUlids: readonly string[],
): Promise<Array<{ id: number; releasedAt: Date | null }>> {
  const base = and(
    eq(galleryItems.galleryId, gallery.id),
    eq(galleryItems.clientId, gallery.clientId),
  );
  if (scope === 'all') {
    return tx
      .select({ id: galleryItems.id, releasedAt: galleryItems.releasedAt })
      .from(galleryItems)
      .where(base);
  }
  if (scope === 'selection') {
    return tx
      .select({ id: galleryItems.id, releasedAt: galleryItems.releasedAt })
      .from(gallerySelectionItems)
      .innerJoin(galleryItems, eq(galleryItems.id, gallerySelectionItems.itemId))
      .where(and(eq(gallerySelectionItems.galleryId, gallery.id), base));
  }
  const ulids = [...new Set(itemUlids)];
  const rows = await tx
    .select({ id: galleryItems.id, releasedAt: galleryItems.releasedAt })
    .from(galleryItems)
    .where(and(base, inArray(galleryItems.ulid, ulids)));
  if (rows.length !== ulids.length) {
    throw new NotFoundError(GALLERY_MESSAGES.itemsGone);
  }
  return rows;
}

/** "Liberar download" (F.2.1-H). */
export async function releaseDownloads(
  ctx: RequestContext,
  input: unknown,
  options: { now?: Date } = {},
): Promise<ReleaseResult> {
  const data = parseInput(releaseDownloadsSchema, input);
  const now = options.now ?? new Date();
  const actor = requireContextUser(ctx);
  const found = await galleryForAction(ctx, data.galleryUlid, 'deliver');
  const client = await assertClientActive(getDb(), found.clientId);

  const outcome = await withTransaction(async (tx) => {
    const gallery = await lockGallery(tx, found.id);
    if (gallery.status === GalleryStatus.Draft) {
      throw new ConflictError(GALLERY_MESSAGES.releaseNotPublished);
    }
    if (!GalleryStatus.isLive(gallery.status)) {
      throw new ConflictError(GALLERY_MESSAGES.selectionNotOpen);
    }
    if (gallery.releaseVersion !== data.expectedReleaseVersion) {
      throw new ConflictError(GALLERY_MESSAGES.releaseStale);
    }
    const targets = await targetItems(tx, gallery, data.scope, data.itemUlids);
    const fresh = targets.filter((item) => item.releasedAt === null).map((item) => item.id);
    if (fresh.length === 0) {
      return { gallery, released: 0, oldZips: [] as string[] };
    }
    const [{ total: alreadyReleased } = { total: 0 }] = await tx
      .select({ total: count() })
      .from(galleryItems)
      .where(and(eq(galleryItems.galleryId, gallery.id), isNotNull(galleryItems.releasedAt)));
    const check = releaseCheck({
      included: gallery.includedCount,
      alreadyReleased,
      toRelease: fresh.length,
      extrasPaid: await lastExtrasPaid(tx, gallery.id),
    });
    if (check.kind === 'needs_reason' && data.unpaidReason === null) {
      throw ValidationError.field(
        'unpaidReason',
        GALLERY_MESSAGES.releaseNeedsReason(check.extraCount),
      );
    }
    await tx
      .update(galleryItems)
      .set({ releasedAt: now, releasedBy: actor.id, updatedAt: now })
      .where(and(inArray(galleryItems.id, fresh), isNull(galleryItems.releasedAt)));
    const changes = {
      releaseVersion: gallery.releaseVersion + 1,
      lastActivityAt: now,
    };
    const after =
      gallery.status === GalleryStatus.Delivered
        ? (
            await tx
              .update(galleries)
              .set({ ...changes, updatedAt: now })
              .where(eq(galleries.id, gallery.id))
              .returning()
          )[0]
        : await transitionGallery(tx, gallery, GalleryStatus.Delivered, {
            ...changes,
            deliveredAt: now,
          });
    if (after === undefined) {
      throw new NotFoundError(GALLERY_MESSAGES.galleryNotFound);
    }
    const oldZips = await expireActiveDownloads(tx, gallery.id, now);
    const unpaidReason = check.kind === 'needs_reason' ? data.unpaidReason : null;
    await recordGalleryEvent(tx, {
      gallery: after,
      kind: GalleryEventKind.Released,
      userId: actor.id,
      details: { items: fresh.length, scope: data.scope, unpaidReason },
    });
    await recordGalleryActivity(tx, {
      ctx,
      gallery: after,
      description: 'released',
      properties: {
        items: fresh.length,
        scope: data.scope,
        release_version: after.releaseVersion,
        unpaidReason,
      },
    });
    await assertClientActive(tx, after.clientId);
    return { gallery: after, released: fresh.length, oldZips };
  });

  if (outcome.released === 0) {
    return {
      released: 0,
      releaseVersion: outcome.gallery.releaseVersion,
      message: GALLERY_MESSAGES.releaseNothingNew,
    };
  }
  await removeDownloadFiles(outcome.oldZips);
  const { gallery } = outcome;
  const audience = await galleryAudience(getDb(), gallery);
  await sendAudienceMail(
    'gallery-released',
    audience,
    (person) => ({
      recipientName: person.name,
      clientName: client.name,
      galleryTitle: gallery.title,
      galleryUlid: gallery.ulid,
      count: outcome.released,
      expiresAt: gallery.expiresAt?.toISOString() ?? null,
      timezone: clientTimeZone(client),
      galleryUrl: person.url,
    }),
    { clientUlid: client.ulid, galleryUlid: gallery.ulid },
  );
  return {
    released: outcome.released,
    releaseVersion: gallery.releaseVersion,
    message: GALLERY_MESSAGES.released(outcome.released, audienceLabel(audience)),
  };
}

/** Item da agência para editar a entrega (404, cliente arquivado 404, `update` → 403). */
async function itemForUpdate(ctx: RequestContext, itemUlid: string) {
  const { item, gallery } = await findItemByUlid(itemUlid);
  await assertClientActive(getDb(), gallery.clientId);
  assertCan(ctx, galleryItemPolicy, 'update', { gallery });
  return { item, gallery };
}

/** Item travado depois da galeria (mesma ordem dos outros casos de uso). */
async function lockItem(tx: Transaction, itemId: number): Promise<GalleryItemRow> {
  const [item] = await tx
    .select()
    .from(galleryItems)
    .where(eq(galleryItems.id, itemId))
    .for('no key update')
    .limit(1);
  if (item === undefined) {
    throw new NotFoundError(GALLERY_MESSAGES.itemsGone);
  }
  return item;
}

/**
 * Foto já liberada mudou de arquivo (editada trocada, pelo seletor ou pelo envio; link do master):
 * nova versão da liberação e os .zip ativos expiram. Devolve os arquivos para apagar depois do
 * commit (`removeDownloadFiles`). A galeria vem travada (`lockGallery`), com a versão atual.
 */
export async function bumpReleaseIfReleased(
  tx: Transaction,
  gallery: Pick<GalleryRow, 'id' | 'releaseVersion'>,
  item: Pick<GalleryItemRow, 'releasedAt'>,
  now: Date,
): Promise<string[]> {
  if (item.releasedAt === null) {
    return [];
  }
  await tx
    .update(galleries)
    .set({ releaseVersion: gallery.releaseVersion + 1, updatedAt: now })
    .where(eq(galleries.id, gallery.id));
  return expireActiveDownloads(tx, gallery.id, now);
}

/** "Trocar editada" de uma foto (ou tirar a editada, `assetUlid = null`). */
export async function setItemFinal(
  ctx: RequestContext,
  input: unknown,
  options: { now?: Date } = {},
): Promise<{ message: string }> {
  const data = parseInput(setItemFinalSchema, input);
  const now = options.now ?? new Date();
  const found = await itemForUpdate(ctx, data.itemUlid);
  const result = await withTransaction(async (tx) => {
    const gallery = await lockGallery(tx, found.gallery.id);
    const item = await lockItem(tx, found.item.id);
    let filename: string | null = null;
    let finalId: number | null = null;
    if (data.assetUlid !== null) {
      if (!isUlid(data.assetUlid)) {
        throw new NotFoundError(GALLERY_MESSAGES.itemsGone);
      }
      const [asset] = await tx
        .select({ id: mediaAssets.id, filename: mediaAssets.filename })
        .from(mediaAssets)
        .where(
          and(
            eq(mediaAssets.ulid, data.assetUlid),
            eq(mediaAssets.clientId, gallery.clientId),
            isNull(mediaAssets.deletedAt),
          ),
        )
        .for('share')
        .limit(1);
      if (asset === undefined) {
        throw new NotFoundError(GALLERY_MESSAGES.itemsGone);
      }
      if (asset.id === item.mediaAssetId) {
        throw ValidationError.field('assetUlid', GALLERY_MESSAGES.finalSameAsItem);
      }
      finalId = asset.id;
      filename = asset.filename;
    }
    if (item.finalMediaAssetId === finalId) {
      return { filename, oldZips: [] as string[] };
    }
    await tx
      .update(galleryItems)
      .set({ finalMediaAssetId: finalId, updatedAt: now })
      .where(eq(galleryItems.id, item.id));
    const oldZips = await bumpReleaseIfReleased(tx, gallery, item, now);
    await assertClientActive(tx, gallery.clientId);
    return { filename, oldZips };
  });
  await removeDownloadFiles(result.oldZips, logger);
  return {
    message:
      result.filename === null
        ? GALLERY_MESSAGES.finalRemoved
        : GALLERY_MESSAGES.finalSet(result.filename),
  };
}

/**
 * Link `https://` do master de um vídeo (100 MB+). `url` vazio tira o link. Foto → 422 (a foto
 * recebe a editada pelo envio).
 */
export async function setExternalFinalUrl(
  ctx: RequestContext,
  input: unknown,
  options: { now?: Date } = {},
): Promise<{ message: string }> {
  const raw = (input ?? {}) as { itemUlid?: unknown; url?: unknown };
  const removing = typeof raw.url === 'string' && raw.url.trim() === '';
  const data = removing
    ? {
        itemUlid: String(raw.itemUlid ?? '')
          .trim()
          .toUpperCase(),
        url: null,
      }
    : parseInput(externalFinalUrlSchema, input);
  const now = options.now ?? new Date();
  const found = await itemForUpdate(ctx, data.itemUlid);
  if (found.item.kind !== GalleryItemKind.Video) {
    throw ValidationError.field('url', GALLERY_MESSAGES.externalUrlVideoOnly);
  }
  const oldZips = await withTransaction(async (tx) => {
    const gallery = await lockGallery(tx, found.gallery.id);
    const item = await lockItem(tx, found.item.id);
    if (item.externalFinalUrl === data.url) {
      return [] as string[];
    }
    await tx
      .update(galleryItems)
      .set({ externalFinalUrl: data.url, updatedAt: now })
      .where(eq(galleryItems.id, item.id));
    const zips = await bumpReleaseIfReleased(tx, gallery, item, now);
    await assertClientActive(tx, gallery.clientId);
    return zips;
  });
  await removeDownloadFiles(oldZips, logger);
  return {
    message:
      data.url === null ? GALLERY_MESSAGES.externalUrlRemoved : GALLERY_MESSAGES.externalUrlSaved,
  };
}
