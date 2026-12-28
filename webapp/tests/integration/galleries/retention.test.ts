import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { galleries, mediaAssets, postMedia, settings } from '@/server/db/schema';
import { ConflictError } from '@/server/lib/errors';
import { closeGallery, reactivateGallery } from '@/server/modules/galleries/actions/lifecycle';
import { purgeGalleryMedia, saveGalleryRetention } from '@/server/modules/galleries/retention';
import {
  GALLERY_G2_SETTING_KEYS,
  readRetentionRule,
} from '@/server/modules/galleries/retention-settings';
import { getStorage } from '@/server/storage';
import { GalleryStatus, RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createGallery,
  createGalleryItem,
  createMediaAsset,
  createPost,
  createUser,
  type GalleryRow,
} from '../../helpers/factories';
import { holdLock, settle, sqlState, waitForLockWaiters } from '../../helpers/locks';
import { useInlineMail } from '../../helpers/mail';
import { jpeg, setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

/**
 * Corridas do tempo de guarda (ESPEC-FASE-5, G.8, trilha G2; revisão SEG-03): cada caso segura uma
 * trava numa conexão própria, dispara os dois casos de uso e solta; o resultado tem de ser
 * coerente nas duas ordens possíveis e nenhum dos dois pode morrer de impasse (`40P01`).
 */

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

setupTemporaryStorage('rj-galeria-guarda-corrida-');

// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
});

const DAY_MS = 86_400_000;

async function photo(clientId: number, name: string) {
  const content = await jpeg(32, 24);
  const asset = await createMediaAsset({
    clientId,
    filename: name,
    sizeBytes: content.length,
    localPath: `clients/${clientId}/midia/${name}`,
  });
  const absolute = getStorage().absolutePath(asset.localPath as string);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
  return asset;
}

async function galleryRow(id: number): Promise<GalleryRow> {
  const [row] = await getDb().select().from(galleries).where(eq(galleries.id, id));
  if (row === undefined) throw new Error('galeria');
  return row;
}

async function owner() {
  return contextFor(await createUser({ role: RoleName.Owner }));
}

function notDeadlock(outcome: { ok: boolean; error?: unknown }): void {
  if (!outcome.ok) {
    expect(sqlState(outcome.error), String(outcome.error)).not.toBe('40P01');
  }
}

