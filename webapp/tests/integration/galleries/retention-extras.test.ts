import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  financeCategories,
  financeEntries,
  galleries,
  galleryEvents,
  mediaAssets,
} from '@/server/db/schema';
import { ConflictError, ForbiddenError, ValidationError } from '@/server/lib/errors';
import { registerPayment } from '@/server/modules/finance/payments';
import { getEntryDetail } from '@/server/modules/finance/queries';
import { enterGallery } from '@/server/modules/galleries/access';
import {
  closeGallery,
  deleteGallery,
  reactivateGallery,
} from '@/server/modules/galleries/actions/lifecycle';
import { reopenSelection } from '@/server/modules/galleries/actions/review';
import { setSelected, submitSelection } from '@/server/modules/galleries/actions/selection';
import { latestSubmissionExtras } from '@/server/modules/galleries/extras';
import { loadGalleryWatermarkSettings } from '@/server/modules/galleries/pages';
import {
  getGalleryActivity,
  getGalleryAdmin,
  getGalleryDelivery,
  getGallerySelection,
} from '@/server/modules/galleries/queries';
import {
  previewGalleryRetention,
  purgeGalleryMedia,
  saveGalleryRetention,
  setGalleryRetentionHold,
} from '@/server/modules/galleries/retention';
import { readRetentionRule } from '@/server/modules/galleries/retention-settings';
import { runGalleryCleanup } from '@/server/modules/galleries/routines';
import { getStorage } from '@/server/storage';
import { AppModule, GalleryEventKind, GalleryStatus, RoleName } from '@/shared/enums';
import { financeGalleryOriginLabel } from '@/shared/finance-view';
import { GALLERY_ROUTES } from '@/shared/galleries-view';
import { formatIn } from '@/shared/rules/datetime';
import { GALLERY_EXTRAS_CATEGORY_SYSTEM_KEY } from '@/shared/rules/finance';
import { GALLERY_LIMITS, GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { contextFor, TEST_META } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachMediaToPost,
  createClient,
  createGallery,
  createGalleryItem,
  createGalleryReviewer,
  createMediaAsset,
  createPost,
  createUser,
  type GalleryRow,
} from '../../helpers/factories';
import { createFinanceAccount } from '../../helpers/finance';
import { paymentInput } from '../../helpers/finance-core';
import { captureLogger } from '../../helpers/log-capture';
import { useInlineMail } from '../../helpers/mail';
import { jpeg, setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

/**
 * Trilha G2 (ESPEC-FASE-5, G.4): as extras viram título a receber na mesma transação da escolha
 * (o pagamento é do financeiro; a galeria só lê) e o tempo de guarda (regra, prévia com contagem,
 * "Guardar até eu excluir", "Apagar fotos agora", reativar recusado, rotina diária).
 */

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

setupTemporaryStorage('rj-galeria-guarda-');

// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
});

const DAY_MS = 86_400_000;

