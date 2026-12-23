import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { auditWebappChange } from '@/server/audit/webapp';
import { getDb, getPool } from '@/server/db/client';
import {
  activityLog,
  galleries,
  galleryDownloads,
  galleryItems,
  galleryReviewers,
  gallerySelectionItems,
  gallerySubmissions,
  mediaAssets,
  users,
} from '@/server/db/schema';
import { decryptSecret, sha256Hex } from '@/server/lib/crypto';
import { GalleryDownloadStatus, GalleryStatus, RoleName } from '@/shared/enums';
import {
  defaultWatermark,
  filenameStem,
  submissionSnapshotSha256,
  watermarkHash,
} from '@/shared/rules/galleries';
import { resetDb } from '../../helpers/db';
import {
  createClient,
  createGallery,
  createGalleryItem,
  createGalleryReviewer,
  createGallerySubmission,
  createMediaAsset,
  createUser,
} from '../../helpers/factories';

/**
 * Estrutura das galerias no banco real (ESPEC-FASES-2-4, F.3.2): o comprovante imutável
 * (trigger `gallery_submissions_immutable`), as unicidades, as cascatas da exclusão do cliente e
 * as fábricas de teste.
 */

function pgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  while (current instanceof Error) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string') {
      return code;
    }
    current = current.cause;
  }
  return undefined;
}

async function expectPgError(promise: Promise<unknown>, code: string): Promise<Error> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, `esperava erro ${code} do Postgres`).toBeInstanceOf(Error);
  expect(pgErrorCode(error)).toBe(code);
  return error as Error;
}

async function submittedGallery() {
  const client = await createClient();
  const gallery = await createGallery({ clientId: client.id, state: 'submitted' });
  const first = await createGalleryItem({ gallery, originalFilename: 'IMG_0001.jpg' });
  const second = await createGalleryItem({ gallery, originalFilename: 'IMG_0002.jpg' });
  const { reviewer } = await createGalleryReviewer({ gallery });
  const submission = await createGallerySubmission({
    gallery,
    items: [first, second],
    reviewerId: reviewer.id,
  });
  return { client, gallery, items: [first, second], reviewer, submission };
}

