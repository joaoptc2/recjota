import 'server-only';
import { and, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import { galleries, galleryItems, postMedia, posts } from '@/server/db/schema';

/**
 * Guardas da biblioteca para as fotos das galerias (ESPEC-FASES-2-4, F.8.6 e F.9).
 *
 * O arquivo em alta de uma foto de galeria só sai depois da liberação: as rotas públicas da
 * galeria leem só a prova e a grade, e a entrega autenticada da biblioteca (`resolveMediaFile`)
 * recusa, para quem não é da agência, a mídia que é foto ou editada de uma galeria sem liberação
 * — a menos que ela já esteja num post não excluído (o portal vê as mídias dos posts) ou que
 * alguma galeria já a tenha liberado.
 */

/** A mídia é foto ou editada de galeria ainda não liberada (e não está em post nem liberada)? */
export async function isUnreleasedGalleryMedia(
  assetId: number,
  db: DbOrTx = getDb(),
): Promise<boolean> {
  const references = or(
    eq(galleryItems.mediaAssetId, assetId),
    eq(galleryItems.finalMediaAssetId, assetId),
  );
  const [unreleased] = await db
    .select({ id: galleryItems.id })
    .from(galleryItems)
    .where(and(references, isNull(galleryItems.releasedAt)))
    .limit(1);
  if (unreleased === undefined) {
    return false;
  }
  const [released] = await db
    .select({ id: galleryItems.id })
    .from(galleryItems)
    .where(and(references, isNotNull(galleryItems.releasedAt)))
    .limit(1);
  if (released !== undefined) {
    return false;
  }
  const [inPost] = await db
    .select({ one: sql<number>`1` })
    .from(postMedia)
    .innerJoin(posts, eq(posts.id, postMedia.postId))
    .where(and(eq(postMedia.mediaAssetId, assetId), isNull(posts.deletedAt)))
    .limit(1);
  return inPost === undefined;
}

/** Título de uma galeria que usa a mídia (como foto ou editada), ou nulo. */
export async function galleryUsingMedia(assetId: number, db: DbOrTx): Promise<string | null> {
  const [row] = await db
    .select({ title: galleries.title })
    .from(galleryItems)
    .innerJoin(galleries, eq(galleries.id, galleryItems.galleryId))
    .where(or(eq(galleryItems.mediaAssetId, assetId), eq(galleryItems.finalMediaAssetId, assetId)))
    .orderBy(galleries.id)
    .limit(1);
  return row?.title ?? null;
}
