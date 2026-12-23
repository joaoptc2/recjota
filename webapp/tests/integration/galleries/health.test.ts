import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, getPool } from '@/server/db/client';
import { galleryDownloads, NotificationType, notifications } from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import { readStorageDisk } from '@/server/modules/system/disk';
import { runHeartbeat } from '@/server/modules/system/heartbeat';
import { getSystemHealthPanel } from '@/server/modules/system/queries';
import {
  GalleryDownloadStatus,
  GalleryItemKind,
  GalleryProofStatus,
  RoleName,
} from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createGallery,
  createGalleryItem,
  createUser,
} from '../../helpers/factories';
import { captureLogger } from '../../helpers/log-capture';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';

/**
 * Saúde do sistema com as galerias (ESPEC-FASES-2-4, A.17): a linha "Galerias" (prévias presas
 * há mais de 15 min e os .zip guardados), o "Espaço em disco" do volume do STORAGE_PATH e o
 * alerta `espaco_em_disco` do batimento a partir de 90% (com a trava de 12 h dos alertas).
 */

setupTemporaryStorage('rj-gallery-health-');

const GB = 1024 ** 3;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
});

describe('Saúde do sistema: galerias e disco', () => {
  it('conta só as prévias de foto pendentes há mais de 15 min de galeria não encerrada, e os .zip prontos com o tamanho', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const now = new Date();
    const client = await createClient();
    const open = await createGallery({ clientId: client.id, state: 'published' });
    const closed = await createGallery({ clientId: client.id, state: 'closed' });
    const stuck = await createGalleryItem({
      gallery: open,
      proofStatus: GalleryProofStatus.Pending,
    });
    const recent = await createGalleryItem({
      gallery: open,
      proofStatus: GalleryProofStatus.Pending,
    });
    const video = await createGalleryItem({
      gallery: open,
      kind: GalleryItemKind.Video,
      proofStatus: GalleryProofStatus.Pending,
    });
    const ofClosed = await createGalleryItem({
      gallery: closed,
      proofStatus: GalleryProofStatus.Pending,
    });
    const old = new Date(now.getTime() - 20 * 60_000);
    for (const item of [stuck, video, ofClosed]) {
      await getPool().query('update gallery_items set updated_at = $1 where id = $2', [
        old,
        item.id,
      ]);
    }
    expect(recent.proofStatus).toBe(GalleryProofStatus.Pending);
    for (const [release, status, size] of [
      [1, GalleryDownloadStatus.Ready, 300 * 1024 * 1024],
      [2, GalleryDownloadStatus.Ready, 112.5 * 1024 * 1024],
      [3, GalleryDownloadStatus.Expired, 999 * 1024 * 1024],
    ] as const) {
      await getDb()
        .insert(galleryDownloads)
        .values({
          clientId: client.id,
          galleryId: open.id,
          releaseVersion: release,
          status,
          itemCount: 2,
          estimatedBytes: size,
          sizeBytes: size,
          expiresAt: new Date(now.getTime() + 86_400_000),
        });
    }

    const panel = await getSystemHealthPanel(ctx, now);
    expect(panel?.galleries).toEqual({
      available: true,
      stuckProofs: 1,
      stuckText: 'Prévias aguardando há mais de 15 min: 1',
      zipsText: 'Arquivos .zip guardados: 2 (412,5 MB)',
    });
    // O disco do volume de verdade: porcentagem, cor e "X GB usados de Y GB".
    expect(panel?.disk.value).toMatch(/^\d{1,3}%$/);
    expect(panel?.disk.percent).toBeGreaterThanOrEqual(0);
    expect(['good', 'warn', 'alert']).toContain(panel?.disk.tone);
    expect(panel?.disk.hint).toMatch(/GB usados de .* GB$/);
  });

  it('readStorageDisk lê o volume do STORAGE_PATH e devolve null (indisponível) quando a pasta não existe', async () => {
    const usage = await readStorageDisk(getEnv().STORAGE_PATH);
    expect(usage).not.toBeNull();
    expect(usage?.totalBytes).toBeGreaterThan(0);
    expect(await readStorageDisk('/caminho/que/nao/existe/rj')).toBeNull();
  });
});

describe('batimento: alerta de espaço em disco', () => {
  useInlineMail();

  it('a partir de 90% avisa o owner uma vez (trava de 12 h); abaixo disso nada; a leitura que falha não marca o batimento como erro', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const full = { usedBytes: 95 * GB, totalBytes: 100 * GB, freeBytes: 5 * GB };
    const first = await runHeartbeat({
      now: new Date('2026-12-20T10:00:00Z'),
      logger: captureLogger().logger,
      readDisk: async () => full,
    });
    expect(first.diskUsedPercent).toBe(95);
    expect(first.alerts.espaco_em_disco).toBe('sent');
    expect(first.lines).toContain('Disco dos arquivos 95% cheio.');
    const rows = await getDb()
      .select({ data: notifications.data })
      .from(notifications)
      .where(eq(notifications.notifiableId, owner.id));
    expect(rows.map((row) => (row.data as { alerta: string }).alerta)).toEqual(['espaco_em_disco']);
    expect(rows[0]?.data).toMatchObject({ titulo: 'O disco do servidor está 95% cheio' });

    const again = await runHeartbeat({
      now: new Date('2026-12-20T10:05:00Z'),
      logger: captureLogger().logger,
      readDisk: async () => full,
    });
    expect(again.alerts.espaco_em_disco).toBe('cooldown');
    expect(
      await getDb()
        .select({ id: notifications.id })
        .from(notifications)
        .where(eq(notifications.type, NotificationType.SystemAlert)),
    ).toHaveLength(1);

    const fine = await runHeartbeat({
      now: new Date('2026-12-20T10:10:00Z'),
      logger: captureLogger().logger,
      readDisk: async () => ({ usedBytes: 89 * GB, totalBytes: 100 * GB, freeBytes: 11 * GB }),
    });
    expect(fine.diskUsedPercent).toBe(89);
    expect(fine.alerts).not.toHaveProperty('espaco_em_disco');

    const broken = await runHeartbeat({
      now: new Date('2026-12-20T10:15:00Z'),
      logger: captureLogger().logger,
      readDisk: async () => {
        throw new Error('statfs falhou');
      },
    });
    expect(broken).toMatchObject({ diskUsedPercent: null, status: 'ok' });
  });
});
