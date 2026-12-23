import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  galleries,
  galleryComments,
  galleryEvents,
  galleryReviewers,
  gallerySubmissions,
  gallerySuggestions,
  NotificationType,
  notifications,
} from '@/server/db/schema';
import { ConflictError, ForbiddenError, ValidationError } from '@/server/lib/errors';
import { enterGallery } from '@/server/modules/galleries/access';
import {
  commentOnItem,
  setSelected,
  setSuggested,
  submitSelection,
} from '@/server/modules/galleries/actions/selection';
import {
  GalleryCommentShortcut,
  GalleryEventKind,
  GalleryReviewerRole,
  GalleryStatus,
  RoleName,
} from '@/shared/enums';
import { submissionSnapshotSha256 } from '@/shared/rules/galleries';
import { contextFor, TEST_META } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createGallery,
  createGalleryItem,
  createGalleryReviewer,
  createUser,
  type GalleryRow,
} from '../../helpers/factories';
import { sqlState } from '../../helpers/locks';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
});

async function visitor(
  gallery: GalleryRow,
  role: GalleryReviewerRole = GalleryReviewerRole.Decider,
  name?: string,
) {
  const { reviewer, token } = await createGalleryReviewer({
    gallery,
    role,
    ...(name ? { name } : {}),
  });
  const entered = await enterGallery(token as string, {}, { meta: TEST_META });
  if (entered.kind !== 'entered') throw new Error('deveria entrar');
  return {
    reviewer,
    token: token as string,
    access: { kind: 'link' as const, token: token as string, sessionValue: entered.cookie.value },
  };
}