describe('gallery_submissions é um comprovante imutável (trigger)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('recusa UPDATE em items, snapshot_sha256, round, contagens, valores, IP e quem enviou', async () => {
    const { submission } = await submittedGallery();
    const attempts: Array<[string, unknown]> = [
      ['items', JSON.stringify([{ u: 'X', f: 'trocada.jpg', p: 1 }])],
      ['snapshot_sha256', 'a'.repeat(64)],
      ['round', 2],
      ['item_count', 99],
      ['extra_count', 3],
      ['extra_total_cents', 1],
      ['extra_unit_price_cents', 1],
      ['ip', '198.51.100.1'],
      ['submitted_by_name', 'Outra pessoa'],
      ['submitted_at', new Date('2020-01-01T00:00:00Z')],
      ['channel', 'agency'],
    ];
    for (const [column, value] of attempts) {
      const cast = column === 'items' ? '::jsonb' : '';
      const error = await expectPgError(
        getPool().query(`update gallery_submissions set "${column}" = $1${cast} where id = $2`, [
          value,
          submission.id,
        ]),
        'P0001',
      );
      expect(error.message, column).toContain('comprovante imutável');
    }
    const [kept] = await getDb()
      .select()
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.id, submission.id));
    expect(kept?.items).toEqual(submission.items);
    expect(kept?.snapshotSha256).toBe(submission.snapshotSha256);
  });

  it('aceita extras_paid_*, reopened_* e updated_at; o retrato continua o mesmo', async () => {
    const { submission } = await submittedGallery();
    const gestor = await createUser({ role: RoleName.Gestor });
    const paidAt = new Date('2026-12-20T13:00:00.000Z');
    await getDb()
      .update(gallerySubmissions)
      .set({
        extrasPaidAt: paidAt,
        extrasPaidBy: gestor.id,
        extrasPaidNote: 'Pix recebido',
        updatedAt: new Date(),
      })
      .where(eq(gallerySubmissions.id, submission.id));
    await getDb()
      .update(gallerySubmissions)
      .set({
        reopenedAt: new Date(),
        reopenedBy: gestor.id,
        reopenReason: 'A cliente pediu para trocar duas fotos',
      })
      .where(eq(gallerySubmissions.id, submission.id));
    const [row] = await getDb()
      .select()
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.id, submission.id));
    expect(row).toMatchObject({
      extrasPaidAt: paidAt,
      extrasPaidBy: gestor.id,
      extrasPaidNote: 'Pix recebido',
      reopenedBy: gestor.id,
      reopenReason: 'A cliente pediu para trocar duas fotos',
      snapshotSha256: submission.snapshotSha256,
    });
    expect(row?.items).toEqual(submission.items);
  });

  it('as FKs que viram nulas por set null passam (pessoa e usuário removidos); trocar a pessoa não', async () => {
    const { gallery, reviewer, submission } = await submittedGallery();
    const { reviewer: other } = await createGalleryReviewer({ gallery });
    await expectPgError(
      getPool().query('update gallery_submissions set reviewer_id = $1 where id = $2', [
        other.id,
        submission.id,
      ]),
      'P0001',
    );

    await getDb().delete(galleryReviewers).where(eq(galleryReviewers.id, reviewer.id));
    const [afterReviewer] = await getDb()
      .select()
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.id, submission.id));
    expect(afterReviewer?.reviewerId).toBeNull();

    const portalUser = await createUser({ role: RoleName.ClientAdmin });
    const portal = await createGallerySubmission({
      gallery,
      round: 2,
      userId: portalUser.id,
      channel: 'portal',
    });
    await getDb().delete(users).where(eq(users.id, portalUser.id));
    const [afterUser] = await getDb()
      .select()
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.id, portal.id));
    expect(afterUser?.userId).toBeNull();
    expect(afterUser?.snapshotSha256).toBe(portal.snapshotSha256);
  });

  it('não impede a exclusão (o cliente excluído leva o comprovante junto)', async () => {
    const { client } = await submittedGallery();
    await getPool().query('delete from clients where id = $1', [client.id]);
    for (const table of [
      'galleries',
      'gallery_items',
      'gallery_reviewers',
      'gallery_submissions',
      'media_assets',
    ]) {
      const { rows } = await getPool().query(`select count(*)::int as total from ${table}`);
      expect(rows[0]?.total, table).toBe(0);
    }
  });
});