describe('corridas do tempo de guarda', () => {
  it('salvar a regra × encerrar a galeria: a data de apagar sempre bate com a regra gravada, sem impasse', async () => {
    const ctx = await owner();
    const client = await createClient({ name: 'Estúdio Mar' });
    const gallery = await createGallery({ clientId: client.id, state: 'published' });
    // A linha da regra existe (o padrão "Até eu excluir") e fica travada pela conexão do teste.
    await getDb()
      .insert(settings)
      .values({
        key: GALLERY_G2_SETTING_KEYS.retention,
        value: { rawMonths: null, deliveredMonths: null, savedAt: null, savedByUlid: null },
        clientId: null,
      });
    const lock = await holdLock(
      'select id from settings where key = $1 and client_id is null for update',
      [GALLERY_G2_SETTING_KEYS.retention],
    );
    // A prévia viu 0 galerias encerradas: se o encerramento passar antes, a contagem muda (409).
    const save = settle(
      saveGalleryRetention(ctx, { rawMonths: '3', confirmCount: '0', acknowledge: 'on' }),
    );
    await waitForLockWaiters(1);
    const close = settle(closeGallery(ctx, { galleryUlid: gallery.ulid }));
    await waitForLockWaiters(2);
    await lock.release();
    const [saved, closed] = await Promise.all([save, close]);
    notDeadlock(saved);
    notDeadlock(closed);
    expect(closed.ok).toBe(true);

    const rule = await readRetentionRule(getDb());
    const row = await galleryRow(gallery.id);
    expect(row.status).toBe(GalleryStatus.Closed);
    if (saved.ok) {
      // A regra entrou antes do encerramento: a galeria nasce encerrada já com a data.
      expect(rule.rawMonths).toBe(3);
      expect(row.rawPurgeAfter).not.toBeNull();
    } else {
      // O encerramento passou antes: a lista mudou (409) e nada foi gravado.
      expect(saved.error).toBeInstanceOf(ConflictError);
      expect(rule.rawMonths).toBeNull();
      expect(row.rawPurgeAfter).toBeNull();
    }
  });

  it('apagar as fotos × reativar a galeria: só um dos dois passa; galeria aberta nunca fica com fotos apagadas', async () => {
    const ctx = await owner();
    const client = await createClient({ name: 'Estúdio Sol' });
    const gallery = await createGallery({
      clientId: client.id,
      state: 'closed',
      closedAt: new Date(Date.now() - 5 * DAY_MS),
      title: 'Ensaio da Bia',
    });
    const asset = await photo(client.id, 'IMG_0200.jpg');
    await createGalleryItem({ gallery, mediaAsset: asset });
    const lock = await holdLock('select id from galleries where id = $1 for no key update', [
      gallery.id,
    ]);
    const purge = settle(
      purgeGalleryMedia(ctx, {
        galleryUlid: gallery.ulid,
        scope: 'all',
        confirmTitle: 'Ensaio da Bia',
      }),
    );
    await waitForLockWaiters(1);
    const reactivate = settle(reactivateGallery(ctx, { galleryUlid: gallery.ulid }));
    await waitForLockWaiters(2);
    await lock.release();
    const [purged, reactivated] = await Promise.all([purge, reactivate]);
    notDeadlock(purged);
    notDeadlock(reactivated);
    expect([purged.ok, reactivated.ok].filter(Boolean)).toHaveLength(1);
    const loser = purged.ok ? reactivated : purged;
    if (!loser.ok) {
      expect(loser.error).toBeInstanceOf(ConflictError);
    }
    const row = await galleryRow(gallery.id);
    const [stored] = await getDb().select().from(mediaAssets).where(eq(mediaAssets.id, asset.id));
    if (purged.ok) {
      expect(row.status).toBe(GalleryStatus.Closed);
      expect(row.rawPurgedAt).not.toBeNull();
      expect(stored?.deletedAt).not.toBeNull();
    } else {
      expect(row.status).not.toBe(GalleryStatus.Closed);
      expect(row.rawPurgedAt).toBeNull();
      expect(row.deliveredPurgedAt).toBeNull();
      expect(stored?.deletedAt).toBeNull();
    }
  });

  it('apagar as fotos × post salvando a mesma mídia: o post que confirma antes segura a foto (fica na biblioteca)', async () => {
    const ctx = await owner();
    const client = await createClient({ name: 'Estúdio Lua' });
    const gallery = await createGallery({
      clientId: client.id,
      state: 'closed',
      closedAt: new Date(Date.now() - 5 * DAY_MS),
      title: 'Ensaio da Clara',
    });
    const asset = await photo(client.id, 'IMG_0300.jpg');
    await createGalleryItem({ gallery, mediaAsset: asset });
    const post = await createPost({ clientId: client.id });
    // O salvamento do post em voo: liga a mídia e a segura (`FOR SHARE`, como `savePost`).
    const lock = await holdLock([
      [
        'insert into post_media (post_id, media_asset_id, position, created_at, updated_at) values ($1, $2, 0, now(), now())',
        [post.id, asset.id],
      ],
      ['select id from media_assets where id = $1 for share', [asset.id]],
    ]);
    const purge = settle(
      purgeGalleryMedia(ctx, {
        galleryUlid: gallery.ulid,
        scope: 'all',
        confirmTitle: 'Ensaio da Clara',
      }),
    );
    await waitForLockWaiters(1);
    await lock.release();
    const purged = await purge;
    notDeadlock(purged);
    if (!purged.ok) throw purged.error;
    expect(purged.value.outcome).toMatchObject({ deleted: 0, keptInPosts: 1 });
    const [stored] = await getDb().select().from(mediaAssets).where(eq(mediaAssets.id, asset.id));
    expect(stored?.deletedAt).toBeNull();
    const links = await getDb().select().from(postMedia).where(eq(postMedia.postId, post.id));
    expect(links).toHaveLength(1);
  });
});
