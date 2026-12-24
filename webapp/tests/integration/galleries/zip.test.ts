import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as visitorZipRoute } from '@/app/galeria/s/[pessoa]/pacote/[download]/route';
import { getDb } from '@/server/db/client';
import {
  galleries,
  galleryDownloads,
  galleryEvents,
  galleryItems,
  mediaAssets,
} from '@/server/db/schema';
import { getQueue, JobName, jobIdFor, QueueName } from '@/server/jobs/queues';
import { resetEnvCache } from '@/server/lib/env';
import { ConflictError, ServiceUnavailableError } from '@/server/lib/errors';
import { enterGallery } from '@/server/modules/galleries/access';
import { attachUploadedItem } from '@/server/modules/galleries/actions/items';
import { closeGallery } from '@/server/modules/galleries/actions/lifecycle';
import {
  releaseDownloads,
  setExternalFinalUrl,
  setItemFinal,
} from '@/server/modules/galleries/actions/release';
import {
  buildGalleryZip,
  reopenFailedGalleryZip,
  requestGalleryZip,
  resolveZipDownload,
} from '@/server/modules/galleries/downloads';
import { getStorage } from '@/server/storage';
import { GalleryDownloadStatus, GalleryEventKind, GalleryItemKind, RoleName } from '@/shared/enums';
import { visitorCookieName } from '@/shared/galleries-view';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { contextFor, TEST_META } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createGallery,
  createGalleryItem,
  createGalleryReviewer,
  createMediaAsset,
  createUser,
} from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { captureLogger } from '../../helpers/log-capture';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { jpeg, setupTemporaryStorage } from '../../helpers/media';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';
import { readZip } from '../../helpers/zip';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

setupTemporaryStorage('rj-galeria-zip-');

const PLENTY = async () => 1024 ** 4;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  await obliterateQueues([QueueName.Deliveries]);
  resetFakeRequest();
});

afterEach(async () => {
  await obliterateQueues([QueueName.Deliveries]);
});

