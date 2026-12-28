import { asc, eq, sql } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { type mediaAssets, postMedia, posts, postVersions } from '@/server/db/schema';
import { PostType } from '@/shared/enums';
import {
  attachMediaToPost,
  createMediaAsset,
  createPost,
  daysFromNow,
  type PostAttrs,
  type PostRow,
} from './factories';

/**
 * Apoio dos testes da revisão de vídeo (ESPEC-FASE-5, trilha V): post com vídeo, a foto da versão
 * em `post_versions` (o que o composer grava a cada versão) e uma versão nova com outra mídia,
 * como a equipe faria depois de "Solicitar ajustes".
 */

type MediaAssetRow = typeof mediaAssets.$inferSelect;

/** Grava a foto da versão atual do post (mídias na ordem), se ainda não existir. */
export async function recordVersionSnapshot(post: Pick<PostRow, 'id'>): Promise<void> {
  const db = getDb();
  const [row] = await db.select().from(posts).where(eq(posts.id, post.id));
  if (row === undefined) {
    throw new Error('post sumiu');
  }
  const media = await db
    .select({
      mediaAssetId: postMedia.mediaAssetId,
      position: postMedia.position,
      altText: postMedia.altText,
    })
    .from(postMedia)
    .where(eq(postMedia.postId, post.id))
    .orderBy(asc(postMedia.position));
  await db
    .insert(postVersions)
    .values({
      postId: post.id,
      version: row.currentVersion,
      snapshot: {
        type: row.type,
        caption: row.caption,
        status: row.status,
        media: media.map((item) => ({
          media_asset_id: item.mediaAssetId,
          position: item.position,
          alt_text: item.altText,
        })),
      },
      changeSummary: 'Conteúdo alterado',
    })
    .onConflictDoNothing();
}

/** Post (Reel) com um vídeo de `seconds` segundos, pronto para enviar, com a foto da versão 1. */
export async function videoPost(
  clientId: number,
  accountId: number,
  options: { seconds?: number; attrs?: PostAttrs } = {},
): Promise<{ post: PostRow; video: MediaAssetRow }> {
  const post = await createPost({
    clientId,
    socialAccountId: accountId,
    type: PostType.Reel,
    caption: 'Vídeo para aprovação #cafe',
    scheduledAt: daysFromNow(10),
    ...options.attrs,
  });
  const video = await createMediaAsset({
    clientId,
    kind: 'video',
    videoSeconds: options.seconds ?? 45,
  });
  await attachMediaToPost(post, video);
  await recordVersionSnapshot(post);
  return { post, video };
}

/**
 * Versão nova do post com outras mídias (o que a equipe faz depois do pedido de ajuste): troca
 * `post_media`, sobe `current_version` e grava a foto da versão nova. O status fica como está
 * (a decisão já o deixou em "Ajustes solicitados" ou "Reprovado").
 */
export async function newVersionWith(
  post: Pick<PostRow, 'id'>,
  assets: ReadonlyArray<Pick<MediaAssetRow, 'id'>>,
): Promise<PostRow> {
  const db = getDb();
  await recordVersionSnapshot(post);
  await db.delete(postMedia).where(eq(postMedia.postId, post.id));
  for (const [index, asset] of assets.entries()) {
    await attachMediaToPost(post, asset, { position: index });
  }
  const [updated] = await db
    .update(posts)
    .set({ currentVersion: sql`${posts.currentVersion} + 1` })
    .where(eq(posts.id, post.id))
    .returning();
  if (updated === undefined) {
    throw new Error('post sumiu');
  }
  await recordVersionSnapshot(updated);
  return updated;
}
