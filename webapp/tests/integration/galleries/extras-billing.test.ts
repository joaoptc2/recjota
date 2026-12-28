import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  documentSequences,
  financeEntries,
  galleryEvents,
  gallerySubmissions,
  NotificationType,
  notifications,
} from '@/server/db/schema';
import { ConflictError } from '@/server/lib/errors';
import { notifyGalleryExtrasPaid } from '@/server/modules/finance/from-gallery';
import { registerPayment } from '@/server/modules/finance/payments';
import { enterGallery } from '@/server/modules/galleries/access';
import { reopenSelection } from '@/server/modules/galleries/actions/review';
import { setSelected, submitSelection } from '@/server/modules/galleries/actions/selection';
import { getStorage } from '@/server/storage';
import { DocumentSequenceScope, GalleryEventKind, RoleName } from '@/shared/enums';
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
import { createFinanceAccount } from '../../helpers/finance';
import { paymentInput } from '../../helpers/finance-core';
import { holdLock, settle, sqlState, waitForLockWaiters } from '../../helpers/locks';
import { useInlineMail } from '../../helpers/mail';
import { jpeg, setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

/**
 * Corridas das extras cobradas pelo financeiro (ESPEC-FASE-5, G.8, trilha G2; revisão SEG-03):
 * dois envios da mesma escolha → um título e um número; "Extras pagas" não sai duas vezes para o
 * mesmo título; recebimento × reabrir a escolha nas duas ordens, sem impasse (`40P01`).
 */

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

setupTemporaryStorage('rj-galeria-extras-corrida-');

// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
});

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

/** Galeria publicada com 2 fotos (pacote de 1, extra a R$ 40,00), as 2 marcadas por quem decide. */
async function markedSelection() {
  const client = await createClient({ name: 'Clínica Luz' });
  const owner = await createUser({ role: RoleName.Owner });
  const gallery = await createGallery({
    clientId: client.id,
    state: 'published',
    includedCount: 1,
    allowExtras: true,
    extraPriceCents: 4000,
    createdBy: owner.id,
  });
  const items = [];
  for (const name of ['IMG_0001.jpg', 'IMG_0002.jpg']) {
    const asset = await photo(client.id, name);
    items.push(await createGalleryItem({ gallery, mediaAsset: asset, originalFilename: name }));
  }
  const { token } = await createGalleryReviewer({ gallery, name: 'Dra. Bia Rocha' });
  const entered = await enterGallery(token as string, {}, { meta: TEST_META });
  if (entered.kind !== 'entered') throw new Error('deveria entrar');
  const access = {
    kind: 'link' as const,
    token: token as string,
    sessionValue: entered.cookie.value,
  };
  let version = 0;
  for (const item of items) {
    version = (await setSelected(access, { itemUlid: item.ulid, selected: 'on' })).summary
      .selectionVersion;
  }
  const submit = () =>
    submitSelection(
      access,
      { expectedSelectionVersion: String(version), acknowledgeExtras: 'on' },
      { meta: TEST_META },
    );
  return { client, owner, gallery, submit };
}

async function entriesOf(galleryId: number) {
  return getDb().select().from(financeEntries).where(eq(financeEntries.galleryId, galleryId));
}

function notDeadlock(outcome: { ok: boolean; error?: unknown }): void {
  if (!outcome.ok) {
    expect(sqlState(outcome.error), String(outcome.error)).not.toBe('40P01');
  }
}

describe('corridas das extras cobradas pelo financeiro', () => {
  it('dois envios da mesma escolha ao mesmo tempo: um comprovante, um título e um número só (nada queimado)', async () => {
    const s = await markedSelection();
    const lock = await holdLock('select id from galleries where id = $1 for no key update', [
      s.gallery.id,
    ]);
    const first = settle(s.submit());
    await waitForLockWaiters(1);
    const second = settle(s.submit());
    await waitForLockWaiters(2);
    await lock.release();
    const outcomes = await Promise.all([first, second]);
    for (const outcome of outcomes) notDeadlock(outcome);
    expect(outcomes.some((outcome) => outcome.ok)).toBe(true);

    const submissions = await getDb()
      .select()
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.galleryId, s.gallery.id));
    expect(submissions).toHaveLength(1);
    const entries = await entriesOf(s.gallery.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ amountCents: 4000, status: 'open' });
    const [sequence] = await getDb()
      .select()
      .from(documentSequences)
      .where(eq(documentSequences.scope, DocumentSequenceScope.Receivable));
    // Um título numerado, uma posição gasta na sequência do ano.
    expect(sequence?.lastValue).toBe(1);
  });

  it('"Extras pagas" duas vezes ao mesmo tempo para o mesmo título: um evento e um aviso só', async () => {
    const s = await markedSelection();
    await s.submit();
    const [entry] = await entriesOf(s.gallery.id);
    if (entry === undefined) throw new Error('título');
    const ctx = await contextFor(s.owner);
    // `registerPayment` já chama o aviso depois do commit; os dois extras simulam a repetição.
    await registerPayment(ctx, paymentInput(entry, await createFinanceAccount()));
    await Promise.all([notifyGalleryExtrasPaid(entry.id), notifyGalleryExtrasPaid(entry.id)]);
    const events = await getDb()
      .select()
      .from(galleryEvents)
      .where(
        and(
          eq(galleryEvents.galleryId, s.gallery.id),
          eq(galleryEvents.kind, GalleryEventKind.ExtrasPaid),
        ),
      );
    expect(events).toHaveLength(1);
    const notices = await getDb()
      .select()
      .from(notifications)
      .where(eq(notifications.type, NotificationType.GalleryExtrasPaid));
    expect(notices.length).toBeGreaterThan(0);
    const perUser = new Map<string, number>();
    for (const notice of notices) {
      perUser.set(String(notice.notifiableId), (perUser.get(String(notice.notifiableId)) ?? 0) + 1);
    }
    expect([...perUser.values()].every((count) => count === 1)).toBe(true);
  });

  it('recebimento × reabrir a escolha: ou o título fica pago (crédito), ou cancelado e o recebimento recusado; nunca os dois, sem impasse', async () => {
    const s = await markedSelection();
    await s.submit();
    const [entry] = await entriesOf(s.gallery.id);
    if (entry === undefined) throw new Error('título');
    const ctx = await contextFor(s.owner);
    const account = await createFinanceAccount();
    const lock = await holdLock('select id from finance_entries where id = $1 for update', [
      entry.id,
    ]);
    const pay = settle(registerPayment(ctx, paymentInput(entry, account)));
    await waitForLockWaiters(1);
    const reopen = settle(
      reopenSelection(ctx, {
        galleryUlid: s.gallery.ulid,
        reason: 'A cliente pediu para trocar uma foto',
      }),
    );
    await waitForLockWaiters(2);
    await lock.release();
    const [paid, reopened] = await Promise.all([pay, reopen]);
    notDeadlock(paid);
    notDeadlock(reopened);
    // Reabrir a escolha sempre passa (o título pago vira crédito; o aberto é cancelado).
    expect(reopened.ok).toBe(true);
    const [after] = await getDb()
      .select()
      .from(financeEntries)
      .where(eq(financeEntries.id, entry.id));
    if (paid.ok) {
      expect(after).toMatchObject({ status: 'paid', paidCents: 4000 });
    } else {
      expect(paid.error).toBeInstanceOf(ConflictError);
      expect(after).toMatchObject({ status: 'canceled', paidCents: 0 });
    }
  });
});
