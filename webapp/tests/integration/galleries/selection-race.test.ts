import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { galleries, gallerySelectionItems, gallerySubmissions } from '@/server/db/schema';
import { ConflictError } from '@/server/lib/errors';
import { enterGallery } from '@/server/modules/galleries/access';
import { setSelected, submitSelection } from '@/server/modules/galleries/actions/selection';
import { GalleryStatus } from '@/shared/enums';
import { TEST_META } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createGallery,
  createGalleryItem,
  createGalleryReviewer,
  type GalleryRow,
} from '../../helpers/factories';
import { holdLock, settle, waitForLockWaiters } from '../../helpers/locks';
import { useInlineMail } from '../../helpers/mail';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
});

async function visitor(gallery: GalleryRow) {
  const { reviewer, token } = await createGalleryReviewer({ gallery });
  const entered = await enterGallery(token as string, {}, { meta: TEST_META });
  if (entered.kind !== 'entered') throw new Error('deveria entrar');
  return {
    reviewer,
    access: { kind: 'link' as const, token: token as string, sessionValue: entered.cookie.value },
  };
}

async function selectedUlids(galleryId: number): Promise<string[]> {
  const rows = await getDb()
    .select({ itemId: gallerySelectionItems.itemId })
    .from(gallerySelectionItems)
    .where(eq(gallerySelectionItems.galleryId, galleryId));
  return rows.map((row) => String(row.itemId)).sort();
}

describe('corridas da escolha', () => {
  useInlineMail();

  it('coração × envio: com a galeria travada pelo envio, o coração que chega depois recebe 409 e o comprovante bate com a escolha', async () => {
    const gallery = await createGallery({ state: 'published', includedCount: null });
    const [a, b] = await Promise.all([
      createGalleryItem({ gallery }),
      createGalleryItem({ gallery }),
    ]);
    if (a === undefined || b === undefined) throw new Error('itens');
    const decider = await visitor(gallery);
    const first = await setSelected(decider.access, { itemUlid: a.ulid, selected: 'on' });
    const version = first.summary.selectionVersion;

    // Segura a galeria como o envio seguraria; os dois esperam na mesma fila de trava.
    const lock = await holdLock('select id from galleries where id = $1 for no key update', [
      gallery.id,
    ]);
    const submit = settle(
      submitSelection(
        decider.access,
        { expectedSelectionVersion: String(version), acknowledgeExtras: '' },
        { meta: TEST_META },
      ),
    );
    await waitForLockWaiters(1);
    const heart = settle(setSelected(decider.access, { itemUlid: b.ulid, selected: 'on' }));
    await waitForLockWaiters(2);
    await lock.release();
    const [submitted, hearted] = await Promise.all([submit, heart]);

    expect(submitted.ok).toBe(true);
    expect(hearted.ok).toBe(false);
    expect(!hearted.ok && hearted.error).toBeInstanceOf(ConflictError);
    const [submission] = await getDb()
      .select()
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.galleryId, gallery.id));
    expect(submission?.items.map((entry) => entry.u)).toEqual([a.ulid]);
    const selected = await getDb()
      .select({ itemId: gallerySelectionItems.itemId })
      .from(gallerySelectionItems)
      .where(eq(gallerySelectionItems.galleryId, gallery.id));
    expect(selected.map((row) => row.itemId)).toEqual([a.id]);
  });

  it('coração antes do envio: o envio com a versão velha recebe 409 "A escolha mudou"', async () => {
    const gallery = await createGallery({ state: 'published', includedCount: null });
    const [a, b] = await Promise.all([
      createGalleryItem({ gallery }),
      createGalleryItem({ gallery }),
    ]);
    if (a === undefined || b === undefined) throw new Error('itens');
    const decider = await visitor(gallery);
    const first = await setSelected(decider.access, { itemUlid: a.ulid, selected: 'on' });
    await setSelected(decider.access, { itemUlid: b.ulid, selected: 'on' });
    await expect(
      submitSelection(
        decider.access,
        { expectedSelectionVersion: String(first.summary.selectionVersion), acknowledgeExtras: '' },
        { meta: TEST_META },
      ),
    ).rejects.toBeInstanceOf(ConflictError);
    const [row] = await getDb().select().from(galleries).where(eq(galleries.id, gallery.id));
    expect(row?.status).toBe(GalleryStatus.Open);
  });

  it('coração repetido não muda a versão; disparos em paralelo não duplicam a foto', async () => {
    const gallery = await createGallery({ state: 'published', includedCount: null });
    const item = await createGalleryItem({ gallery });
    const decider = await visitor(gallery);
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        setSelected(decider.access, { itemUlid: item.ulid, selected: 'on' }),
      ),
    );
    expect(results.every((result) => result.selected)).toBe(true);
    expect(await selectedUlids(gallery.id)).toHaveLength(1);
    const [row] = await getDb().select().from(galleries).where(eq(galleries.id, gallery.id));
    expect(row?.selectionVersion).toBe(1);
  });

  it('dois envios ao mesmo tempo: um comprovante só; o repetido da mesma pessoa devolve o mesmo', async () => {
    const gallery = await createGallery({ state: 'published', includedCount: null });
    const item = await createGalleryItem({ gallery });
    const decider = await visitor(gallery);
    const heart = await setSelected(decider.access, { itemUlid: item.ulid, selected: 'on' });
    const input = {
      expectedSelectionVersion: String(heart.summary.selectionVersion),
      acknowledgeExtras: '',
    };
    const [one, two] = await Promise.all([
      settle(submitSelection(decider.access, input, { meta: TEST_META })),
      settle(submitSelection(decider.access, input, { meta: TEST_META })),
    ]);
    expect(one.ok && two.ok).toBe(true);
    if (!one.ok || !two.ok) return;
    expect(one.value.submissionUlid).toBe(two.value.submissionUlid);
    expect([one.value.repeated, two.value.repeated].sort()).toEqual([false, true]);
    const rows = await getDb()
      .select()
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.galleryId, gallery.id));
    expect(rows).toHaveLength(1);
  });

  it('dois decisores enviando ao mesmo tempo: o segundo recebe 409 com o nome de quem enviou', async () => {
    const gallery = await createGallery({ state: 'published', includedCount: null });
    const item = await createGalleryItem({ gallery });
    const ana = await visitor(gallery);
    const bruno = await visitor(gallery);
    const heart = await setSelected(ana.access, { itemUlid: item.ulid, selected: 'on' });
    const input = {
      expectedSelectionVersion: String(heart.summary.selectionVersion),
      acknowledgeExtras: '',
    };
    const results = await Promise.all([
      settle(submitSelection(ana.access, input, { meta: TEST_META })),
      settle(submitSelection(bruno.access, input, { meta: TEST_META })),
    ]);
    const ok = results.filter((result) => result.ok);
    const failed = results.filter((result) => !result.ok);
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    const error = failed[0] && !failed[0].ok ? failed[0].error : null;
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as Error).message).toMatch(/já enviou|enviada/i);
  });
});