describe('unicidades e chaves das galerias', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('a mídia de um item não sai da biblioteca enquanto estiver na galeria (FK no action)', async () => {
    const item = await createGalleryItem();
    await expectPgError(
      getDb().delete(mediaAssets).where(eq(mediaAssets.id, item.mediaAssetId)),
      '23503',
    );
  });

  it('a mesma mídia entra uma vez por galeria; a escolha é idempotente por foto', async () => {
    const gallery = await createGallery({ state: 'published' });
    const asset = await createMediaAsset({ clientId: gallery.clientId });
    const item = await createGalleryItem({ gallery, mediaAsset: asset });
    await expectPgError(createGalleryItem({ gallery, mediaAsset: asset }), '23505');
    const values = { clientId: gallery.clientId, galleryId: gallery.id, itemId: item.id };
    await getDb().insert(gallerySelectionItems).values(values);
    await expectPgError(getDb().insert(gallerySelectionItems).values(values), '23505');
  });

  it('um comprovante por rodada', async () => {
    const gallery = await createGallery({ state: 'submitted' });
    await createGallerySubmission({ gallery, round: 1 });
    await expectPgError(createGallerySubmission({ gallery, round: 1 }), '23505');
    await createGallerySubmission({ gallery, round: 2 });
  });

  it('o mesmo e-mail (sem diferenciar maiúsculas) uma vez por galeria enquanto o link vale', async () => {
    const gallery = await createGallery({ state: 'published' });
    const { reviewer } = await createGalleryReviewer({ gallery, email: 'ana@clinica.test' });
    await expectPgError(createGalleryReviewer({ gallery, email: 'Ana@Clinica.TEST' }), '23505');
    await getDb()
      .update(galleryReviewers)
      .set({ linkRevokedAt: new Date() })
      .where(eq(galleryReviewers.id, reviewer.id));
    const { reviewer: again } = await createGalleryReviewer({
      gallery,
      email: 'Ana@Clinica.TEST',
    });
    expect(again.id).not.toBe(reviewer.id);
    // Outra galeria aceita o mesmo e-mail.
    await createGalleryReviewer({ email: 'ana@clinica.test' });
  });

  it('o usuário do portal entra uma vez por galeria; o hash do link é único', async () => {
    const gallery = await createGallery({ state: 'published' });
    const portalUser = await createUser({ role: RoleName.ClientViewer });
    await createGalleryReviewer({ gallery, userId: portalUser.id, email: null });
    await expectPgError(
      createGalleryReviewer({ gallery, userId: portalUser.id, email: null }),
      '23505',
    );
    const { token } = await createGalleryReviewer({ gallery });
    await expectPgError(createGalleryReviewer({ token }), '23505');
  });

  it('um .zip pendente ou pronto por liberação; o que falhou não bloqueia o próximo', async () => {
    const gallery = await createGallery({ state: 'delivered' });
    const values = {
      clientId: gallery.clientId,
      galleryId: gallery.id,
      releaseVersion: 1,
      itemCount: 3,
      estimatedBytes: 3_000_000,
    };
    const [zip] = await getDb().insert(galleryDownloads).values(values).returning();
    await expectPgError(getDb().insert(galleryDownloads).values(values), '23505');
    await getDb()
      .update(galleryDownloads)
      .set({ status: GalleryDownloadStatus.Failed })
      .where(eq(galleryDownloads.id, zip?.id ?? 0));
    await getDb().insert(galleryDownloads).values(values);
    await getDb()
      .insert(galleryDownloads)
      .values({ ...values, releaseVersion: 2 });
  });
});

