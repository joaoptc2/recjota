import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as previewRoute } from '@/app/api/galerias/[ulid]/previa-marca/route';
import { GET as logoGet, POST as logoPost } from '@/app/api/galerias/marca-dagua/logo/route';
import { getDb } from '@/server/db/client';
import { galleries, galleryItems, settings } from '@/server/db/schema';
import { getQueue, JobName, QueueName } from '@/server/jobs/queues';
import {
  enqueueGalleryProofs,
  generateGalleryProof,
  proofJobId,
  proofPaths,
} from '@/server/modules/galleries/proofs';
import {
  GALLERY_SETTING_KEYS,
  readAgencyWatermarkDefault,
  saveAgencyWatermarkDefault,
  uploadWatermarkLogo,
  watermarkLogoPath,
} from '@/server/modules/galleries/watermark-settings';
import { getStorage, localStorage } from '@/server/storage';
import { GalleryItemKind, GalleryProofStatus, RoleName } from '@/shared/enums';
import {
  defaultWatermark,
  GALLERY_LIMITS,
  galleryProofHash,
  type WatermarkConfig,
  watermarkHash,
} from '@/shared/rules/galleries';
import { processors } from '@/worker/processors';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachUserToClient,
  createClient,
  createGallery,
  createGalleryItem,
  createMediaAsset,
  createUser,
  type GalleryRow,
} from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { jpeg, jpegWithOrientation, setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

const storage = setupTemporaryStorage('rj-provas-');

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function put(relative: string, content: Buffer): Promise<void> {
  const absolute = path.join(storage.root(), relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
}

async function exists(relative: string | null): Promise<boolean> {
  if (relative === null) return false;
  try {
    await stat(path.join(storage.root(), relative));
    return true;
  } catch {
    return false;
  }
}

/** Galeria com uma foto real (o original gravado no armazenamento). */
async function photoScenario(
  options: {
    content?: Buffer;
    watermark?: WatermarkConfig;
    onGrid?: boolean;
    clientId?: number;
  } = {},
) {
  const clientId = options.clientId ?? (await createClient()).id;
  const watermark = options.watermark ?? defaultWatermark('RecJota');
  const onGrid = options.onGrid ?? false;
  const gallery = await createGallery({
    clientId,
    watermark,
    watermarkOnGrid: onGrid,
    watermarkHash: galleryProofHash(watermark, onGrid),
  });
  const content = options.content ?? (await jpeg(2400, 1600, { r: 120, g: 130, b: 140 }));
  const asset = await createMediaAsset({ clientId });
  if (asset.localPath === null) throw new Error('mídia sem caminho');
  await put(asset.localPath, content);
  const item = await createGalleryItem({
    gallery,
    mediaAsset: asset,
    proofStatus: GalleryProofStatus.Pending,
  });
  return { gallery, asset, item, content };
}

async function itemRow(id: number) {
  const [row] = await getDb().select().from(galleryItems).where(eq(galleryItems.id, id));
  if (row === undefined) throw new Error('item sumiu');
  return row;
}

/** Pixels (RGB) com diferença maior que `threshold` em algum canal, em fração do total. */
async function differingFraction(a: Buffer, b: Buffer, threshold = 12): Promise<number> {
  const first = await sharp(a).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const second = await sharp(b)
    .removeAlpha()
    .resize(first.info.width, first.info.height, { fit: 'fill' })
    .raw()
    .toBuffer();
  let differing = 0;
  for (let i = 0; i < first.data.length; i += 3) {
    if (
      Math.abs((first.data[i] ?? 0) - (second[i] ?? 0)) > threshold ||
      Math.abs((first.data[i + 1] ?? 0) - (second[i + 1] ?? 0)) > threshold ||
      Math.abs((first.data[i + 2] ?? 0) - (second[i + 2] ?? 0)) > threshold
    ) {
      differing++;
    }
  }
  return differing / (first.data.length / 3);
}

async function setHash(
  gallery: Pick<GalleryRow, 'id'>,
  watermark: WatermarkConfig,
  onGrid = false,
) {
  const hash = galleryProofHash(watermark, onGrid);
  await getDb()
    .update(galleries)
    .set({ watermark, watermarkOnGrid: onGrid, watermarkHash: hash })
    .where(eq(galleries.id, gallery.id));
  return hash;
}

describe('prova com marca d’água (generate-gallery-proof)', () => {
  it('grava prova de até 1600 px com a marca, grade de 480 px, sem EXIF, e marca a prova pronta', async () => {
    const { gallery, item, content } = await photoScenario();
    expect(await generateGalleryProof(item.id, gallery.watermarkHash)).toBe('ready');

    const row = await itemRow(item.id);
    const expected = proofPaths(gallery.clientId, gallery.ulid, item.ulid, gallery.watermarkHash);
    expect(row).toMatchObject({
      proofStatus: GalleryProofStatus.Ready,
      proofWatermarkHash: gallery.watermarkHash,
      proofPath: expected.proof,
      gridPath: expected.grid,
      proofWidth: 1600,
      proofHeight: 1067,
    });
    expect(expected.proof).toMatch(
      new RegExp(
        `^clients/${gallery.clientId}/galerias/${gallery.ulid}/prova/${item.ulid}-[0-9a-f]{8}\\.webp$`,
      ),
    );

    const proof = await readFile(path.join(storage.root(), expected.proof));
    const grid = await readFile(path.join(storage.root(), expected.grid));
    const proofMeta = await sharp(proof).metadata();
    const gridMeta = await sharp(grid).metadata();
    expect(proofMeta.format).toBe('webp');
    expect(Math.max(proofMeta.width ?? 0, proofMeta.height ?? 0)).toBeLessThanOrEqual(
      GALLERY_LIMITS.proofMaxSide,
    );
    expect(proofMeta.exif).toBeUndefined();
    expect(gridMeta.width).toBe(GALLERY_LIMITS.gridWidth);
    expect(gridMeta.exif).toBeUndefined();

    // A marca está na prova: boa parte dos pixels difere da foto sem marca no mesmo tamanho.
    expect(await differingFraction(proof, content)).toBeGreaterThan(0.03);
    // A grade, sem "Marcar também as miniaturas", sai sem marca.
    expect(await differingFraction(grid, content)).toBeLessThan(0.01);
  });

  it('não amplia foto pequena e aplica a orientação do EXIF (foto em pé)', async () => {
    const { gallery, item } = await photoScenario({
      content: await jpegWithOrientation(900, 600, 6),
    });
    expect(await generateGalleryProof(item.id, gallery.watermarkHash)).toBe('ready');
    const row = await itemRow(item.id);
    expect({ width: row.proofWidth, height: row.proofHeight }).toEqual({ width: 600, height: 900 });
  });

  it('com "Marcar também as miniaturas" a grade sai com a marca', async () => {
    const { gallery, item, content } = await photoScenario({ onGrid: true });
    expect(gallery.watermarkHash).not.toBe(watermarkHash(gallery.watermark));
    await generateGalleryProof(item.id, gallery.watermarkHash);
    const row = await itemRow(item.id);
    const grid = await readFile(path.join(storage.root(), row.gridPath ?? ''));
    expect(await differingFraction(grid, content)).toBeGreaterThan(0.03);
  });

  it('regera com a marca nova e só então apaga a prova anterior', async () => {
    const { gallery, item } = await photoScenario();
    await generateGalleryProof(item.id, gallery.watermarkHash);
    const first = await itemRow(item.id);

    const next: WatermarkConfig = { kind: 'text', text: 'OUTRA MARCA', opacity: 0.5, size: 'lg' };
    const hash = await setHash(gallery, next);
    // Antes do job novo, a prova anterior continua no ar.
    expect(await exists(first.proofPath)).toBe(true);
    expect(await generateGalleryProof(item.id, hash)).toBe('ready');

    const second = await itemRow(item.id);
    expect(second.proofWatermarkHash).toBe(hash);
    expect(second.proofPath).not.toBe(first.proofPath);
    expect(await exists(second.proofPath)).toBe(true);
    expect(await exists(second.gridPath)).toBe(true);
    expect(await exists(first.proofPath)).toBe(false);
    expect(await exists(first.gridPath)).toBe(false);
    // De novo com a mesma marca: nada a fazer.
    expect(await generateGalleryProof(item.id, hash)).toBe('skipped');
  });

  it('descarta o pedido de uma marca que já foi trocada (sem gravar nada)', async () => {
    const { gallery, item } = await photoScenario();
    const old = gallery.watermarkHash;
    await setHash(gallery, { kind: 'text', text: 'NOVA', opacity: 0.3, size: 'sm' });
    expect(await generateGalleryProof(item.id, old)).toBe('skipped');
    const row = await itemRow(item.id);
    expect(row.proofStatus).toBe(GalleryProofStatus.Pending);
    expect(await exists(proofPaths(gallery.clientId, gallery.ulid, item.ulid, old).proof)).toBe(
      false,
    );
  });

  it('marca trocada no meio da geração: apaga o que gravou e não muda o item', async () => {
    const { gallery, item } = await photoScenario();
    const written: string[] = [];
    const original = localStorage.write.bind(localStorage);
    vi.spyOn(localStorage, 'write').mockImplementation(async (relative, content) => {
      written.push(relative);
      await original(relative, content);
      if (written.length === 2) {
        await setHash(gallery, { kind: 'text', text: 'TROCOU', opacity: 0.4, size: 'md' });
      }
    });
    expect(await generateGalleryProof(item.id, gallery.watermarkHash)).toBe('skipped');
    expect(written).toHaveLength(2);
    for (const relative of written) {
      expect(await exists(relative)).toBe(false);
    }
    expect((await itemRow(item.id)).proofStatus).toBe(GalleryProofStatus.Pending);
  });

  it('item excluído no meio da geração: os arquivos gravados saem', async () => {
    const { gallery, item } = await photoScenario();
    const written: string[] = [];
    const original = localStorage.write.bind(localStorage);
    vi.spyOn(localStorage, 'write').mockImplementation(async (relative, content) => {
      written.push(relative);
      await original(relative, content);
      if (written.length === 2) {
        await getDb().delete(galleryItems).where(eq(galleryItems.id, item.id));
      }
    });
    expect(await generateGalleryProof(item.id, gallery.watermarkHash)).toBe('skipped');
    for (const relative of written) {
      expect(await exists(relative)).toBe(false);
    }
  });

  it('arquivo corrompido ou original ausente → a prova falha (a tela pede para tirar e enviar de novo)', async () => {
    const corrupted = await photoScenario({ content: Buffer.from('não é uma imagem de verdade') });
    expect(await generateGalleryProof(corrupted.item.id, corrupted.gallery.watermarkHash)).toBe(
      'failed',
    );
    expect((await itemRow(corrupted.item.id)).proofStatus).toBe(GalleryProofStatus.Failed);

    const missing = await photoScenario();
    await rm(path.join(storage.root(), missing.asset.localPath ?? ''));
    expect(await generateGalleryProof(missing.item.id, missing.gallery.watermarkHash)).toBe(
      'failed',
    );
    expect((await itemRow(missing.item.id)).proofStatus).toBe(GalleryProofStatus.Failed);
  });

  it('falha ao gravar no disco: o job falha e a prova continua pendente', async () => {
    const { gallery, item } = await photoScenario();
    // Um arquivo no lugar da pasta da galeria: o mkdir da prova falha (ENOTDIR).
    await put(`clients/${gallery.clientId}/galerias/${gallery.ulid}`, Buffer.from('x'));
    await expect(generateGalleryProof(item.id, gallery.watermarkHash)).rejects.toThrow();
    expect((await itemRow(item.id)).proofStatus).toBe(GalleryProofStatus.Pending);
  });

  it('vídeo não passa pela marca; item inexistente é ignorado', async () => {
    const gallery = await createGallery();
    const asset = await createMediaAsset({ clientId: gallery.clientId, kind: 'video' });
    const video = await createGalleryItem({
      gallery,
      mediaAsset: asset,
      kind: GalleryItemKind.Video,
      proofStatus: GalleryProofStatus.Ready,
    });
    expect(await generateGalleryProof(video.id, gallery.watermarkHash)).toBe('skipped');
    expect(await generateGalleryProof(999_999, gallery.watermarkHash)).toBe('skipped');
  });

  it('marca de logo (WebP com alfa em agencia/marca-dagua/<sha256>.webp)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const logoPng = await sharp({
      create: {
        width: 300,
        height: 120,
        channels: 4,
        background: { r: 230, g: 57, b: 70, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    const { sha256 } = await uploadWatermarkLogo(
      await contextFor(owner),
      new Blob([Uint8Array.from(logoPng)], { type: 'image/png' }),
    );
    expect(await getStorage().stat(watermarkLogoPath(sha256))).not.toBeNull();

    const config: WatermarkConfig = { kind: 'logo', logoSha256: sha256, opacity: 0.4, size: 'md' };
    const { gallery, item, content } = await photoScenario({ watermark: config });
    expect(await generateGalleryProof(item.id, gallery.watermarkHash)).toBe('ready');
    const proof = await readFile(
      path.join(storage.root(), (await itemRow(item.id)).proofPath ?? ''),
    );
    expect(await differingFraction(proof, content)).toBeGreaterThan(0.02);
  });

  it('marca de logo sem o arquivo: o job falha e a prova fica pendente (não é culpa da foto)', async () => {
    const config: WatermarkConfig = {
      kind: 'logo',
      logoSha256: 'a'.repeat(64),
      opacity: 0.3,
      size: 'sm',
    };
    const { gallery, item } = await photoScenario({ watermark: config });
    await expect(generateGalleryProof(item.id, gallery.watermarkHash)).rejects.toThrow(/logo/);
    expect((await itemRow(item.id)).proofStatus).toBe(GalleryProofStatus.Pending);
  });

  it('o worker tem o processador e o job vai para a fila galleries com id por item e marca', async () => {
    expect(processors[JobName.GenerateGalleryProof]).toBeTypeOf('function');
    const { gallery, item } = await photoScenario();
    await obliterateQueues([QueueName.Galleries]);
    expect(await enqueueGalleryProofs([item.id, item.id], gallery.watermarkHash)).toBe(true);
    const jobs = await getQueue(QueueName.Galleries).getJobs(['waiting', 'delayed', 'prioritized']);
    expect(jobs.map((job) => job.id)).toEqual([proofJobId(item.id, gallery.watermarkHash)]);
    expect(jobs[0]?.data).toEqual({ itemId: item.id, watermarkHash: gallery.watermarkHash });
    // Pedir de novo a mesma prova não duplica o job.
    await enqueueGalleryProofs([item.id], gallery.watermarkHash);
    expect(await getQueue(QueueName.Galleries).getJobCounts('waiting')).toEqual({ waiting: 1 });
    await obliterateQueues([QueueName.Galleries]);
  });
});

describe('marca padrão e logo da agência', () => {
  it('sem nada salvo, a marca padrão é "{AGÊNCIA} · PROVA", 25%, média; salva, vale a salva', async () => {
    const before = await readAgencyWatermarkDefault();
    expect(before).toMatchObject({ kind: 'text', opacity: 0.25, size: 'md' });
    expect(before.kind === 'text' && before.text.endsWith(' · PROVA')).toBe(true);

    const owner = await createUser({ role: RoleName.Owner });
    await saveAgencyWatermarkDefault(await contextFor(owner), {
      watermark: { kind: 'text', text: 'Estúdio <&> Prova', opacity: '0.4', size: 'lg' },
    });
    expect(await readAgencyWatermarkDefault()).toEqual({
      kind: 'text',
      text: 'Estúdio <&> Prova',
      opacity: 0.4,
      size: 'lg',
    });
    const rows = await getDb()
      .select()
      .from(settings)
      .where(eq(settings.key, GALLERY_SETTING_KEYS.watermarkDefault));
    expect(rows).toHaveLength(1);
  });

  it('só quem muda as configurações da agência salva a marca padrão e o logo', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor });
    await attachUserToClient(gestor, client);
    const ctx = await contextFor(gestor);
    await expect(
      saveAgencyWatermarkDefault(ctx, {
        watermark: { kind: 'text', text: 'X', opacity: 0.3, size: 'md' },
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(uploadWatermarkLogo(ctx, new Blob(['x']))).rejects.toMatchObject({ status: 403 });
  });

  it('marca de logo sem logo enviado é recusada; logo JPEG é recusado (sem transparência)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    await expect(
      saveAgencyWatermarkDefault(ctx, {
        watermark: { kind: 'logo', logoSha256: 'b'.repeat(64), opacity: 0.3, size: 'md' },
      }),
    ).rejects.toMatchObject({ status: 422 });
    const jpg = await jpeg(200, 100);
    await expect(
      uploadWatermarkLogo(ctx, new Blob([Uint8Array.from(jpg)], { type: 'image/jpeg' })),
    ).rejects.toMatchObject({ status: 422 });
  });

  it('rota do logo: POST grava e GET devolve; sem permissão, 403', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const png = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.5 } },
    })
      .png()
      .toBuffer();
    const form = new FormData();
    form.set('logo', new Blob([Uint8Array.from(png)], { type: 'image/png' }), 'logo.png');
    const response = await logoPost(
      new Request('http://localhost:3000/api/galerias/marca-dagua/logo', {
        method: 'POST',
        headers: { origin: 'http://localhost:3000' },
        body: form,
      }),
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as { ok: boolean; data: { sha256: string } };
    expect(json.data.sha256).toMatch(/^[0-9a-f]{64}$/);
    const got = await logoGet();
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('image/webp');

    resetFakeRequest();
    const creator = await createUser({ role: RoleName.Criador });
    await signIn(creator.id);
    expect((await logoGet()).status).toBe(403);
  });
});