async function writeStored(relative: string, content: Buffer): Promise<void> {
  const absolute = getStorage().absolutePath(relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
}

async function photo(clientId: number, name: string) {
  const content = await jpeg(32, 24);
  const asset = await createMediaAsset({
    clientId,
    filename: name,
    sizeBytes: content.length,
    localPath: `clients/${clientId}/midia/${name}`,
  });
  await writeStored(asset.localPath as string, content);
  return asset;
}

async function galleryRow(id: number): Promise<GalleryRow> {
  const [row] = await getDb().select().from(galleries).where(eq(galleries.id, id));
  if (row === undefined) throw new Error('galeria');
  return row;
}

/** Galeria publicada com 2 fotos (pacote de 1, extra a R$ 40,00) e a pessoa que decide dentro. */
async function selectionScenario(includedCount: number | null = 1) {
  const client = await createClient({ name: 'Clínica Luz' });
  const owner = await createUser({ role: RoleName.Owner });
  const gallery = await createGallery({
    clientId: client.id,
    state: 'published',
    includedCount,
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
  const submitted = await submitSelection(
    access,
    { expectedSelectionVersion: String(version), acknowledgeExtras: 'on' },
    { meta: TEST_META },
  );
  return { client, owner, gallery, items, submitted };
}

async function entriesOf(galleryId: number) {
  return getDb().select().from(financeEntries).where(eq(financeEntries.galleryId, galleryId));
}

describe('extras cobradas pelo financeiro', () => {
  it('a escolha com 1 extra nasce com o título a receber; pagar no financeiro libera e avisa', async () => {
    const s = await selectionScenario(1);
    const [entry, ...others] = await entriesOf(s.gallery.id);
    expect(others).toEqual([]);
    if (entry === undefined) throw new Error('título');
    expect(entry).toMatchObject({
      clientId: s.client.id,
      direction: 'receivable',
      status: 'open',
      amountCents: 4000,
      paidCents: 0,
    });
    expect(entry.gallerySubmissionId).not.toBeNull();
    expect(entry.code).not.toBeNull();
    // Sem nome de pessoa na descrição (o histórico do financeiro sobrevive à LGPD).
    expect(entry.description).not.toContain('Bia');
    const [category] = await getDb()
      .select()
      .from(financeCategories)
      .where(eq(financeCategories.id, entry.categoryId as number));
    expect(category?.systemKey).toBe(GALLERY_EXTRAS_CATEGORY_SYSTEM_KEY);
    expect((await latestSubmissionExtras(getDb(), s.gallery))?.state).toBe('open');

    const ctx = await contextFor(s.owner);
    const account = await createFinanceAccount();
    await registerPayment(ctx, paymentInput(entry, account));
    expect((await latestSubmissionExtras(getDb(), s.gallery))?.state).toBe('paid');
    const paidEvents = await getDb()
      .select()
      .from(galleryEvents)
      .where(
        and(
          eq(galleryEvents.galleryId, s.gallery.id),
          eq(galleryEvents.kind, GalleryEventKind.ExtrasPaid),
        ),
      );
    expect(paidEvents).toHaveLength(1);
    expect(JSON.stringify(paidEvents[0]?.details)).toContain(entry.ulid);
  });

  it('a entrega e a escolha leem o pago do financeiro (LENTE-02/SEG-03): título em aberto pede motivo; pago no financeiro, a entrega diz "pagas" e a linha da escolha também', async () => {
    const s = await selectionScenario(1);
    const ctx = await contextFor(s.owner);
    const before = await getGalleryDelivery(ctx, s.gallery.ulid);
    expect(before).toMatchObject({ extrasPaid: false, unpaidExtras: 1 });
    const [entry] = await entriesOf(s.gallery.id);
    if (entry === undefined) throw new Error('título');
    await registerPayment(ctx, paymentInput(entry, await createFinanceAccount()));
    const after = await getGalleryDelivery(ctx, s.gallery.ulid);
    expect(after).toMatchObject({ extrasPaid: true, unpaidExtras: 0 });
    // `extras_paid_at` continua nulo: o pago vem só do título (G5-D20, nada é gravado de volta).
    const selection = await getGallerySelection(ctx, s.gallery.ulid);
    expect(selection.submissions[0]).toMatchObject({ extrasState: 'paid' });
    // LENTE-06: a atividade diz de onde veio o pago.
    const activity = await getGalleryActivity(ctx, s.gallery.ulid);
    expect(activity.entries.find((entry) => entry.kind === 'extras_paid')?.label).toBe(
      'Extras pagas no financeiro',
    );
  });

  it('sem extra não cria título; a escolha dentro do pacote não passa pelo financeiro', async () => {
    const s = await selectionScenario(null);
    expect(await entriesOf(s.gallery.id)).toEqual([]);
    expect((await latestSubmissionExtras(getDb(), s.gallery))?.state).toBe('none');
  });

  it('reabrir a escolha cancela o título em aberto (e a mensagem diz o número)', async () => {
    const s = await selectionScenario(1);
    const ctx = await contextFor(s.owner);
    const result = await reopenSelection(ctx, {
      galleryUlid: s.gallery.ulid,
      reason: 'A cliente pediu para trocar duas fotos',
    });
    const [entry] = await entriesOf(s.gallery.id);
    expect(entry?.status).toBe('canceled');
    expect(result.message).toContain(entry?.code as string);
  });
});

describe('tempo de guarda', () => {
  async function closedGallery(daysAgo: number) {
    const client = await createClient({ name: 'Estúdio Mar' });
    const owner = await createUser({ role: RoleName.Owner });
    const gallery = await createGallery({
      clientId: client.id,
      state: 'closed',
      closedAt: new Date(Date.now() - daysAgo * DAY_MS),
      title: 'Ensaio da Ana',
    });
    const kept = await photo(client.id, 'IMG_0100.jpg');
    const gone = await photo(client.id, 'IMG_0101.jpg');
    await createGalleryItem({ gallery, mediaAsset: kept });
    await createGalleryItem({ gallery, mediaAsset: gone });
    const post = await createPost({ clientId: client.id });
    await attachMediaToPost(post, kept);
    return { client, owner, gallery, kept, gone, ctx: await contextFor(owner) };
  }

  it('padrão "Até eu excluir": encerrar não marca data nenhuma', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const gallery = await createGallery({ clientId: client.id, state: 'published' });
    await closeGallery(await contextFor(owner), { galleryUlid: gallery.ulid });
    expect(await galleryRow(gallery.id)).toMatchObject({
      status: GalleryStatus.Closed,
      rawPurgeAfter: null,
      deliveredPurgeAfter: null,
    });
  });

  it('salvar: prévia com contagem, 409 quando a lista mudou, caixa exigida, piso de 15 dias', async () => {
    const s = await closedGallery(200);
    const now = new Date();
    const preview = await previewGalleryRetention(s.ctx, { rawMonths: '3' }, now);
    expect(preview.count).toBe(1);

    const stale = await saveGalleryRetention(
      s.ctx,
      { rawMonths: '3', confirmCount: '0', acknowledge: 'on' },
      now,
    ).catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(ConflictError);
    expect((stale as Error).message).toBe(GALLERY_MESSAGES.retentionChanged);

    await expect(
      saveGalleryRetention(s.ctx, { rawMonths: '3', confirmCount: '1' }, now),
    ).rejects.toBeInstanceOf(ValidationError);

    const saved = await saveGalleryRetention(
      s.ctx,
      { rawMonths: '3', confirmCount: '1', acknowledge: 'on' },
      now,
    );
    expect(saved.queued).toBe(1);
    expect((await readRetentionRule(getDb())).rawMonths).toBe(3);
    const row = await galleryRow(s.gallery.id);
    // Encerrada há 200 dias: 3 meses já passaram, então vale o piso (agora + 15 dias).
    expect(row.rawPurgeAfter?.getTime()).toBe(now.getTime() + 15 * DAY_MS);
    expect(row.deliveredPurgeAfter).toBeNull();

    // Quem não tem `galleries.purge` (gestor) não muda a regra.
    const gestor = await createUser({ role: RoleName.Gestor, clients: [s.client] });
    await expect(
      previewGalleryRetention(await contextFor(gestor), { rawMonths: '3' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('"Guardar até eu excluir" tira as datas; desligar recalcula com o piso', async () => {
    const s = await closedGallery(10);
    const now = new Date();
    await saveGalleryRetention(
      s.ctx,
      { rawMonths: '3', deliveredMonths: '6', confirmCount: '1', acknowledge: 'on' },
      now,
    );
    const on = await setGalleryRetentionHold(s.ctx, { galleryUlid: s.gallery.ulid, hold: 'on' });
    expect(on.message).toBe(GALLERY_MESSAGES.holdOn);
    expect(await galleryRow(s.gallery.id)).toMatchObject({
      retentionHold: true,
      rawPurgeAfter: null,
      deliveredPurgeAfter: null,
    });
    await setGalleryRetentionHold(s.ctx, { galleryUlid: s.gallery.ulid }, now);
    const off = await galleryRow(s.gallery.id);
    expect(off.retentionHold).toBe(false);
    expect(off.rawPurgeAfter).not.toBeNull();
    expect(off.deliveredPurgeAfter).not.toBeNull();
  });

  it('"Apagar fotos agora": só encerrada e com o título; a foto usada em post fica; reativar recusa', async () => {
    const s = await closedGallery(5);
    await expect(
      purgeGalleryMedia(s.ctx, {
        galleryUlid: s.gallery.ulid,
        scope: 'all',
        confirmTitle: 'outro título',
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    const done = await purgeGalleryMedia(s.ctx, {
      galleryUlid: s.gallery.ulid,
      scope: 'all',
      confirmTitle: 'ensaio da ana',
    });
    expect(done.outcome).toMatchObject({ deleted: 1, keptInPosts: 1, keptInGalleries: 0 });
    const assets = await getDb().select().from(mediaAssets);
    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    expect(byId.get(s.gone.id)?.deletedAt).not.toBeNull();
    expect(byId.get(s.kept.id)?.deletedAt).toBeNull();
    const row = await galleryRow(s.gallery.id);
    expect(row.rawPurgedAt).not.toBeNull();

    await expect(
      purgeGalleryMedia(s.ctx, {
        galleryUlid: s.gallery.ulid,
        scope: 'all',
        confirmTitle: 'Ensaio da Ana',
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    await expect(reactivateGallery(s.ctx, { galleryUlid: s.gallery.ulid })).rejects.toBeInstanceOf(
      ConflictError,
    );

    const open = await createGallery({ clientId: s.client.id, state: 'published' });
    const notClosed = await purgeGalleryMedia(s.ctx, {
      galleryUlid: open.ulid,
      scope: 'all',
      confirmTitle: open.title,
    }).catch((error: unknown) => error);
    expect(notClosed).toBeInstanceOf(ConflictError);
    expect((notClosed as Error).message).toBe(GALLERY_MESSAGES.purgeNeedsClosed);
  });

  it('excluir com "Apagar também as fotos" apaga a mídia que só a galeria usava', async () => {
    const s = await closedGallery(5);
    await deleteGallery(s.ctx, {
      galleryUlid: s.gallery.ulid,
      confirmTitle: 'Ensaio da Ana',
      alsoPurgeMedia: 'on',
    });
    const assets = await getDb().select().from(mediaAssets);
    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    expect(byId.get(s.gone.id)?.deletedAt).not.toBeNull();
    expect(byId.get(s.kept.id)?.deletedAt).toBeNull();
  });

  it('a limpeza diária apaga a galeria vencida (e só ela), uma vez', async () => {
    const s = await closedGallery(400);
    const now = new Date();
    await saveGalleryRetention(
      s.ctx,
      { rawMonths: '3', confirmCount: '1', acknowledge: 'on' },
      now,
    );
    const later = new Date(now.getTime() + 16 * DAY_MS);
    const first = await runGalleryCleanup({ now: later, logger: captureLogger().logger });
    expect(first).toMatchObject({ ran: true, mediaPurged: 1, purgedPhotos: 1 });
    const again = await runGalleryCleanup({ now: later, logger: captureLogger().logger });
    expect(again).toMatchObject({ mediaPurged: 0, purgedPhotos: 0 });
    const row = await galleryRow(s.gallery.id);
    expect(row.rawPurgedAt).not.toBeNull();
  });
});

describe('telas do tempo de guarda e das extras (revisão LENTE-01)', () => {
  async function closedWithPhotos() {
    const client = await createClient({ name: 'Estúdio Mar' });
    const owner = await createUser({ role: RoleName.Owner });
    const gallery = await createGallery({
      clientId: client.id,
      state: 'closed',
      closedAt: new Date(Date.now() - 5 * DAY_MS),
      title: 'Ensaio da Ana',
    });
    const kept = await photo(client.id, 'IMG_0200.jpg');
    const gone = await photo(client.id, 'IMG_0201.jpg');
    const keptItem = await createGalleryItem({ gallery, mediaAsset: kept });
    const goneItem = await createGalleryItem({ gallery, mediaAsset: gone });
    const post = await createPost({ clientId: client.id });
    await attachMediaToPost(post, kept);
    return { client, owner, gallery, keptItem, goneItem, ctx: await contextFor(owner) };
  }

  it('Configurações › Galerias traz a regra, o vencimento das extras e a lista dos próximos 30 dias', async () => {
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    const view = await loadGalleryWatermarkSettings(owner);
    expect(view?.retention).toMatchObject({
      rule: { rawMonths: null, deliveredMonths: null },
      dueDays: GALLERY_LIMITS.extrasDueDaysDefault,
      canEditRetention: true,
      canEditExtras: true,
      upcoming: [],
    });
  });

  it('aba Configurações: o quadro "Tempo de guarda", quem pode apagar e "Arquivo apagado" depois de apagar', async () => {
    const s = await closedWithPhotos();
    const before = await getGalleryAdmin(s.ctx, s.gallery.ulid);
    expect(before.can.purge).toBe(true);
    expect(before.retention).toMatchObject({
      hold: false,
      line: GALLERY_MESSAGES.retentionLine(null, null),
      rawPurged: false,
      deliveredPurged: false,
      notice: null,
    });
    expect(before.items.every((item) => !item.fileDeleted)).toBe(true);

    const gestor = await contextFor(
      await createUser({ role: RoleName.Gestor, clients: [s.client] }),
    );
    expect((await getGalleryAdmin(gestor, s.gallery.ulid)).can.purge).toBe(false);

    await setGalleryRetentionHold(s.ctx, { galleryUlid: s.gallery.ulid, hold: 'on' });
    expect((await getGalleryAdmin(s.ctx, s.gallery.ulid)).retention).toMatchObject({
      hold: true,
      line: GALLERY_MESSAGES.retentionHoldOnLine,
    });

    await purgeGalleryMedia(s.ctx, {
      galleryUlid: s.gallery.ulid,
      scope: 'all',
      confirmTitle: 'Ensaio da Ana',
    });
    const after = await getGalleryAdmin(s.ctx, s.gallery.ulid);
    expect(after.retention.rawPurged).toBe(true);
    expect(after.retention.deliveredPurged).toBe(true);
    expect(after.retention.notice).toBe(
      GALLERY_MESSAGES.purgedNotice(formatIn(new Date(), 'dd/MM', 'America/Sao_Paulo'), false),
    );
    const byUlid = new Map(after.items.map((item) => [item.ulid, item]));
    expect(byUlid.get(s.goneItem.ulid)?.fileDeleted).toBe(true);
    // A foto que está num post continua na biblioteca: não aparece como apagada.
    expect(byUlid.get(s.keptItem.ulid)?.fileDeleted).toBe(false);
  });

  it('o título das extras mostra a origem "galeria … (rodada N)" com o link só para quem vê a galeria', async () => {
    const s = await selectionScenario(1);
    const [entry] = await entriesOf(s.gallery.id);
    if (entry === undefined) throw new Error('título');
    const ownerDetail = await getEntryDetail(await contextFor(s.owner), entry.ulid);
    expect(ownerDetail.galleryOrigin).toEqual({
      label: financeGalleryOriginLabel(s.gallery.title, 1),
      href: GALLERY_ROUTES.show(s.gallery.ulid),
    });

    const financeOnly = await contextFor(
      await createUser({ role: RoleName.Admin, modules: [AppModule.Financeiro] }),
    );
    const detail = await getEntryDetail(financeOnly, entry.ulid);
    expect(detail.galleryOrigin).toEqual({
      label: financeGalleryOriginLabel(s.gallery.title, 1),
      href: null,
    });
  });
});