describe('fábricas das galerias', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('galeria em rascunho com pacote, preço, prazos e a marca padrão com o hash dela', async () => {
    const gallery = await createGallery();
    expect(gallery).toMatchObject({
      status: GalleryStatus.Draft,
      mode: 'selection',
      includedCount: 25,
      extraPriceCents: 4000,
      round: 1,
      lockVersion: 0,
      containsPatients: false,
    });
    expect(gallery.ulid).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(gallery.watermark).toEqual(defaultWatermark('RecJota'));
    expect(gallery.watermarkHash).toBe(watermarkHash(gallery.watermark));
    expect(gallery.selectionDueAt?.getTime()).toBeGreaterThan(Date.now());
    const published = await createGallery({ state: 'published' });
    expect(published.status).toBe(GalleryStatus.Open);
    expect(published.publishedAt).toBeInstanceOf(Date);
    const closed = await createGallery({ state: 'closed' });
    expect(closed).toMatchObject({
      status: GalleryStatus.Closed,
      statusBeforeClose: GalleryStatus.Open,
      closedReason: 'agency',
    });
  });

  it('item sobre mídia do mesmo cliente, com o radical do nome e a prova pronta', async () => {
    const item = await createGalleryItem({ originalFilename: 'IMG_0042-Editada.JPG' });
    const [gallery] = await getDb()
      .select()
      .from(galleries)
      .where(eq(galleries.id, item.galleryId));
    const [asset] = await getDb()
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, item.mediaAssetId));
    expect(item.clientId).toBe(gallery?.clientId);
    expect(asset?.clientId).toBe(gallery?.clientId);
    expect(item.filenameStem).toBe(filenameStem('IMG_0042-Editada.JPG'));
    expect(item.proofStatus).toBe('ready');
    const [stored] = await getDb().select().from(galleryItems).where(eq(galleryItems.id, item.id));
    expect(stored?.ulid).toBe(item.ulid);
  });

  it('pessoa com link: só o SHA-256 e a cópia cifrada do token no banco; pessoa do portal sem link', async () => {
    const { reviewer, token } = await createGalleryReviewer();
    expect(token).toMatch(/^[A-Za-z0-9]{64}$/);
    expect(reviewer.tokenHash).toBe(sha256Hex(token ?? ''));
    expect(reviewer.tokenEncrypted).not.toContain(token ?? '');
    expect(decryptSecret(reviewer.tokenEncrypted ?? '')).toBe(token);
    const portalUser = await createUser({ role: RoleName.ClientAdmin });
    const portal = await createGalleryReviewer({ userId: portalUser.id });
    expect(portal.token).toBeNull();
    expect(portal.reviewer.tokenHash).toBeNull();
    expect(portal.reviewer.tokenEncrypted).toBeNull();
  });

  it('comprovante com o retrato ordenado, extras pelo pacote e o SHA-256 recalculável', async () => {
    const gallery = await createGallery({ state: 'submitted', includedCount: 1 });
    const later = await createGalleryItem({ gallery, position: 2, originalFilename: 'b.jpg' });
    const earlier = await createGalleryItem({ gallery, position: 1, originalFilename: 'a.jpg' });
    const submission = await createGallerySubmission({ gallery, items: [later, earlier] });
    expect(submission.items.map((entry) => entry.u)).toEqual([earlier.ulid, later.ulid]);
    expect(submission).toMatchObject({
      itemCount: 2,
      extraCount: 1,
      includedCountSnapshot: 1,
      extraUnitPriceCents: 4000,
      extraTotalCents: 4000,
    });
    expect(submission.snapshotSha256).toBe(
      submissionSnapshotSha256({
        galleryUlid: gallery.ulid,
        round: 1,
        items: submission.items,
        includedCount: 1,
        extraCount: 1,
        extraUnitPriceCents: 4000,
        submittedAt: submission.submittedAt,
        submittedBy: { name: submission.submittedByName, email: submission.submittedByEmail },
      }),
    );
  });
});

describe('auditoria da galeria (auditWebappChange)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('grava no formato do spatie com subject "gallery" e properties.client_id; sem mudança auditável não grava', async () => {
    const gestor = await createUser({ role: RoleName.Gestor });
    const gallery = await createGallery();
    const db = getDb();
    const changed = await db.transaction((tx) =>
      auditWebappChange(tx, {
        model: 'Gallery',
        event: 'updated',
        subjectId: gallery.id,
        clientId: gallery.clientId,
        before: gallery,
        after: { ...gallery, status: GalleryStatus.Open, pinEncrypted: 'outro' },
        causer: gestor.id,
      }),
    );
    expect(changed).toBe(true);
    const unchanged = await auditWebappChange(db, {
      model: 'Gallery',
      event: 'updated',
      subjectId: gallery.id,
      clientId: gallery.clientId,
      before: gallery,
      after: { ...gallery, pinEncrypted: 'outro', lockVersion: 9 },
    });
    expect(unchanged).toBe(false);
    const rows = await db.select().from(activityLog);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      logName: 'Gallery',
      event: 'updated',
      subjectType: 'gallery',
      subjectId: gallery.id,
      causerId: gestor.id,
      properties: {
        attributes: { status: 'open' },
        old: { status: 'draft' },
        client_id: gallery.clientId,
      },
    });
    expect(JSON.stringify(rows[0]?.properties)).not.toContain('outro');
  });
});