describe('prévia da marca d’água (GET /api/galerias/[ulid]/previa-marca)', () => {
  function previewRequest(galleryUlid: string, params: Record<string, string>) {
    const query = new URLSearchParams(params).toString();
    return previewRoute(
      new Request(`http://localhost:3000/api/galerias/${galleryUlid}/previa-marca?${query}`),
      { params: Promise.resolve({ ulid: galleryUlid }) },
    );
  }

  it('devolve WebP de até 800 px com a marca pedida, sem gravar nada', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const { gallery, item } = await photoScenario();
    const config = JSON.stringify({ kind: 'text', text: 'PRÉVIA', opacity: 0.5, size: 'lg' });
    const response = await previewRequest(gallery.ulid, { item: item.ulid, config });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/webp');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const meta = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(800);
    expect((await itemRow(item.id)).proofPath).toBeNull();
  });

  it('marca inválida → 422; sem sessão → 401; gestor de outro cliente → 403; item de outra galeria → 404', async () => {
    const { gallery, item } = await photoScenario();
    expect((await previewRequest(gallery.ulid, { item: item.ulid })).status).toBe(401);

    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const invalid = await previewRequest(gallery.ulid, {
      item: item.ulid,
      config: JSON.stringify({ kind: 'text', text: '', opacity: 2, size: 'md' }),
    });
    expect(invalid.status).toBe(422);
    expect((await previewRequest(gallery.ulid, { item: item.ulid, config: '{x' })).status).toBe(
      422,
    );

    const other = await photoScenario({ clientId: gallery.clientId });
    expect((await previewRequest(gallery.ulid, { item: other.item.ulid })).status).toBe(404);

    resetFakeRequest();
    const gestor = await createUser({ role: RoleName.Gestor });
    await attachUserToClient(gestor, await createClient());
    await signIn(gestor.id);
    expect((await previewRequest(gallery.ulid, { item: item.ulid })).status).toBe(403);
  });

  it('limite de prévias por usuário (30 a cada 10 minutos) → 429', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const { gallery, item } = await photoScenario({ content: await jpeg(300, 200) });
    for (let i = 0; i < 30; i++) {
      expect((await previewRequest(gallery.ulid, { item: item.ulid })).status).toBe(200);
    }
    expect((await previewRequest(gallery.ulid, { item: item.ulid })).status).toBe(429);
  });
});
