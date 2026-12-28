import 'server-only';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import { mediaAssets, postMedia, posts } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { POST_MESSAGES } from './rules';

/**
 * Leitura dos registros do post por ULID: **sem** escopo de tenant (quem
 * chama autoriza pela policy, que responde 403 para post de cliente alheio)
 * e sem os excluídos (soft delete → 404), como o route binding do Laravel
 * (POSTS-148).
 */

export type PostRow = typeof posts.$inferSelect;
export type PostMediaRow = typeof postMedia.$inferSelect;

/** Post por ULID; ULID malformado, inexistente ou excluído → 404. */
export async function findPostByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
  options: { forUpdate?: boolean } = {},
): Promise<PostRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(POST_MESSAGES.postNotFound);
  }
  const query = db
    .select()
    .from(posts)
    .where(and(eq(posts.ulid, ulid), isNull(posts.deletedAt)))
    .limit(1);
  const [post] = options.forUpdate ? await query.for('update') : await query;
  if (post === undefined) {
    throw new NotFoundError(POST_MESSAGES.postNotFound);
  }
  return post;
}

/** Post por id, travado para atualização (dentro de uma transação). */
export async function lockPostById(id: number, db: DbOrTx): Promise<PostRow> {
  const [post] = await db.select().from(posts).where(eq(posts.id, id)).limit(1).for('update');
  if (post === undefined) {
    throw new NotFoundError(POST_MESSAGES.postNotFound);
  }
  return post;
}

export interface PostMediaWithAsset extends PostMediaRow {
  filename: string;
  checksum: string | null;
  assetUlid: string;
  assetDeletedAt: Date | null;
}

/** Mídias do post em ordem de posição, com nome e checksum da mídia (inclusive a excluída). */
export async function loadPostMedia(
  postId: number,
  db: DbOrTx = getDb(),
): Promise<PostMediaWithAsset[]> {
  const rows = await db
    .select({
      item: postMedia,
      filename: mediaAssets.filename,
      checksum: mediaAssets.checksum,
      assetUlid: mediaAssets.ulid,
      assetDeletedAt: mediaAssets.deletedAt,
    })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(eq(postMedia.postId, postId))
    .orderBy(asc(postMedia.position), asc(postMedia.id));
  return rows.map((row) => ({
    ...row.item,
    filename: row.filename,
    checksum: row.checksum,
    assetUlid: row.assetUlid,
    assetDeletedAt: row.assetDeletedAt,
  }));
}

/** Quantos posts irmãos apontam para este (`sibling_group_id`). */
export async function countSiblings(postId: number, db: DbOrTx = getDb()): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(posts)
    .where(eq(posts.siblingGroupId, postId));
  return row?.total ?? 0;
}