async function writeStored(relative: string, content: Buffer): Promise<void> {
  const absolute = getStorage().absolutePath(relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
}

/** Galeria publicada com 3 fotos (2 liberadas, 1 com editada; prova com marca não entra no .zip). */
async function scenario() {
  const client = await createClient({ name: 'Estúdio Norte' });
  const owner = await createUser({ role: RoleName.Owner });
  const gallery = await createGallery({
    clientId: client.id,
    state: 'published',
    includedCount: null,
  });
  const contents: Buffer[] = [];
  const items: Array<Awaited<ReturnType<typeof createGalleryItem>>> = [];
  // Dois arquivos com o mesmo nome: o .zip não repete a entrada.
  for (const name of ['IMG_1.jpg', 'img_1.jpg', 'IMG_3.jpg']) {
    const content = await jpeg(48, 32);
    const asset = await createMediaAsset({
      clientId: client.id,
      filename: name,
      sizeBytes: content.length,
      localPath: `clients/${client.id}/midia/${items.length}-${name}`,
    });
    await writeStored(asset.localPath as string, content);
    contents.push(content);
    const proofPath = `clients/${client.id}/galerias/${gallery.ulid}/provas/${items.length}.webp`;
    await writeStored(proofPath, Buffer.from('PROVA-COM-MARCA'));
    items.push(
      await createGalleryItem({ gallery, mediaAsset: asset, originalFilename: name, proofPath }),
    );
  }
  const [item0, item1] = items;
  if (item0 === undefined || item1 === undefined) throw new Error('itens');
  const ctx = await contextFor(owner);
  const editedContent = await jpeg(50, 40);
  const edited = await createMediaAsset({
    clientId: client.id,
    filename: 'IMG_1-final.jpg',
    sizeBytes: editedContent.length,
    localPath: `clients/${client.id}/midia/IMG_1-final.jpg`,
  });
  await writeStored(edited.localPath as string, editedContent);
  await setItemFinal(ctx, { itemUlid: item0.ulid, assetUlid: edited.ulid });
  await releaseDownloads(ctx, {
    galleryUlid: gallery.ulid,
    scope: 'items',
    itemUlids: [item0.ulid, item1.ulid],
    expectedReleaseVersion: '0',
  });
  const { reviewer, token } = await createGalleryReviewer({ gallery, name: 'Carla Dias' });
  const entered = await enterGallery(token as string, {}, { meta: TEST_META });
  if (entered.kind !== 'entered') throw new Error('deveria entrar');
  return {
    client,
    owner,
    ctx,
    gallery,
    items,
    contents,
    editedContent,
    reviewer,
    cookie: entered.cookie,
    access: { kind: 'link' as const, token: token as string, sessionValue: entered.cookie.value },
  };
}

async function downloadRow(ulid: string) {
  const [row] = await getDb()
    .select()
    .from(galleryDownloads)
    .where(eq(galleryDownloads.ulid, ulid));
  if (row === undefined) throw new Error('pedido de .zip');
  return row;
}

describe('.zip das fotos liberadas', () => {
  useInlineMail();

  it('pede, enfileira um job só, monta só as liberadas (editada no lugar do original, sem marca) e avisa quem pediu', async () => {
    const s = await scenario();
    const first = await requestGalleryZip(s.access, { freeBytes: PLENTY, meta: TEST_META });
    expect(first).toMatchObject({ status: GalleryDownloadStatus.Pending, existing: false });
    expect(first.message).toBe(GALLERY_MESSAGES.zipPreparing);
    const second = await requestGalleryZip(
      { kind: 'session', ctx: s.ctx, galleryUlid: s.gallery.ulid },
      {
        freeBytes: PLENTY,
      },
    );
    expect(second).toMatchObject({ downloadUlid: first.downloadUlid, existing: true });

    const row = await downloadRow(first.downloadUlid);
    expect(row).toMatchObject({
      itemCount: 2,
      releaseVersion: 1,
      requestedByReviewerId: s.reviewer.id,
    });
    const job = await getQueue(QueueName.Deliveries).getJob(
      jobIdFor(JobName.BuildGalleryZip, row.id),
    );
    expect(job?.data).toEqual({ downloadId: row.id });
    expect(
      await getDb()
        .select()
        .from(galleryEvents)
        .where(
          and(
            eq(galleryEvents.galleryId, s.gallery.id),
            eq(galleryEvents.kind, GalleryEventKind.ZipRequested),
          ),
        ),
    ).toHaveLength(1);

    const result = await buildGalleryZip(row.id, captureLogger().logger);
    expect(result.status).toBe('ready');
    const ready = await downloadRow(first.downloadUlid);
    expect(ready.status).toBe(GalleryDownloadStatus.Ready);
    expect(ready.path).toBe(
      `clients/${s.client.id}/galerias/${s.gallery.ulid}/zip/${ready.ulid}.zip`,
    );
    expect((ready.expiresAt?.getTime() ?? 0) - (ready.finishedAt?.getTime() ?? 0)).toBe(
      7 * 24 * 60 * 60 * 1000,
    );

    const zip = readZip(await readFile(getStorage().absolutePath(ready.path as string)));
    expect(zip.names).toEqual(['IMG_1-final.jpg', 'img_1.jpg']);
    expect(zip.read('IMG_1-final.jpg').equals(s.editedContent)).toBe(true);
    expect(zip.read('img_1.jpg').equals(s.contents[1] as Buffer)).toBe(true);
    expect(zip.allText()).not.toContain('PROVA-COM-MARCA');
    expect(ready.sizeBytes).toBeGreaterThan(0);

    const mails = mailsTo(s.reviewer.email as string).filter((mail) =>
      mail.subject.includes('.zip'),
    );
    expect(mails).toHaveLength(1);

    // Rota do visitante: anexo, private no-store, conta o download.
    fakeRequest.cookies.set(visitorCookieName(s.reviewer.ulid), {
      name: visitorCookieName(s.reviewer.ulid),
      value: s.cookie.value,
      options: {},
    });
    const response = await visitorZipRoute(new Request('http://localhost/x'), {
      params: Promise.resolve({ pessoa: s.reviewer.ulid, download: ready.ulid }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('content-disposition')).toContain('attachment');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(
      await getDb()
        .select()
        .from(galleryEvents)
        .where(
          and(
            eq(galleryEvents.galleryId, s.gallery.id),
            eq(galleryEvents.kind, GalleryEventKind.ZipDownloaded),
          ),
        ),
    ).toHaveLength(1);
  });

  it('liberar de novo expira o .zip pronto (arquivo apagado) e o job que montava a versão velha descarta o dele', async () => {
    const s = await scenario();
    const first = await requestGalleryZip(s.access, { freeBytes: PLENTY });
    const row = await downloadRow(first.downloadUlid);
    await buildGalleryZip(row.id, captureLogger().logger);
    const ready = await downloadRow(first.downloadUlid);
    const absolute = getStorage().absolutePath(ready.path as string);

    await releaseDownloads(s.ctx, {
      galleryUlid: s.gallery.ulid,
      scope: 'all',
      expectedReleaseVersion: '1',
    });
    expect((await downloadRow(first.downloadUlid)).status).toBe(GalleryDownloadStatus.Expired);
    await expect(readFile(absolute)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(
      resolveZipDownload({ kind: 'session', ctx: s.ctx }, first.downloadUlid),
    ).rejects.toMatchObject({ status: 404 });

    // Pedido novo (versão 2) e a liberação muda antes do job rodar: ele expira sem gerar.
    const fresh = await requestGalleryZip(s.access, { freeBytes: PLENTY });
    const freshRow = await downloadRow(fresh.downloadUlid);
    await getDb()
      .update(galleries)
      .set({ releaseVersion: 3 })
      .where(eq(galleries.id, s.gallery.id));
    const built = await buildGalleryZip(freshRow.id, captureLogger().logger);
    expect(built.status).toBe('expired');
    expect((await downloadRow(fresh.downloadUlid)).status).toBe(GalleryDownloadStatus.Expired);
  });

  it('arquivo sumido: o pedido vira "failed" com a mensagem da tela, o job relança; "Tentar de novo" reabre', async () => {
    const s = await scenario();
    const first = await requestGalleryZip(s.access, { freeBytes: PLENTY });
    const row = await downloadRow(first.downloadUlid);
    await rm(getStorage().absolutePath(`clients/${s.client.id}/midia/1-img_1.jpg`));
    const log = captureLogger();
    await expect(buildGalleryZip(row.id, log.logger)).rejects.toThrow(/não está no servidor/);
    const failed = await downloadRow(first.downloadUlid);
    expect(failed).toMatchObject({
      status: GalleryDownloadStatus.Failed,
      errorMessage: GALLERY_MESSAGES.zipFailed,
    });
    expect(failed.path).toBeNull();

    expect(await reopenFailedGalleryZip(row.id)).toBe('reopened');
    expect((await downloadRow(first.downloadUlid)).status).toBe(GalleryDownloadStatus.Pending);
    // Já reaberto (ou liberação nova): só sai da lista.
    expect(await reopenFailedGalleryZip(row.id)).toBe('resolved');
  });

  it('recusa: sem liberadas (409), encerrada (409), sem espaço em disco (503 com a mensagem da tela)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const gallery = await createGallery({ clientId: client.id, state: 'published' });
    await createGalleryItem({ gallery });
    const ctx = await contextFor(owner);
    const session = { kind: 'session' as const, ctx, galleryUlid: gallery.ulid };
    await expect(requestGalleryZip(session, { freeBytes: PLENTY })).rejects.toBeInstanceOf(
      ConflictError,
    );

    const s = await scenario();
    const noDisk = await requestGalleryZip(
      { kind: 'session', ctx: s.ctx, galleryUlid: s.gallery.ulid },
      { freeBytes: async () => 1024, logger: captureLogger().logger },
    ).catch((error: unknown) => error);
    expect(noDisk).toBeInstanceOf(ServiceUnavailableError);
    expect((noDisk as Error).message).toMatch(/sem espaço/);

    await closeGallery(s.ctx, { galleryUlid: s.gallery.ulid });
    await expect(
      requestGalleryZip(
        { kind: 'session', ctx: s.ctx, galleryUlid: s.gallery.ulid },
        { freeBytes: PLENTY },
      ),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('espaço em disco: recusa abaixo de estimativa × 1,1 + 5 GiB e aceita a partir dela; a reserva do e2e troca só os 5 GiB (FINAL-02)', async () => {
    const GiB = 1024 ** 3;
    const MiB = 1024 ** 2;
    const noDiskLog = 'Sem espaço em disco para montar o .zip da galeria';

    /** A conta que o pedido fez (do log da recusa com o disco zerado). */
    async function requiredFor(access: Parameters<typeof requestGalleryZip>[0]) {
      const log = captureLogger();
      const refused = await requestGalleryZip(access, {
        freeBytes: async () => 0,
        logger: log.logger,
      }).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(ServiceUnavailableError);
      const [line] = log.withMessage(noDiskLog);
      return { estimated: Number(line?.estimated), required: Number(line?.required) };
    }

    // Reserva de produção (sem a variável): 5 GiB.
    const prod = await scenario();
    const prodAccess = { kind: 'session' as const, ctx: prod.ctx, galleryUlid: prod.gallery.ulid };
    const prodNeed = await requiredFor(prodAccess);
    expect(prodNeed.estimated).toBeGreaterThan(0);
    expect(prodNeed.required).toBe(prodNeed.estimated * 1.1 + 5 * GiB);
    const prodBoundary = Math.ceil(prodNeed.required);
    const short = await requestGalleryZip(prodAccess, {
      freeBytes: async () => prodBoundary - 1,
      logger: captureLogger().logger,
    }).catch((error: unknown) => error);
    expect(short).toBeInstanceOf(ServiceUnavailableError);
    expect((short as Error).message).toMatch(/^O servidor está sem espaço para montar o arquivo/);
    // A fronteira exata (livre === exigido, mesmo fracionário) aceita: o pedido usa `zipHasRoom`;
    // um `free <= required` no lugar dele recusaria aqui.
    const accepted = await requestGalleryZip(prodAccess, {
      freeBytes: async () => prodNeed.required,
    });
    expect(accepted.status).toBe(GalleryDownloadStatus.Pending);

    // Servidor do e2e: a reserva vem da variável (64 MiB) e o mesmo disco, bem abaixo de 5 GiB, basta.
    vi.stubEnv('E2E_GALLERY_ZIP_DISK_RESERVE_BYTES', String(64 * MiB));
    resetEnvCache();
    const e2e = await scenario();
    const e2eAccess = { kind: 'session' as const, ctx: e2e.ctx, galleryUlid: e2e.gallery.ulid };
    const e2eNeed = await requiredFor(e2eAccess);
    expect(e2eNeed.required).toBe(e2eNeed.estimated * 1.1 + 64 * MiB);
    const e2eBoundary = Math.ceil(e2eNeed.required);
    expect(e2eBoundary).toBeLessThan(5 * GiB);
    await expect(
      requestGalleryZip(e2eAccess, {
        freeBytes: async () => e2eBoundary - 1,
        logger: captureLogger().logger,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
    const e2eAccepted = await requestGalleryZip(e2eAccess, { freeBytes: async () => e2eBoundary });
    expect(e2eAccepted.status).toBe(GalleryDownloadStatus.Pending);
  });

  it('dois pedidos ao mesmo tempo viram um pedido e um job', async () => {
    const s = await scenario();
    const results = await Promise.all([
      requestGalleryZip(s.access, { freeBytes: PLENTY }),
      requestGalleryZip(
        { kind: 'session', ctx: s.ctx, galleryUlid: s.gallery.ulid },
        { freeBytes: PLENTY },
      ),
    ]);
    expect(results[0].downloadUlid).toBe(results[1].downloadUlid);
    const rows = await getDb()
      .select()
      .from(galleryDownloads)
      .where(eq(galleryDownloads.galleryId, s.gallery.id));
    expect(rows).toHaveLength(1);
    expect(
      await getQueue(QueueName.Deliveries).getJobCounts('waiting', 'delayed', 'prioritized'),
    ).toMatchObject({
      waiting: 1,
    });
  });

  it('vídeo entregue só pelo link externo não entra no .zip (nem o export leve); só ele liberado → 409 com o próximo passo (G13-03)', async () => {
    const s = await scenario();
    const lightVideo = Buffer.from('EXPORT-LEVE-DO-VIDEO');
    const video = await createMediaAsset({
      clientId: s.client.id,
      kind: 'video',
      filename: 'video-leve.mp4',
      sizeBytes: lightVideo.length,
      localPath: `clients/${s.client.id}/midia/video-leve.mp4`,
    });
    await writeStored(video.localPath as string, lightVideo);
    const item = await createGalleryItem({
      gallery: s.gallery,
      mediaAsset: video,
      kind: GalleryItemKind.Video,
    });
    await setExternalFinalUrl(s.ctx, {
      itemUlid: item.ulid,
      url: 'https://exemplo.test/master.mov',
    });
    await releaseDownloads(s.ctx, {
      galleryUlid: s.gallery.ulid,
      scope: 'items',
      itemUlids: [item.ulid],
      expectedReleaseVersion: '1',
    });

    const asked = await requestGalleryZip(s.access, { freeBytes: PLENTY });
    const row = await downloadRow(asked.downloadUlid);
    expect(row.itemCount).toBe(2);
    expect((await buildGalleryZip(row.id, captureLogger().logger)).status).toBe('ready');
    const ready = await downloadRow(asked.downloadUlid);
    const zip = readZip(await readFile(getStorage().absolutePath(ready.path as string)));
    expect(zip.names).toEqual(['IMG_1-final.jpg', 'img_1.jpg']);
    expect(zip.allText()).not.toContain('EXPORT-LEVE-DO-VIDEO');

    // Galeria em que só o vídeo por link foi liberado: não há o que juntar no .zip.
    const onlyLink = await createGallery({ clientId: s.client.id, state: 'published' });
    const linkVideo = await createMediaAsset({ clientId: s.client.id, kind: 'video' });
    await writeStored(linkVideo.localPath as string, lightVideo);
    const linkItem = await createGalleryItem({
      gallery: onlyLink,
      mediaAsset: linkVideo,
      kind: GalleryItemKind.Video,
    });
    await setExternalFinalUrl(s.ctx, {
      itemUlid: linkItem.ulid,
      url: 'https://exemplo.test/master-2.mov',
    });
    await releaseDownloads(s.ctx, {
      galleryUlid: onlyLink.ulid,
      scope: 'all',
      expectedReleaseVersion: '0',
    });
    const refused = await requestGalleryZip(
      { kind: 'session', ctx: s.ctx, galleryUlid: onlyLink.ulid },
      { freeBytes: PLENTY },
    ).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ConflictError);
    expect((refused as Error).message).toBe(GALLERY_MESSAGES.zipOnlyLinks);
  });

  it('editada enviada pelo upload numa foto liberada expira o .zip pronto (arquivo apagado) e o pendente da versão velha (G13-04)', async () => {
    const s = await scenario();
    // Libera a IMG_3 também (versão 2): ela é a única com o nome "img_3".
    await releaseDownloads(s.ctx, {
      galleryUlid: s.gallery.ulid,
      scope: 'all',
      expectedReleaseVersion: '1',
    });
    const asked = await requestGalleryZip(s.access, { freeBytes: PLENTY });
    const row = await downloadRow(asked.downloadUlid);
    await buildGalleryZip(row.id, captureLogger().logger);
    const ready = await downloadRow(asked.downloadUlid);
    expect(ready.status).toBe(GalleryDownloadStatus.Ready);
    const absolute = getStorage().absolutePath(ready.path as string);
    await expect(readFile(absolute)).resolves.toBeInstanceOf(Buffer);

    async function uploadFinal(name: string) {
      const content = await jpeg(30, 20);
      const asset = await createMediaAsset({
        clientId: s.client.id,
        filename: name,
        sizeBytes: content.length,
        localPath: `clients/${s.client.id}/midia/${name}`,
      });
      await writeStored(asset.localPath as string, content);
      return attachUploadedItem(
        s.ctx,
        { galleryUlid: s.gallery.ulid, role: 'final' },
        {
          asset: { id: asset.id, ulid: asset.ulid, filename: name, mimeType: 'image/jpeg' },
          duplicate: false,
        },
      );
    }

    await expect(uploadFinal('IMG_3-editada.jpg')).resolves.toMatchObject({ attached: true });
    const [afterUpload] = await getDb()
      .select({ releaseVersion: galleries.releaseVersion })
      .from(galleries)
      .where(eq(galleries.id, s.gallery.id));
    expect(afterUpload?.releaseVersion).toBe(3);
    expect((await downloadRow(asked.downloadUlid)).status).toBe(GalleryDownloadStatus.Expired);
    await expect(readFile(absolute)).rejects.toMatchObject({ code: 'ENOENT' });

    // Pedido novo (versão 3) ainda pendente: a próxima editada também o expira, e o job
    // que chegar depois não monta nem avisa.
    const fresh = await requestGalleryZip(s.access, { freeBytes: PLENTY });
    const freshRow = await downloadRow(fresh.downloadUlid);
    expect(freshRow.releaseVersion).toBe(3);
    await expect(uploadFinal('IMG_3-final.jpg')).resolves.toMatchObject({ attached: true });
    expect((await downloadRow(fresh.downloadUlid)).status).toBe(GalleryDownloadStatus.Expired);
    const mailsBefore = mailsTo(s.reviewer.email as string).length;
    expect((await buildGalleryZip(freshRow.id, captureLogger().logger)).status).toBe('skipped');
    expect(mailsTo(s.reviewer.email as string)).toHaveLength(mailsBefore);

    // A mesma editada de novo não muda nada (nem a versão).
    const [before] = await getDb()
      .select({ releaseVersion: galleries.releaseVersion })
      .from(galleries)
      .where(eq(galleries.id, s.gallery.id));
    const [item2] = s.items.slice(2);
    const [current] = await getDb()
      .select({ finalMediaAssetId: galleryItems.finalMediaAssetId })
      .from(galleryItems)
      .where(eq(galleryItems.id, item2?.id ?? 0));
    const [finalAsset] = await getDb()
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, current?.finalMediaAssetId ?? 0));
    if (finalAsset === undefined) throw new Error('editada');
    await attachUploadedItem(
      s.ctx,
      { galleryUlid: s.gallery.ulid, role: 'final' },
      {
        asset: {
          id: finalAsset.id,
          ulid: finalAsset.ulid,
          filename: finalAsset.filename,
          mimeType: 'image/jpeg',
        },
        duplicate: true,
      },
    );
    const [after] = await getDb()
      .select({ releaseVersion: galleries.releaseVersion })
      .from(galleries)
      .where(eq(galleries.id, s.gallery.id));
    expect(after?.releaseVersion).toBe(before?.releaseVersion);
  });

  it('liberar entre a leitura da galeria e a gravação do pedido: o pedido nasce na versão nova e o .zip sai pronto (G13-07)', async () => {
    const s = await scenario();
    let releasedMidway = false;
    const result = await requestGalleryZip(s.access, {
      freeBytes: async () => {
        // Roda entre a lista das liberadas e o INSERT do pedido.
        await releaseDownloads(s.ctx, {
          galleryUlid: s.gallery.ulid,
          scope: 'all',
          expectedReleaseVersion: '1',
        });
        releasedMidway = true;
        return PLENTY();
      },
    });
    expect(releasedMidway).toBe(true);
    expect(result.status).toBe(GalleryDownloadStatus.Pending);
    const row = await downloadRow(result.downloadUlid);
    expect(row.releaseVersion).toBe(2);
    // A lista foi refeita: a IMG_3, liberada no meio, também conta.
    expect(row.itemCount).toBe(3);
    expect((await buildGalleryZip(row.id, captureLogger().logger)).status).toBe('ready');
    const zip = readZip(
      await readFile(
        getStorage().absolutePath((await downloadRow(result.downloadUlid)).path as string),
      ),
    );
    expect(zip.names).toHaveLength(3);
  });

  it('textos do .zip dizem o que fazer: nada liberado (cliente × agência) (G13-10)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const gallery = await createGallery({ clientId: client.id, state: 'published' });
    await createGalleryItem({ gallery });
    const { token } = await createGalleryReviewer({ gallery });
    const entered = await enterGallery(token as string, {}, { meta: TEST_META });
    if (entered.kind !== 'entered') throw new Error('deveria entrar');
    const visitor = await requestGalleryZip(
      { kind: 'link', token: token as string, sessionValue: entered.cookie.value },
      { freeBytes: PLENTY },
    ).catch((error: unknown) => error);
    expect(visitor).toBeInstanceOf(ConflictError);
    expect((visitor as Error).message).toMatch(/avisa quando as fotos forem liberadas/);
    const agency = await requestGalleryZip(
      { kind: 'session', ctx: await contextFor(owner), galleryUlid: gallery.ulid },
      { freeBytes: PLENTY },
    ).catch((error: unknown) => error);
    expect(agency).toBeInstanceOf(ConflictError);
    expect((agency as Error).message).toBe(GALLERY_MESSAGES.zipNothingReleasedAgency);
  });
});
