import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { mediaAssets, postMedia } from '@/server/db/schema';
import { DomainError, ValidationError } from '@/server/lib/errors';
import { deleteMediaAsset } from '@/server/modules/media/actions/delete-media';
import { savePostDraft } from '@/server/modules/posts/actions/save-post';
import { PostType, RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import {
  attachMediaToPost,
  createClient,
  createMediaAsset,
  createPost,
  createUser,
} from '../../helpers/factories';
import { holdLock, lockWaiters, settle } from '../../helpers/locks';
import { setupTemporaryStorage } from '../../helpers/media';

/**
 * Exclusão de mídia na Biblioteca × salvamento do post ao mesmo tempo (B-09; MIDIA-035,
 * MIDIA-127, POSTS-042): o salvamento lê as mídias com `FOR KEY SHARE`, e a exclusão as
 * trava com `FOR UPDATE`. Quem chega depois espera; nunca as duas passam, deixando o post
 * apontando para uma mídia excluída e sem arquivo. A ordem entre as transações é forçada
 * por travas (`holdLock`), sem espera fixa.
 */

const storage = setupTemporaryStorage('rj-media-race-');

/** Mídia com o original, a miniatura e o preview gravados de verdade. */
async function assetWithFiles(clientId: number, filename: string) {
  const asset = await createMediaAsset({ clientId, filename });
  const paths = {
    localPath: `clients/${clientId}/midia/${asset.ulid}-x.jpg`,
    localThumbPath: `clients/${clientId}/derivados/${asset.ulid}-thumb.webp`,
    localPreviewPath: `clients/${clientId}/derivados/${asset.ulid}-preview.webp`,
  };
  for (const relative of Object.values(paths)) {
    await mkdir(path.dirname(path.join(storage.root(), relative)), { recursive: true });
    await writeFile(path.join(storage.root(), relative), 'conteúdo');
  }
  await getDb().update(mediaAssets).set(paths).where(eq(mediaAssets.id, asset.id));
  return { ...asset, ...paths };
}

function filesExist(asset: {
  localPath: string;
  localThumbPath: string;
  localPreviewPath: string;
}) {
  return [asset.localPath, asset.localThumbPath, asset.localPreviewPath].map((relative) =>
    existsSync(path.join(storage.root(), relative)),
  );
}

async function linkedMedia(postId: number) {
  return getDb()
    .select({ assetId: postMedia.mediaAssetId, deletedAt: mediaAssets.deletedAt })
    .from(postMedia)
    .innerJoin(mediaAssets, eq(mediaAssets.id, postMedia.mediaAssetId))
    .where(eq(postMedia.postId, postId))
    .orderBy(asc(postMedia.position));
}

/**
 * Espera até a operação terminar ou haver `count` conexões paradas numa trava (o que vier
 * antes). Sem a trava compartilhada, a operação que devia esperar termina na hora — e o
 * teste segue para as conferências, que então falham com o estado errado, em vez de
 * estourar o tempo de espera.
 */
async function settledOrWaiting(
  promise: Promise<unknown>,
  count: number,
  timeoutMs = 10_000,
): Promise<void> {
  let done = false;
  promise.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  const deadline = Date.now() + timeoutMs;
  while (!done && (await lockWaiters()) < count) {
    if (Date.now() > deadline) {
      throw new Error(`esperava ${count} conexão(ões) numa trava ou a operação terminada`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function scenario() {
  const client = await createClient({ name: 'Acme Café' });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
  const ctx = await contextFor(gestor);
  const a = await assetWithFiles(client.id, 'a.jpg');
  const b = await assetWithFiles(client.id, 'b.jpg');
  const post = await createPost({
    clientId: client.id,
    type: PostType.Carousel,
    caption: 'Carrossel',
    scheduledAt: null,
  });
  await attachMediaToPost(post, a);
  return { client, ctx, a, b, post };
}

describe('exclusão de mídia × salvamento do post (B-09)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('o salvamento travou a mídia primeiro: a exclusão espera, vê o vínculo novo e responde "em uso"; os arquivos ficam', async () => {
    const s = await scenario();
    // Segura o salvamento depois da leitura das mídias: o DELETE de post_media espera.
    const hold = await holdLock('select id from post_media where post_id = $1 for update', [
      s.post.id,
    ]);
    let released = false;
    try {
      const save = settle(
        savePostDraft(
          s.ctx,
          {
            postUlid: s.post.ulid,
            type: PostType.Carousel,
            caption: 'Carrossel',
            media: [s.a.ulid, s.b.ulid],
          },
          { mode: 'autosave' },
        ),
      );
      await settledOrWaiting(save, 1);
      const removal = settle(deleteMediaAsset(s.ctx, s.b.ulid));
      // Com a trava compartilhada, a exclusão fica parada na mídia que o salvamento leu.
      await settledOrWaiting(removal, 2);
      await hold.release();
      released = true;

      const saved = await save;
      expect(saved.ok).toBe(true);
      const removed = await removal;
      expect(removed.ok).toBe(false);
      const error = removed.ok ? null : removed.error;
      expect(error).toBeInstanceOf(DomainError);
      expect(error).toMatchObject({ status: 409, code: 'media_in_use' });
    } finally {
      if (!released) {
        await hold.release();
      }
    }
    expect(await linkedMedia(s.post.id)).toEqual([
      { assetId: s.a.id, deletedAt: null },
      { assetId: s.b.id, deletedAt: null },
    ]);
    expect(filesExist(s.b)).toEqual([true, true, true]);
  });

  it('a exclusão travou a mídia primeiro: o salvamento espera, relê a linha já excluída e recusa no campo Mídia, sem gravar', async () => {
    const s = await scenario();
    // A exclusão em andamento: a mídia travada e já marcada como excluída, sem confirmar.
    const removal = await holdLock([
      ['select id from media_assets where id = $1 for update', [s.b.id]],
      ['update media_assets set deleted_at = now() where id = $1', [s.b.id]],
    ]);
    let released = false;
    let outcome: Awaited<ReturnType<typeof settle>>;
    try {
      const save = settle(
        savePostDraft(
          s.ctx,
          {
            postUlid: s.post.ulid,
            type: PostType.Carousel,
            caption: 'Carrossel corrigido',
            media: [s.a.ulid, s.b.ulid],
          },
          { mode: 'autosave' },
        ),
      );
      // Com a trava compartilhada, o salvamento fica parado na mídia que a exclusão travou.
      await settledOrWaiting(save, 1);
      await removal.release();
      released = true;
      outcome = await save;
    } finally {
      if (!released) {
        await removal.release();
      }
    }
    expect(outcome.ok).toBe(false);
    const error = outcome.ok ? null : outcome.error;
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors.media).toEqual([
      'A mídia "b.jpg" foi excluída da biblioteca. Remova-a do post e escolha outra.',
    ]);
    // Nada gravado: o post continua só com a mídia A, na versão 1.
    expect(await linkedMedia(s.post.id)).toEqual([{ assetId: s.a.id, deletedAt: null }]);
  });
});
