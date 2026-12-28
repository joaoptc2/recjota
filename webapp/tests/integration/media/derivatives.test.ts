import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { mediaAssets } from '@/server/db/schema';
import { getQueue, JobName, QueueName } from '@/server/jobs/queues';
import { schedulers, syncSchedulers } from '@/server/jobs/schedulers';
import { logger } from '@/server/lib/logger';
import {
  cleanupTemporaryMedia,
  generateMediaDerivatives,
  STALE_PENDING_MS,
  TEMP_FILES_TTL_MS,
} from '@/server/modules/media/jobs';
import { extractVideoFrame, MediaReadError, probeVideo } from '@/server/modules/media/media-tools';
import { getStorage } from '@/server/storage';
import { MediaProcessingStatus } from '@/shared/enums';
import { processors } from '@/worker/processors';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createMediaAsset } from '../../helpers/factories';
import {
  jpeg,
  jpegWithOrientation,
  makeVideo,
  png,
  requireFfmpeg,
  setupTemporaryStorage,
  skipVideoTests,
} from '../../helpers/media';

const storage = setupTemporaryStorage('rj-derivados-');
const scratch = mkdtempSync(path.join(tmpdir(), 'rj-derivados-src-'));

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Mídia `pending` com o original gravado de verdade no armazenamento. */
async function pendingAsset(content: Buffer, attrs: Parameters<typeof createMediaAsset>[0] = {}) {
  const client = await createClient();
  const relative = `clients/${client.id}/midia/original-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await mkdir(path.dirname(path.join(storage.root(), relative)), { recursive: true });
  await writeFile(path.join(storage.root(), relative), content);
  return createMediaAsset({
    clientId: client.id,
    localPath: relative,
    processingStatus: MediaProcessingStatus.Pending,
    ...attrs,
  });
}

async function reload(id: number) {
  const [row] = await getDb().select().from(mediaAssets).where(eq(mediaAssets.id, id));
  if (row === undefined) throw new Error('sumiu');
  return row;
}

async function webpSize(relative: string | null) {
  const meta = await sharp(await readFile(path.join(storage.root(), relative ?? ''))).metadata();
  return { format: meta.format, width: meta.width, height: meta.height };
}

describe('job generate-media-derivatives (miniatura e preview no worker)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('imagem: miniatura 320 px e preview 1080 px em WebP, nomeados pelo ULID; marca ready (MIDIA-026, MIDIA-027)', async () => {
    const asset = await pendingAsset(await jpeg(2160, 2700), { width: 2160, height: 2700 });

    expect(await generateMediaDerivatives(asset.id)).toBe('ready');

    const row = await reload(asset.id);
    expect(row.processingStatus).toBe(MediaProcessingStatus.Ready);
    expect(row.localThumbPath).toBe(`clients/${asset.clientId}/derivados/${asset.ulid}-thumb.webp`);
    expect(row.localPreviewPath).toBe(
      `clients/${asset.clientId}/derivados/${asset.ulid}-preview.webp`,
    );
    expect(await webpSize(row.localThumbPath)).toEqual({ format: 'webp', width: 320, height: 400 });
    expect(await webpSize(row.localPreviewPath)).toEqual({
      format: 'webp',
      width: 1080,
      height: 1350,
    });
  });

  it('imagem pequena nunca é ampliada; a orientação EXIF é aplicada na miniatura', async () => {
    const small = await pendingAsset(await png(200, 150));
    await generateMediaDerivatives(small.id);
    const row = await reload(small.id);
    expect(await webpSize(row.localThumbPath)).toMatchObject({ width: 200, height: 150 });
    expect(await webpSize(row.localPreviewPath)).toMatchObject({ width: 200, height: 150 });

    const portrait = await pendingAsset(await jpegWithOrientation(400, 300, 6));
    await generateMediaDerivatives(portrait.id);
    const turned = await reload(portrait.id);
    expect(await webpSize(turned.localThumbPath)).toMatchObject({ width: 300, height: 400 });
  });

  it('idempotente: rodar de novo não refaz nada (skipped)', async () => {
    const asset = await pendingAsset(await png());
    expect(await generateMediaDerivatives(asset.id)).toBe('ready');
    const before = await reload(asset.id);

    expect(await generateMediaDerivatives(asset.id)).toBe('skipped');
    expect(await reload(asset.id)).toMatchObject({
      processingStatus: MediaProcessingStatus.Ready,
      localThumbPath: before.localThumbPath,
    });
    expect(await generateMediaDerivatives(999_999)).toBe('skipped');
  });

  it('arquivo ilegível ou original ausente marca failed: a mídia fica, sem miniatura (MIDIA-028)', async () => {
    const corrupt = await pendingAsset(
      Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]),
      { mimeType: 'image/jpeg' },
    );
    expect(await generateMediaDerivatives(corrupt.id)).toBe('failed');
    expect(await reload(corrupt.id)).toMatchObject({
      processingStatus: MediaProcessingStatus.Failed,
      localThumbPath: null,
      localPreviewPath: null,
      deletedAt: null,
    });

    const missing = await createMediaAsset({ processingStatus: MediaProcessingStatus.Pending });
    expect(await generateMediaDerivatives(missing.id)).toBe('failed');
  });

  it('mídia excluída antes de o job rodar: nada é gerado no disco', async () => {
    const asset = await pendingAsset(await png());
    await getDb()
      .update(mediaAssets)
      .set({ deletedAt: new Date() })
      .where(eq(mediaAssets.id, asset.id));

    expect(await generateMediaDerivatives(asset.id)).toBe('skipped');
    expect(
      existsSync(
        path.join(storage.root(), `clients/${asset.clientId}/derivados/${asset.ulid}-thumb.webp`),
      ),
    ).toBe(false);
  });

  it('o worker tem o processador registrado para o job', () => {
    expect(processors[JobName.GenerateMediaDerivatives]).toBeTypeOf('function');
    expect(processors[JobName.CleanupTempMedia]).toBeTypeOf('function');
  });

  describe.skipIf(skipVideoTests())('vídeo (ffmpeg)', () => {
    beforeAll(requireFfmpeg);

    it('quadro de capa vira miniatura e preview; vídeo sem dimensões é lido de novo pelo ffprobe (Adaptações, item 5)', async () => {
      const video = await readFile(makeVideo(scratch, { seconds: 1.5, width: 640, height: 360 }));
      const asset = await pendingAsset(video, {
        mimeType: 'video/mp4',
        filename: 'reels.mp4',
        width: null,
        height: null,
        durationMs: null,
      });

      expect(await generateMediaDerivatives(asset.id)).toBe('ready');

      const row = await reload(asset.id);
      expect(row).toMatchObject({ width: 640, height: 360, durationMs: 1500 });
      expect(await webpSize(row.localThumbPath)).toEqual({
        format: 'webp',
        width: 320,
        height: 180,
      });
      expect(await webpSize(row.localPreviewPath)).toEqual({
        format: 'webp',
        width: 640,
        height: 360,
      });
    });

    it('vídeo gravado em pé (rotação do celular): a capa sai em pé', async () => {
      const video = await readFile(
        makeVideo(scratch, { seconds: 1, width: 320, height: 240, rotation: 90 }),
      );
      const asset = await pendingAsset(video, {
        mimeType: 'video/mp4',
        width: 240,
        height: 320,
        durationMs: 1000,
      });
      await generateMediaDerivatives(asset.id);
      expect(await webpSize((await reload(asset.id)).localThumbPath)).toMatchObject({
        width: 240,
        height: 320,
      });
    });

    it('ffprobe e ffmpeg não seguem referências: lista "ffconcat" com nome .mp4 é ilegível (protocol_whitelist e -f mov)', async () => {
      const directory = mkdtempSync(path.join(scratch, 'concat-'));
      const real = makeVideo(directory, { seconds: 1, width: 320, height: 240, name: 'real' });
      // Sem as opções, o ffmpeg detecta o demuxer "concat" pelo conteúdo e lê o vídeo apontado.
      const list = path.join(directory, 'lista.mp4');
      writeFileSync(list, `ffconcat version 1.0\nfile '${path.basename(real)}'\n`);

      await expect(probeVideo(real)).resolves.toMatchObject({ width: 320, height: 240 });
      await expect(probeVideo(list)).rejects.toBeInstanceOf(MediaReadError);
      await expect(extractVideoFrame(list, 1000)).rejects.toBeInstanceOf(MediaReadError);
      expect((await extractVideoFrame(real, 1000)).length).toBeGreaterThan(0);
    });

    it('ffmpeg/ffprobe fora do PATH do worker não marca failed: fica pending, a limpeza reenfileira e com o ffmpeg de volta o job conclui (MIDIA-340)', async () => {
      const video = await readFile(makeVideo(scratch, { seconds: 1, width: 320, height: 240 }));
      const asset = await pendingAsset(video, {
        mimeType: 'video/mp4',
        width: null,
        height: null,
        durationMs: null,
        createdAt: new Date(Date.now() - STALE_PENDING_MS - 60_000),
      });
      const errorLog = vi.spyOn(logger, 'error');
      const emptyBin = mkdtempSync(path.join(scratch, 'sem-ffmpeg-'));
      vi.stubEnv('PATH', emptyBin);
      try {
        // O job falha (a fila registra o erro) e diz no log o que fazer; a mídia não vira
        // `failed`, que mandaria excluir e enviar de novo (não resolve: o defeito é do servidor).
        const failure = await generateMediaDerivatives(asset.id).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(MediaReadError);
        expect((failure as MediaReadError).reason).toBe('tool_missing');
      } finally {
        vi.unstubAllEnvs();
      }
      expect(errorLog).toHaveBeenCalledWith(
        expect.objectContaining({ asset: asset.ulid }),
        expect.stringContaining('ffmpeg/ffprobe não encontrado no PATH do worker'),
      );
      errorLog.mockRestore();
      expect(await reload(asset.id)).toMatchObject({
        processingStatus: MediaProcessingStatus.Pending,
        localThumbPath: null,
      });

      // ffmpeg instalado de novo: a limpeza horária reenfileira e o job seguinte conclui.
      expect((await cleanupTemporaryMedia()).requeued).toBe(1);
      expect(await generateMediaDerivatives(asset.id)).toBe('ready');
      expect(await reload(asset.id)).toMatchObject({
        processingStatus: MediaProcessingStatus.Ready,
        width: 320,
        height: 240,
        durationMs: 1000,
      });
    });

    it('vídeo que o ffmpeg não abre marca failed', async () => {
      const broken = Buffer.concat([
        Buffer.from('\x00\x00\x00\x20ftypisom\x00\x00\x02\x00isomiso2avc1mp41', 'latin1'),
        Buffer.alloc(128, 3),
      ]);
      const asset = await pendingAsset(broken, { mimeType: 'video/mp4', durationMs: 5000 });
      expect(await generateMediaDerivatives(asset.id)).toBe('failed');
    });
  });
});

describe('limpeza horária (agendamento limpar-temporarios)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('apaga de STORAGE_PATH/tmp só o que não muda há 6 h', async () => {
    const tmp = path.join(storage.root(), 'tmp');
    await mkdir(tmp, { recursive: true });
    const old = path.join(tmp, 'envio-antigo.part');
    const recent = path.join(tmp, 'envio-recente.part');
    writeFileSync(old, 'x');
    writeFileSync(recent, 'y');
    const sevenHoursAgo = new Date(Date.now() - TEMP_FILES_TTL_MS - 3_600_000);
    utimesSync(old, sevenHoursAgo, sevenHoursAgo);

    const outcome = await cleanupTemporaryMedia();

    expect(outcome.removedTemporary).toBe(1);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(recent)).toBe(true);
  });

  it('reenfileira as mídias que ficaram pending há mais de 15 min (enfileiramento falhou no envio)', async () => {
    const stale = await createMediaAsset({
      processingStatus: MediaProcessingStatus.Pending,
      createdAt: new Date(Date.now() - STALE_PENDING_MS - 60_000),
    });
    await createMediaAsset({ processingStatus: MediaProcessingStatus.Pending });
    await createMediaAsset({
      processingStatus: MediaProcessingStatus.Ready,
      createdAt: new Date(Date.now() - 3_600_000),
    });

    const outcome = await cleanupTemporaryMedia();

    expect(outcome.requeued).toBe(1);
    const jobs = await getQueue(QueueName.Default).getJobs(['waiting', 'delayed', 'prioritized']);
    expect(jobs.map((job) => [job.name, job.data])).toEqual([
      [JobName.GenerateMediaDerivatives, { assetId: stale.id }],
    ]);
  });

  it('falha técnica ao gravar a miniatura não deixa a mídia sem miniatura para sempre: fica pending, a limpeza reenfileira e o job seguinte conclui (MIDIA-340)', async () => {
    const asset = await pendingAsset(await jpeg(600, 400), {
      createdAt: new Date(Date.now() - STALE_PENDING_MS - 60_000),
    });
    const diskFull = Object.assign(new Error('ENOSPC: no space left on device, write'), {
      code: 'ENOSPC',
    });
    const write = vi.spyOn(getStorage(), 'write').mockRejectedValueOnce(diskFull);
    try {
      // O job falha (a fila registra o erro) sem marcar `failed`: não é defeito do arquivo.
      await expect(generateMediaDerivatives(asset.id)).rejects.toThrow('ENOSPC');
    } finally {
      write.mockRestore();
    }
    expect(await reload(asset.id)).toMatchObject({
      processingStatus: MediaProcessingStatus.Pending,
      localThumbPath: null,
      localPreviewPath: null,
    });

    // No Laravel os derivados nunca eram refeitos; aqui a limpeza horária reenfileira.
    expect((await cleanupTemporaryMedia()).requeued).toBe(1);
    const jobs = await getQueue(QueueName.Default).getJobs(['waiting', 'delayed', 'prioritized']);
    expect(jobs.map((job) => [job.name, job.data])).toEqual([
      [JobName.GenerateMediaDerivatives, { assetId: asset.id }],
    ]);
    expect(await generateMediaDerivatives(asset.id)).toBe('ready');
    const done = await reload(asset.id);
    expect(done.processingStatus).toBe(MediaProcessingStatus.Ready);
    expect(await webpSize(done.localThumbPath)).toEqual({
      format: 'webp',
      width: 320,
      height: 213,
    });
  });

  it('o agendamento roda de hora em hora, em UTC', async () => {
    const definition = schedulers.find((item) => item.id === 'limpar-temporarios');
    expect(definition).toMatchObject({ job: JobName.CleanupTempMedia, pattern: '0 * * * *' });
    const result = await syncSchedulers(schedulers);
    expect(result.upserted).toContain('limpar-temporarios');
  });
});
