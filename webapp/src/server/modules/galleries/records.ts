import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { type DbOrTx, getDb, type Transaction } from '@/server/db/client';
import {
  clients,
  galleries,
  type galleryComments,
  galleryItems,
  galleryReviewers,
} from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { CLIENT_MESSAGES } from '@/server/modules/clients/rules';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';

/**
 * Carregar por ULID **sem escopo de tenant** (a negativa vem da policy, 403) e travar na ordem do
 * módulo (ESPEC-FASES-2-4, F.5): `galleries` → `gallery_items` → `gallery_reviewers` →
 * `gallery_downloads` → `media_folders` → `media_assets` (FOR SHARE), e o cliente por último
 * (`FOR KEY SHARE`, a mesma ordem da exclusão LGPD, que trava o cliente depois das linhas dele).
 * ULID malformado ou inexistente → 404.
 */

export type GalleryRow = typeof galleries.$inferSelect;
export type GalleryItemRow = typeof galleryItems.$inferSelect;
export type GalleryReviewerRow = typeof galleryReviewers.$inferSelect;
export type GalleryCommentRow = typeof galleryComments.$inferSelect;

function notFound(): NotFoundError {
  return new NotFoundError(GALLERY_MESSAGES.galleryNotFound);
}

/** Galeria por ULID (sem escopo). */
export async function findGalleryByUlid(ulid: string, db: DbOrTx = getDb()): Promise<GalleryRow> {
  if (!isUlid(ulid)) {
    throw notFound();
  }
  const [gallery] = await db.select().from(galleries).where(eq(galleries.ulid, ulid)).limit(1);
  if (gallery === undefined) {
    throw notFound();
  }
  return gallery;
}

/**
 * Trava a galeria para um caso de uso (`FOR NO KEY UPDATE`): serializa as edições sem bloquear o
 * `FOR KEY SHARE` das chaves estrangeiras de `gallery_events` e `gallery_selection_items`.
 */
export async function lockGallery(tx: Transaction, galleryId: number): Promise<GalleryRow> {
  const [gallery] = await tx
    .select()
    .from(galleries)
    .where(eq(galleries.id, galleryId))
    .for('no key update')
    .limit(1);
  if (gallery === undefined) {
    throw notFound();
  }
  return gallery;
}

/**
 * Confere que o cliente da galeria segue ativo (nem arquivado nem excluído), por último na ordem
 * das travas. Arquivado ou excluído → 404, como a mídia de cliente arquivado.
 */
export async function assertClientActive(
  tx: DbOrTx,
  clientId: number,
): Promise<{ id: number; ulid: string; name: string; timezone: string | null }> {
  const [client] = await tx
    .select({ id: clients.id, ulid: clients.ulid, name: clients.name, timezone: clients.timezone })
    .from(clients)
    .where(and(eq(clients.id, clientId), isNull(clients.deletedAt)))
    .for('key share')
    .limit(1);
  if (client === undefined) {
    throw new NotFoundError(CLIENT_MESSAGES.clientNotFound);
  }
  return client;
}

/** Item por ULID com a galeria (sem escopo). */
export async function findItemByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<{ item: GalleryItemRow; gallery: GalleryRow }> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(GALLERY_MESSAGES.itemsGone);
  }
  const [row] = await db
    .select({ item: galleryItems, gallery: galleries })
    .from(galleryItems)
    .innerJoin(galleries, eq(galleries.id, galleryItems.galleryId))
    .where(eq(galleryItems.ulid, ulid))
    .limit(1);
  if (row === undefined) {
    throw new NotFoundError(GALLERY_MESSAGES.itemsGone);
  }
  return row;
}

/** Pessoa da galeria por ULID com a galeria (sem escopo). */
export async function findReviewerByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<{ reviewer: GalleryReviewerRow; gallery: GalleryRow }> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(GALLERY_MESSAGES.reviewerNotFound);
  }
  const [row] = await db
    .select({ reviewer: galleryReviewers, gallery: galleries })
    .from(galleryReviewers)
    .innerJoin(galleries, eq(galleries.id, galleryReviewers.galleryId))
    .where(eq(galleryReviewers.ulid, ulid))
    .limit(1);
  if (row === undefined) {
    throw new NotFoundError(GALLERY_MESSAGES.reviewerNotFound);
  }
  return row;
}

/** Trava uma pessoa da galeria (depois da galeria, na ordem do módulo). */
export async function lockReviewer(
  tx: Transaction,
  reviewerId: number,
): Promise<GalleryReviewerRow> {
  const [reviewer] = await tx
    .select()
    .from(galleryReviewers)
    .where(eq(galleryReviewers.id, reviewerId))
    .for('update')
    .limit(1);
  if (reviewer === undefined) {
    throw new NotFoundError(GALLERY_MESSAGES.reviewerNotFound);
  }
  return reviewer;
}