describe('envio da escolha (comprovante)', () => {
  useInlineMail();

  it('com extras: exige o aceite, grava o comprovante com IP, hora do banco e SHA-256, avisa equipe e manda o comprovante', async () => {
    const client = await createClient({ name: 'Clínica Sorriso' });
    const owner = await createUser({ role: RoleName.Owner });
    const gallery = await createGallery({
      clientId: client.id,
      state: 'published',
      includedCount: 1,
      allowExtras: true,
      extraPriceCents: 4000,
      createdBy: owner.id,
    });
    const [a, b] = await Promise.all([
      createGalleryItem({ gallery, originalFilename: 'IMG_0001.jpg' }),
      createGalleryItem({ gallery, originalFilename: 'IMG_0002.jpg' }),
    ]);
    if (a === undefined || b === undefined) throw new Error('itens');
    const ana = await visitor(gallery, GalleryReviewerRole.Decider, 'Dra. Ana Souza');
    await setSelected(ana.access, { itemUlid: a.ulid, selected: 'on' });
    const heart = await setSelected(ana.access, { itemUlid: b.ulid, selected: 'on' });
    expect(heart.summary.extras).toBe(1);
    expect(heart.summary.extraTotalCents).toBe(4000);

    const input = {
      expectedSelectionVersion: String(heart.summary.selectionVersion),
      expectedIncludedCount: '1',
      expectedExtraPriceCents: '4000',
    };
    const noAck = await submitSelection(
      ana.access,
      { ...input, acknowledgeExtras: '' },
      { meta: TEST_META },
    ).catch((error: unknown) => error);
    expect(noAck).toBeInstanceOf(ValidationError);
    expect((noAck as ValidationError).fieldErrors.acknowledgeExtras?.[0]).toMatch(/R\$\s?40,00/);

    const result = await submitSelection(
      ana.access,
      { ...input, acknowledgeExtras: 'on' },
      { meta: TEST_META },
    );
    expect(result).toMatchObject({
      itemCount: 2,
      extraCount: 1,
      extraTotalCents: 4000,
      repeated: false,
    });

    const [row] = await getDb()
      .select()
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.galleryId, gallery.id));
    if (row === undefined) throw new Error('comprovante');
    expect(row).toMatchObject({
      round: 1,
      channel: 'link',
      reviewerId: ana.reviewer.id,
      submittedByName: 'Dra. Ana Souza',
      ip: TEST_META.ip,
      userAgent: TEST_META.userAgent,
      includedCountSnapshot: 1,
      extraUnitPriceCents: 4000,
    });
    expect(row.extrasAcknowledgedAt).not.toBeNull();
    expect(row.items.map((entry) => entry.f)).toEqual(['IMG_0001.jpg', 'IMG_0002.jpg']);
    expect(row.snapshotSha256).toBe(
      submissionSnapshotSha256({
        galleryUlid: gallery.ulid,
        round: 1,
        items: row.items,
        includedCount: 1,
        extraCount: 1,
        extraUnitPriceCents: 4000,
        submittedAt: row.submittedAt,
        submittedBy: { name: row.submittedByName, email: row.submittedByEmail },
      }),
    );

    const [after] = await getDb().select().from(galleries).where(eq(galleries.id, gallery.id));
    expect(after?.status).toBe(GalleryStatus.Submitted);
    const submittedEvents = await getDb()
      .select()
      .from(galleryEvents)
      .where(
        and(
          eq(galleryEvents.galleryId, gallery.id),
          eq(galleryEvents.kind, GalleryEventKind.Submitted),
        ),
      );
    expect(submittedEvents).toHaveLength(1);
    expect(submittedEvents[0]?.ip).toBe(TEST_META.ip);

    const inApp = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.type, NotificationType.GallerySelectionSubmitted));
    expect(inApp.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(inApp[0]?.data)).toContain('Dra. Ana');

    const team = mailsTo(owner.email);
    expect(team.some((mail) => mail.subject.includes('Clínica Sorriso'))).toBe(true);
    const receipt = mailsTo(ana.reviewer.email as string);
    expect(receipt).toHaveLength(1);
    expect(receipt[0]?.text).toContain(row.snapshotSha256.slice(0, 12));
    // O comprovante leva o link pessoal (o e-mail é sensível), nunca o PIN nem outro token.
    expect(receipt[0]?.text).toContain(`/galeria/${ana.token}`);

    // Imutável: só reopened_*, extras_paid_* e updated_at mudam (trigger).
    const tamper = await getDb()
      .update(gallerySubmissions)
      .set({ itemCount: 99 })
      .where(eq(gallerySubmissions.id, row.id))
      .catch((error: unknown) => error);
    expect(sqlState(tamper)).toBe('P0001');
  });

  it('confere pacote, preço, ao menos uma foto e o limite sem extras', async () => {
    const gallery = await createGallery({
      state: 'published',
      includedCount: 1,
      allowExtras: false,
      extraPriceCents: null,
    });
    const [a, b] = await Promise.all([
      createGalleryItem({ gallery }),
      createGalleryItem({ gallery }),
    ]);
    if (a === undefined || b === undefined) throw new Error('itens');
    const ana = await visitor(gallery);

    await expect(
      submitSelection(
        ana.access,
        { expectedSelectionVersion: '0', acknowledgeExtras: '' },
        { meta: TEST_META },
      ),
    ).rejects.toBeInstanceOf(ValidationError);

    const heart = await setSelected(ana.access, { itemUlid: a.ulid, selected: 'on' });
    // No limite sem extras: a próxima foto não entra.
    await expect(
      setSelected(ana.access, { itemUlid: b.ulid, selected: 'on' }),
    ).rejects.toBeInstanceOf(ConflictError);

    const changed = await submitSelection(
      ana.access,
      {
        expectedSelectionVersion: String(heart.summary.selectionVersion),
        acknowledgeExtras: '',
        expectedIncludedCount: '3',
      },
      { meta: TEST_META },
    ).catch((error: unknown) => error);
    expect(changed).toBeInstanceOf(ConflictError);
    expect((changed as Error).message).toMatch(/pacote mudou/i);
  });

  it('quem sugere só sugere; quem decide não sugere; pedido de ajuste até o envio', async () => {
    const gallery = await createGallery({ state: 'published', includedCount: null });
    const item = await createGalleryItem({ gallery });
    const ana = await visitor(gallery, GalleryReviewerRole.Decider, 'Ana Souza');
    const julia = await visitor(gallery, GalleryReviewerRole.Reviewer, 'Júlia Lima');

    const forbidden = await setSelected(julia.access, {
      itemUlid: item.ulid,
      selected: 'on',
    }).catch((error: unknown) => error);
    expect(forbidden).toBeInstanceOf(ForbiddenError);
    expect((forbidden as Error).message).toContain('Ana Souza');
    await expect(
      setSuggested(ana.access, { itemUlid: item.ulid, suggested: 'on' }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    await setSuggested(julia.access, { itemUlid: item.ulid, suggested: 'on' });
    await setSuggested(julia.access, { itemUlid: item.ulid, suggested: 'on' });
    expect(
      await getDb().select().from(gallerySuggestions).where(eq(gallerySuggestions.itemId, item.id)),
    ).toHaveLength(1);

    await expect(commentOnItem(julia.access, { itemUlid: item.ulid })).rejects.toBeInstanceOf(
      ValidationError,
    );
    const comment = await commentOnItem(julia.access, {
      itemUlid: item.ulid,
      shortcut: GalleryCommentShortcut.values[0],
      body: 'Clarear um pouco',
    });
    expect(comment.commentUlid).toMatch(/^[0-9A-Z]{26}$/);
    const [saved] = await getDb()
      .select()
      .from(galleryComments)
      .where(eq(galleryComments.ulid, comment.commentUlid));
    expect(saved).toMatchObject({
      authorName: 'Júlia Lima',
      round: 1,
      reviewerId: julia.reviewer.id,
    });

    const heart = await setSelected(ana.access, { itemUlid: item.ulid, selected: 'on' });
    await submitSelection(
      ana.access,
      { expectedSelectionVersion: String(heart.summary.selectionVersion), acknowledgeExtras: '' },
      { meta: TEST_META },
    );
    await expect(
      commentOnItem(julia.access, { itemUlid: item.ulid, body: 'mais um' }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('item de outra galeria (mesmo cliente) é 404 para o visitante', async () => {
    const gallery = await createGallery({ state: 'published' });
    const otherGallery = await createGallery({ state: 'published', clientId: gallery.clientId });
    const foreign = await createGalleryItem({ gallery: otherGallery });
    const ana = await visitor(gallery);
    await expect(
      setSelected(ana.access, { itemUlid: foreign.ulid, selected: 'on' }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('pelo portal: o aprovador do cliente decide, a pessoa é criada uma vez e o comprovante sai pelo portal', async () => {
    const client = await createClient();
    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const gallery = await createGallery({
      clientId: client.id,
      state: 'published',
      includedCount: null,
    });
    const item = await createGalleryItem({ gallery });
    const ctx = await contextFor(portal);
    const access = { kind: 'portal' as const, ctx, galleryUlid: gallery.ulid };

    const heart = await setSelected(access, { itemUlid: item.ulid, selected: 'on' });
    await setSelected(access, { itemUlid: item.ulid, selected: 'on' });
    const reviewers = await getDb()
      .select()
      .from(galleryReviewers)
      .where(eq(galleryReviewers.galleryId, gallery.id));
    expect(reviewers).toHaveLength(1);
    expect(reviewers[0]).toMatchObject({ userId: portal.id, email: null, tokenHash: null });

    await submitSelection(
      access,
      { expectedSelectionVersion: String(heart.summary.selectionVersion), acknowledgeExtras: '' },
      { meta: TEST_META },
    );
    const [row] = await getDb()
      .select()
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.galleryId, gallery.id));
    expect(row).toMatchObject({ channel: 'portal', userId: portal.id });
    const receipt = mailsTo(portal.email);
    expect(receipt).toHaveLength(1);
    expect(receipt[0]?.text).toContain(`/portal/galerias/${gallery.ulid}`);
  });

  it('client_viewer não decide pelo portal (403) e rascunho não aparece (403/404)', async () => {
    const client = await createClient();
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    const gallery = await createGallery({ clientId: client.id, state: 'published' });
    const item = await createGalleryItem({ gallery });
    const ctx = await contextFor(viewer);
    await expect(
      setSelected(
        { kind: 'portal', ctx, galleryUlid: gallery.ulid },
        { itemUlid: item.ulid, selected: 'on' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);

    const admin = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const draft = await createGallery({ clientId: client.id, state: 'draft' });
    const draftItem = await createGalleryItem({ gallery: draft });
    await expect(
      setSelected(
        { kind: 'portal', ctx: await contextFor(admin), galleryUlid: draft.ulid },
        { itemUlid: draftItem.ulid, selected: 'on' },
      ),
    ).rejects.toMatchObject({ status: expect.any(Number) });
  });
});
