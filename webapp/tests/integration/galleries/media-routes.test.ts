import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as sessionItemRoute } from '@/app/api/galerias/itens/[ulid]/[variante]/route';
import { GET as visitorDownloadRoute } from '@/app/galeria/s/[pessoa]/baixar/[item]/route';
import { GET as visitorMediaRoute } from '@/app/galeria/s/[pessoa]/midia/[item]/[variante]/route';
import { GET as visitorZipRoute } from '@/app/galeria/s/[pessoa]/pacote/[download]/route';
import { getDb } from '@/server/db/client';
import { galleryDownloads } from '@/server/db/schema';
import { enterGallery } from '@/server/modules/galleries/access';
import { getStorage } from '@/server/storage';
import { GalleryDownloadStatus, RoleName } from '@/shared/enums';
import { visitorCookieName } from '@/shared/galleries-view';
import { TEST_META } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createGallery,
  createGalleryItem,
  createGalleryReviewer,
  createMediaAsset,
  createUser,
  type GalleryRow,
} from '../../helpers/factories';
import { jpeg, setupTemporaryStorage, signIn, webp } from '../../helpers/media';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

/**
 * Rotas de mídia das galerias (revisão adversarial da Fase 2, achados G13-01 e G13-02; F.10):
 * o cookie da pessoa da galeria A nunca abre prova, grade, download nem .zip da galeria B do mesmo
 * cliente; e o cliente (link ou portal) nunca recebe o original nem o preview sem marca quando a
 * prova falta. Cada caso tem o controle positivo, para o 404 não passar por outro motivo.
 */

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

setupTemporaryStorage('rj-galeria-rotas-');

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
});

