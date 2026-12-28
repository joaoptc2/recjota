import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as mediaRoute } from '@/app/api/midia/[ulid]/[variante]/route';
import { getDb } from '@/server/db/client';
import { galleryItems, mediaAssets } from '@/server/db/schema';
import { removeGalleryItems } from '@/server/modules/galleries/actions/items';
import { deleteMediaAsset, deleteMediaAssets } from '@/server/modules/media/actions/delete-media';
import { RoleName } from '@/shared/enums';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachMediaToPost,
  createClient,
  createGallery,
  createGalleryItem,
  createMediaAsset,
  createPost,
  createUser,
  type MediaAssetRow,
} from '../../helpers/factories';
import { jpeg, setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

const storage = setupTemporaryStorage('rj-galeria-guarda-');

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
});

const VARIANTS = ['original', 'preview', 'miniatura'] as const;

/** Mídia com o original e os derivados gravados no disco. */
async function storedAsset(clientId: number): Promise<MediaAssetRow> {
  const asset = await createMediaAsset({ clientId });
  const content = await jpeg(320, 240);
  const files = {
    localPath: `clients/${clientId}/midia/${asset.ulid}-foto.jpg`,
    localThumbPath: `clients/${clientId}/derivados/${asset.ulid}-thumb.webp`,
    localPreviewPath: `clients/${clientId}/derivados/${asset.ulid}-preview.webp`,
  };
  for (const relative of Object.values(files)) {
    const absolute = path.join(storage.root(), relative);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
  const [row] = await getDb()
    .update(mediaAssets)
    .set({ ...files, mimeType: 'image/jpeg' })
    .where(eq(mediaAssets.id, asset.id))
    .returning();
  if (row === undefined) throw new Error('mídia sumiu');
  return row;
}

function get(ulid: string, variante: string) {
  return mediaRoute(new Request(`http://localhost:3000/api/midia/${ulid}/${variante}`), {
    params: Promise.resolve({ ulid, variante }),
  });
}

async function statuses(ulid: string): Promise<number[]> {
  const result: number[] = [];
  for (const variant of VARIANTS) {
    result.push((await get(ulid, variant)).status);
  }
  return result;
}

describe('o original da foto de galeria não sai antes da liberação (resolveMediaFile)', () => {
  it('portal: foto e editada sem liberação → 404 em todas as variantes; agência vê; liberada, o portal vê', async () => {
    const client = await createClient();
    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const gallery = await createGallery({ clientId: client.id, state: 'published' });
    const photo = await storedAsset(client.id);
    const edited = await storedAsset(client.id);
    const loose = await storedAsset(client.id);
    const item = await createGalleryItem({
      gallery,
      mediaAsset: photo,
      finalMediaAssetId: edited.id,
    });

    await signIn(portal.id);
    expect(await statuses(photo.ulid)).toEqual([404, 404, 404]);
    expect(await statuses(edited.ulid)).toEqual([404, 404, 404]);
    // Solta (fora de post e de galeria): o portal só baixa a mídia que vê pelos módulos, num post
    // ou numa galeria (ESPEC-FASE-5, P-D6, revisão adversarial).
    expect(await statuses(loose.ulid)).toEqual([404, 404, 404]);

    await signIn(gestor.id);
    expect(await statuses(loose.ulid)).toEqual([200, 200, 200]);
    expect(await statuses(photo.ulid)).toEqual([200, 200, 200]);
    expect(await statuses(edited.ulid)).toEqual([200, 200, 200]);

    await getDb()
      .update(galleryItems)
      .set({ releasedAt: new Date() })
      .where(eq(galleryItems.id, item.id));
    await signIn(portal.id);
    expect(await statuses(photo.ulid)).toEqual([200, 200, 200]);
    expect(await statuses(edited.ulid)).toEqual([200, 200, 200]);
  });

  it('a mídia que também está num post não excluído continua visível no portal; com o post excluído, não', async () => {
    const client = await createClient();
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    const gallery = await createGallery({ clientId: client.id, state: 'published' });
    const photo = await storedAsset(client.id);
    await createGalleryItem({ gallery, mediaAsset: photo });
    const post = await createPost({ clientId: client.id });
    await attachMediaToPost(post, photo);
    await signIn(viewer.id);
    expect(await statuses(photo.ulid)).toEqual([200, 200, 200]);

    const other = await storedAsset(client.id);
    await createGalleryItem({ gallery, mediaAsset: other });
    const deletedPost = await createPost({ clientId: client.id, deletedAt: new Date() });
    await attachMediaToPost(deletedPost, other);
    expect(await statuses(other.ulid)).toEqual([404, 404, 404]);
  });
});

describe('excluir mídia que está numa galeria (deleteMediaAsset)', () => {
  it('foto ou editada de galeria → 409 com o título; tirada da galeria, a exclusão passa', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const ctx = await contextFor(gestor);
    const gallery = await createGallery({
      clientId: client.id,
      title: 'Sessão consultório, dezembro',
    });
    const photo = await storedAsset(client.id);
    const edited = await storedAsset(client.id);
    const item = await createGalleryItem({
      gallery,
      mediaAsset: photo,
      finalMediaAssetId: edited.id,
    });

    for (const asset of [photo, edited]) {
      await expect(deleteMediaAsset(ctx, asset.ulid)).rejects.toMatchObject({
        status: 409,
        message: GALLERY_MESSAGES.assetInGallery('Sessão consultório, dezembro'),
      });
    }
    const bulk = await deleteMediaAssets(ctx, {
      clientUlid: client.ulid,
      assetUlids: [photo.ulid],
    });
    expect(bulk.deleted).toEqual([]);
    expect(bulk.message).toBe(GALLERY_MESSAGES.assetInGallery('Sessão consultório, dezembro'));
    const [kept] = await getDb().select().from(mediaAssets).where(eq(mediaAssets.id, photo.id));
    expect(kept?.deletedAt).toBeNull();

    await removeGalleryItems(ctx, { galleryUlid: gallery.ulid, itemUlids: [item.ulid] });
    await expect(deleteMediaAsset(ctx, photo.ulid)).resolves.toMatchObject({
      filename: photo.filename,
    });
    await expect(deleteMediaAsset(ctx, edited.ulid)).resolves.toMatchObject({
      filename: edited.filename,
    });
  });
});