async function writeStored(relative: string, content: Buffer): Promise<void> {
  const absolute = getStorage().absolutePath(relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
}

/** Foto liberada com original, prova e grade no disco. */
async function releasedPhoto(gallery: GalleryRow, name: string) {
  const original = await jpeg(64, 48);
  const asset = await createMediaAsset({
    clientId: gallery.clientId,
    filename: name,
    sizeBytes: original.length,
    localPath: `clients/${gallery.clientId}/midia/${name}`,
  });
  await writeStored(asset.localPath as string, original);
  const folder = `clients/${gallery.clientId}/galerias/${gallery.ulid}/provas`;
  const item = await createGalleryItem({
    gallery,
    mediaAsset: asset,
    originalFilename: name,
    proofPath: `${folder}/${name}.webp`,
    gridPath: `${folder}/${name}-grade.webp`,
    releasedAt: new Date(),
  });
  await writeStored(item.proofPath as string, await webp(40, 30));
  await writeStored(item.gridPath as string, await webp(20, 15));
  return { item, original };
}

/** .zip pronto da liberação 1 da galeria, com o arquivo no disco. */
async function readyZip(gallery: GalleryRow) {
  const zipPath = `clients/${gallery.clientId}/galerias/${gallery.ulid}/zip/pacote.zip`;
  await writeStored(zipPath, Buffer.from('PK\u0005\u0006'.padEnd(22, '\u0000'), 'binary'));
  const [row] = await getDb()
    .insert(galleryDownloads)
    .values({
      clientId: gallery.clientId,
      galleryId: gallery.id,
      releaseVersion: 1,
      status: GalleryDownloadStatus.Ready,
      itemCount: 1,
      estimatedBytes: 22,
      sizeBytes: 22,
      path: zipPath,
      finishedAt: new Date(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })
    .returning();
  if (row === undefined) throw new Error('pedido do .zip');
  return row;
}

async function enterAs(gallery: GalleryRow) {
  const { reviewer, token } = await createGalleryReviewer({ gallery });
  const entered = await enterGallery(token as string, {}, { meta: TEST_META });
  if (entered.kind !== 'entered') throw new Error('deveria entrar');
  fakeRequest.cookies.set(visitorCookieName(reviewer.ulid), {
    name: visitorCookieName(reviewer.ulid),
    value: entered.cookie.value,
    options: {},
  });
  return reviewer;
}

function media(pessoa: string, item: string, variante: string) {
  return visitorMediaRoute(new Request('http://localhost/galeria/s/x/midia/y/z'), {
    params: Promise.resolve({ pessoa, item, variante }),
  });
}

function download(pessoa: string, item: string) {
  return visitorDownloadRoute(new Request('http://localhost/galeria/s/x/baixar/y'), {
    params: Promise.resolve({ pessoa, item }),
  });
}

function zip(pessoa: string, downloadUlid: string) {
  return visitorZipRoute(new Request('http://localhost/galeria/s/x/pacote/y'), {
    params: Promise.resolve({ pessoa, download: downloadUlid }),
  });
}

function sessionFile(ulid: string, variante: string) {
  return sessionItemRoute(new Request('http://localhost/api/galerias/itens/x/y'), {
    params: Promise.resolve({ ulid, variante }),
  });
}

describe('rotas de mídia das galerias: outra galeria e prova ausente (revisão G13)', () => {
  it('cookie válido da galeria A não abre prova, grade, download nem .zip da galeria B do mesmo cliente → 404', async () => {
    const client = await createClient({ name: 'Clínica Sol' });
    const galleryA = await createGallery({
      clientId: client.id,
      state: 'delivered',
      includedCount: null,
    });
    const galleryB = await createGallery({
      clientId: client.id,
      state: 'delivered',
      includedCount: null,
    });
    const a = await releasedPhoto(galleryA, 'IMG_A.jpg');
    const b = await releasedPhoto(galleryB, 'IMG_B.jpg');
    const zipA = await readyZip(galleryA);
    const zipB = await readyZip(galleryB);
    const reviewerA = await enterAs(galleryA);

    // Controle: na própria galeria, o mesmo cookie abre tudo.
    expect((await media(reviewerA.ulid, a.item.ulid, 'prova')).status).toBe(200);
    expect((await media(reviewerA.ulid, a.item.ulid, 'grade')).status).toBe(200);
    const own = await download(reviewerA.ulid, a.item.ulid);
    expect(own.status).toBe(200);
    expect(Buffer.from(await own.arrayBuffer()).equals(a.original)).toBe(true);
    expect((await zip(reviewerA.ulid, zipA.ulid)).status).toBe(200);

    // Item e .zip da galeria B (mesmo cliente, liberados e com arquivo): nada sai.
    const otherProof = await media(reviewerA.ulid, b.item.ulid, 'prova');
    expect(otherProof.status).toBe(404);
    expect(otherProof.headers.get('x-robots-tag')).toContain('noindex');
    expect((await media(reviewerA.ulid, b.item.ulid, 'grade')).status).toBe(404);
    expect((await download(reviewerA.ulid, b.item.ulid)).status).toBe(404);
    expect((await zip(reviewerA.ulid, zipB.ulid)).status).toBe(404);
  });

  it('prova ausente ou expurgada: link e portal recebem 404 (nunca o original nem o preview); a agência recebe o derivado', async () => {
    const client = await createClient({ name: 'Estúdio Lua' });
    const owner = await createUser({ role: RoleName.Owner });
    const gallery = await createGallery({ clientId: client.id, state: 'published' });
    const original = await jpeg(64, 48);
    const preview = await webp(48, 36);
    const thumb = await webp(24, 18);

    async function photoWithoutProof(name: string, proof: 'null' | 'deleted') {
      const asset = await createMediaAsset({
        clientId: client.id,
        filename: name,
        sizeBytes: original.length,
        localPath: `clients/${client.id}/midia/${name}`,
        localPreviewPath: `clients/${client.id}/midia/previews/${name}.webp`,
        localThumbPath: `clients/${client.id}/midia/thumbs/${name}.webp`,
      });
      await writeStored(asset.localPath as string, original);
      await writeStored(asset.localPreviewPath as string, preview);
      await writeStored(asset.localThumbPath as string, thumb);
      const folder = `clients/${client.id}/galerias/${gallery.ulid}/provas`;
      const item = await createGalleryItem({
        gallery,
        mediaAsset: asset,
        originalFilename: name,
        proofPath: proof === 'null' ? null : `${folder}/${name}.webp`,
        gridPath: proof === 'null' ? null : `${folder}/${name}-grade.webp`,
      });
      if (proof === 'deleted') {
        // Prova expurgada: a coluna ainda aponta, o arquivo não está mais no disco.
        await writeStored(item.proofPath as string, await webp(10, 10));
        await rm(getStorage().absolutePath(item.proofPath as string));
      }
      return item;
    }
    const pending = await photoWithoutProof('IMG_PENDENTE.jpg', 'null');
    const purged = await photoWithoutProof('IMG_EXPURGADA.jpg', 'deleted');

    // Visitante do link (cookie válido).
    const reviewer = await enterAs(gallery);
    for (const item of [pending, purged]) {
      for (const variante of ['prova', 'grade']) {
        expect((await media(reviewer.ulid, item.ulid, variante)).status).toBe(404);
      }
    }

    // Portal (client_admin do cliente): a mesma regra pela rota da sessão.
    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await signIn(portal.id);
    for (const item of [pending, purged]) {
      for (const variante of ['prova', 'grade']) {
        expect((await sessionFile(item.ulid, variante)).status).toBe(404);
      }
    }

    // Agência: cai no derivado da biblioteca (preview e miniatura), nunca no original.
    await signIn(owner.id);
    for (const item of [pending, purged]) {
      const proof = await sessionFile(item.ulid, 'prova');
      expect(proof.status).toBe(200);
      expect(Buffer.from(await proof.arrayBuffer()).equals(preview)).toBe(true);
      const grid = await sessionFile(item.ulid, 'grade');
      expect(grid.status).toBe(200);
      expect(Buffer.from(await grid.arrayBuffer()).equals(thumb)).toBe(true);
    }
  });
});
