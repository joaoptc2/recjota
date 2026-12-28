import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as selectionCsvRoute } from '@/app/api/galerias/[ulid]/escolha.csv/route';
import { GET as sessionItemRoute } from '@/app/api/galerias/itens/[ulid]/[variante]/route';
import { GET as visitorDownloadRoute } from '@/app/galeria/s/[pessoa]/baixar/[item]/route';
import { getDb } from '@/server/db/client';
import {
  activityLog,
  galleries,
  galleryComments,
  galleryEvents,
  galleryItems,
  gallerySelectionItems,
  gallerySubmissions,
} from '@/server/db/schema';
import { ConflictError, ForbiddenError, ValidationError } from '@/server/lib/errors';
import { billLegacyGalleryExtras } from '@/server/modules/finance/from-gallery';
import { enterGallery } from '@/server/modules/galleries/access';
import {
  releaseDownloads,
  setExternalFinalUrl,
  setItemFinal,
} from '@/server/modules/galleries/actions/release';
import {
  registerSelectionOnBehalf,
  reopenSelection,
  replyToGalleryComment,
  resolveGalleryComment,
} from '@/server/modules/galleries/actions/review';
import {
  commentOnItem,
  setSelected,
  submitSelection,
} from '@/server/modules/galleries/actions/selection';
import {
  getGallerySubmission,
  getLightroomNames,
  getSelectionCsv,
} from '@/server/modules/galleries/export';
import { getStorage } from '@/server/storage';
import { GalleryEventKind, GalleryItemKind, GalleryStatus, RoleName } from '@/shared/enums';
import { visitorCookieName } from '@/shared/galleries-view';
import { CSV_BOM } from '@/shared/rules/metrics';
import { contextFor, TEST_META } from '../../helpers/auth';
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
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { jpeg, setupTemporaryStorage, signIn } from '../../helpers/media';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

setupTemporaryStorage('rj-galeria-entrega-');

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

/** Galeria publicada com 2 fotos (arquivos reais) e a pessoa que decide já dentro. */
async function scenario(options: { includedCount?: number | null } = {}) {
  const client = await createClient({ name: 'Clínica Luz' });
  const owner = await createUser({ role: RoleName.Owner });
  const gallery = await createGallery({
    clientId: client.id,
    state: 'published',
    includedCount: options.includedCount === undefined ? 1 : options.includedCount,
    allowExtras: true,
    extraPriceCents: 4000,
    createdBy: owner.id,
  });
  const files: Buffer[] = [];
  const items: Array<Awaited<ReturnType<typeof createGalleryItem>>> = [];
  for (const name of ['IMG_0001.jpg', 'IMG_0002.jpg']) {
    const content = await jpeg(64, 48);
    const asset = await createMediaAsset({
      clientId: client.id,
      filename: name,
      sizeBytes: content.length,
      localPath: `clients/${client.id}/midia/${name}`,
    });
    await writeStored(asset.localPath as string, content);
    files.push(content);
    items.push(await createGalleryItem({ gallery, mediaAsset: asset, originalFilename: name }));
  }
  const { reviewer, token } = await createGalleryReviewer({ gallery, name: 'Dra. Bia Rocha' });
  const entered = await enterGallery(token as string, {}, { meta: TEST_META });
  if (entered.kind !== 'entered') throw new Error('deveria entrar');
  const access = {
    kind: 'link' as const,
    token: token as string,
    sessionValue: entered.cookie.value,
  };
  const [item0, item1] = items;
  const [file0] = files;
  if (item0 === undefined || item1 === undefined || file0 === undefined) throw new Error('itens');
  return {
    client,
    owner,
    gallery,
    items,
    item0,
    item1,
    file0,
    files,
    reviewer,
    token: token as string,
    access,
    cookie: entered.cookie,
  };
}

async function submitAll(access: Parameters<typeof setSelected>[0], itemUlids: string[]) {
  let version = 0;
  for (const ulid of itemUlids) {
    version = (await setSelected(access, { itemUlid: ulid, selected: 'on' })).summary
      .selectionVersion;
  }
  return submitSelection(
    access,
    { expectedSelectionVersion: String(version), acknowledgeExtras: 'on' },
    { meta: TEST_META },
  );
}

async function current(gallery: GalleryRow): Promise<GalleryRow> {
  const [row] = await getDb().select().from(galleries).where(eq(galleries.id, gallery.id));
  if (row === undefined) throw new Error('galeria');
  return row;
}

describe('revisão e entrega pela agência', () => {
  useInlineMail();

  it('reabrir: volta a "Aguardando escolha" na rodada 2, marca o comprovante e avisa quem decide', async () => {
    const s = await scenario({ includedCount: null });
    await submitAll(s.access, [s.item0.ulid]);
    const ctx = await contextFor(s.owner);

    await expect(
      reopenSelection(ctx, { galleryUlid: s.gallery.ulid, reason: 'curto' }),
    ).resolves.toMatchObject({
      round: 2,
    });
    const after = await current(s.gallery);
    expect(after).toMatchObject({ status: GalleryStatus.Open, round: 2, submittedAt: null });
    const [submission] = await getDb()
      .select()
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.galleryId, s.gallery.id));
    expect(submission?.reopenedAt).not.toBeNull();
    expect(submission?.reopenReason).toBe('curto');
    expect(
      mailsTo(s.reviewer.email as string).some((mail) => mail.text.includes('Motivo: curto')),
    ).toBe(true);
    // A escolha de antes continua lá para o cliente ajustar.
    expect(
      await getDb()
        .select()
        .from(gallerySelectionItems)
        .where(eq(gallerySelectionItems.galleryId, s.gallery.id)),
    ).toHaveLength(1);

    await expect(
      reopenSelection(ctx, { galleryUlid: s.gallery.ulid, reason: 'de novo' }),
    ).rejects.toBeInstanceOf(ConflictError);
    await expect(
      reopenSelection(ctx, { galleryUlid: s.gallery.ulid, reason: 'oi' }),
    ).rejects.toBeInstanceOf(ValidationError);
    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [s.client] });
    await expect(
      reopenSelection(await contextFor(portal), {
        galleryUlid: s.gallery.ulid,
        reason: 'quero mudar',
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('registrar pela agência: substitui a escolha, grava o comprovante "agency" com IP e manda o comprovante a quem decide', async () => {
    const s = await scenario({ includedCount: null });
    await setSelected(s.access, { itemUlid: s.item0.ulid, selected: 'on' });
    const ctx = await contextFor(s.owner);
    await expect(
      registerSelectionOnBehalf(
        ctx,
        {
          galleryUlid: s.gallery.ulid,
          itemUlids: [s.item1.ulid],
          reason: 'Pelo WhatsApp',
          expectedSelectionVersion: '0',
        },
        { meta: TEST_META },
      ),
    ).rejects.toBeInstanceOf(ConflictError);

    const result = await registerSelectionOnBehalf(
      ctx,
      {
        galleryUlid: s.gallery.ulid,
        itemUlids: [s.item1.ulid],
        reason: 'Pelo WhatsApp',
        expectedSelectionVersion: '1',
      },
      { meta: TEST_META },
    );
    expect(result.message).toContain('1 foto');
    const [submission] = await getDb()
      .select()
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.galleryId, s.gallery.id));
    expect(submission).toMatchObject({
      channel: 'agency',
      userId: s.owner.id,
      reviewerId: null,
      reason: 'Pelo WhatsApp',
      ip: TEST_META.ip,
      itemCount: 1,
    });
    expect(submission?.items.map((entry) => entry.u)).toEqual([s.item1.ulid]);
    expect((await current(s.gallery)).status).toBe(GalleryStatus.Submitted);
    const receipt = mailsTo(s.reviewer.email as string).find((mail) =>
      mail.subject.includes('registrada'),
    );
    expect(receipt?.text).toContain('Pelo WhatsApp');
    const audit = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.description, 'selection_registered'));
    expect(audit).toHaveLength(1);
  });

  it('extras pagas uma vez; liberar acima do pacote sem pagamento exige o motivo e fica na auditoria', async () => {
    const s = await scenario({ includedCount: 1 });
    const submitted = await submitAll(
      s.access,
      s.items.map((item) => item.ulid),
    );
    expect(submitted.extraCount).toBe(1);
    const ctx = await contextFor(s.owner);

    const needsReason = await releaseDownloads(ctx, {
      galleryUlid: s.gallery.ulid,
      scope: 'selection',
      expectedReleaseVersion: '0',
    }).catch((error: unknown) => error);
    expect(needsReason).toBeInstanceOf(ValidationError);
    expect((needsReason as ValidationError).fieldErrors.unpaidReason?.[0]).toMatch(/1 foto extra/);

    const released = await releaseDownloads(ctx, {
      galleryUlid: s.gallery.ulid,
      scope: 'selection',
      expectedReleaseVersion: '0',
      unpaidReason: 'Paga na próxima sessão',
    });
    expect(released).toMatchObject({ released: 2, releaseVersion: 1 });
    expect((await current(s.gallery)).status).toBe(GalleryStatus.Delivered);
    const [audit] = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.description, 'released'));
    expect(JSON.stringify(audit?.properties)).toContain('Paga na próxima sessão');
    expect(
      mailsTo(s.reviewer.email as string).some((mail) => mail.subject.includes('liberadas')),
    ).toBe(true);

    const again = await releaseDownloads(ctx, {
      galleryUlid: s.gallery.ulid,
      scope: 'all',
      expectedReleaseVersion: '1',
    });
    expect(again.released).toBe(0);
    await expect(
      releaseDownloads(ctx, {
        galleryUlid: s.gallery.ulid,
        scope: 'all',
        expectedReleaseVersion: '0',
      }),
    ).rejects.toBeInstanceOf(ConflictError);

    const [submission] = await getDb()
      .select()
      .from(gallerySubmissions)
      .where(eq(gallerySubmissions.galleryId, s.gallery.id));
    if (submission === undefined) throw new Error('comprovante');
    // ESPEC-FASE-5, G.4: a escolha com extras já nasceu com o título a receber; "Marcar extras
    // como pagas" saiu e "Lançar cobrança no financeiro" recusa a escolha que já tem cobrança.
    const twice = await billLegacyGalleryExtras(ctx, { submissionUlid: submission.ulid }).catch(
      (error: unknown) => error,
    );
    expect(twice).toBeInstanceOf(ConflictError);
    expect((twice as Error).message).toMatch(/já tem cobrança no financeiro/);
    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [s.client] });
    await expect(
      billLegacyGalleryExtras(await contextFor(portal), { submissionUlid: submission.ulid }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('download por foto: só liberada, byte a byte, como anexo; editada nova soma a versão e passa a ser entregue', async () => {
    const s = await scenario({ includedCount: null });
    await submitAll(s.access, [s.item0.ulid]);
    const ctx = await contextFor(s.owner);
    await releaseDownloads(ctx, {
      galleryUlid: s.gallery.ulid,
      scope: 'selection',
      expectedReleaseVersion: '0',
    });

    fakeRequest.cookies.set(visitorCookieName(s.reviewer.ulid), {
      name: visitorCookieName(s.reviewer.ulid),
      value: s.cookie.value,
      options: {},
    });
    const download = (itemUlid: string, headers: Record<string, string> = {}) =>
      visitorDownloadRoute(new Request('http://localhost/galeria/s/x/baixar/y', { headers }), {
        params: Promise.resolve({ pessoa: s.reviewer.ulid, item: itemUlid }),
      });

    const ok = await download(s.item0.ulid);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-disposition')).toContain('attachment');
    expect(ok.headers.get('content-disposition')).toContain('IMG_0001.jpg');
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    expect(Buffer.from(await ok.arrayBuffer()).equals(s.file0)).toBe(true);
    // Foto não liberada: a rota pública não confirma nem que existe.
    expect((await download(s.item1.ulid)).status).toBe(404);
    const downloads = await getDb()
      .select()
      .from(galleryEvents)
      .where(
        and(
          eq(galleryEvents.galleryId, s.gallery.id),
          eq(galleryEvents.kind, GalleryEventKind.DownloadedItem),
        ),
      );
    expect(downloads).toHaveLength(1);
    // Pedaço do meio (Range) não conta de novo.
    const partial = await download(s.item0.ulid, { range: 'bytes=10-20' });
    expect(partial.status).toBe(206);
    expect(
      await getDb()
        .select()
        .from(galleryEvents)
        .where(
          and(
            eq(galleryEvents.galleryId, s.gallery.id),
            eq(galleryEvents.kind, GalleryEventKind.DownloadedItem),
          ),
        ),
    ).toHaveLength(1);

    const editedContent = await jpeg(80, 60);
    const edited = await createMediaAsset({
      clientId: s.client.id,
      filename: 'IMG_0001-editada.jpg',
      sizeBytes: editedContent.length,
      localPath: `clients/${s.client.id}/midia/IMG_0001-editada.jpg`,
    });
    await writeStored(edited.localPath as string, editedContent);
    await expect(
      setItemFinal(ctx, { itemUlid: s.item0.ulid, assetUlid: s.item0.ulid }),
    ).rejects.toMatchObject({ status: 404 });
    await setItemFinal(ctx, { itemUlid: s.item0.ulid, assetUlid: edited.ulid });
    expect((await current(s.gallery)).releaseVersion).toBe(2);
    const final = await download(s.item0.ulid);
    expect(final.headers.get('content-disposition')).toContain('IMG_0001-editada.jpg');
    expect(Buffer.from(await final.arrayBuffer()).equals(editedContent)).toBe(true);

    // Link externo só para vídeo.
    await expect(
      setExternalFinalUrl(ctx, {
        itemUlid: s.item1.ulid,
        url: 'https://exemplo.test/master.mov',
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('vídeo com link externo liberado: o download redireciona (303) para o https://', async () => {
    const s = await scenario({ includedCount: null });
    const video = await createMediaAsset({ clientId: s.client.id, kind: 'video' });
    const item = await createGalleryItem({
      gallery: s.gallery,
      mediaAsset: video,
      kind: GalleryItemKind.Video,
    });
    const ctx = await contextFor(s.owner);
    await setExternalFinalUrl(ctx, {
      itemUlid: item.ulid,
      url: 'https://arquivos.exemplo.test/master.mov',
    });
    await submitAll(s.access, [item.ulid]);
    await releaseDownloads(ctx, {
      galleryUlid: s.gallery.ulid,
      scope: 'selection',
      expectedReleaseVersion: '0',
    });
    fakeRequest.cookies.set(visitorCookieName(s.reviewer.ulid), {
      name: visitorCookieName(s.reviewer.ulid),
      value: s.cookie.value,
      options: {},
    });
    const response = await visitorDownloadRoute(new Request('http://localhost/x'), {
      params: Promise.resolve({ pessoa: s.reviewer.ulid, item: item.ulid }),
    });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('https://arquivos.exemplo.test/master.mov');
    await setExternalFinalUrl(ctx, { itemUlid: item.ulid, url: '' });
    const [row] = await getDb().select().from(galleryItems).where(eq(galleryItems.id, item.id));
    expect(row?.externalFinalUrl).toBeNull();
  });

  it('rota de itens da sessão: o cliente só baixa o arquivo liberado; de outro cliente → 403; sem sessão → 401', async () => {
    const s = await scenario({ includedCount: null });
    await submitAll(s.access, [s.item0.ulid]);
    const ctx = await contextFor(s.owner);
    await releaseDownloads(ctx, {
      galleryUlid: s.gallery.ulid,
      scope: 'selection',
      expectedReleaseVersion: '0',
    });
    const call = (itemUlid: string, variante: string) =>
      sessionItemRoute(new Request('http://localhost/api/galerias/itens/x/y'), {
        params: Promise.resolve({ ulid: itemUlid, variante }),
      });

    expect((await call(s.item0.ulid, 'arquivo')).status).toBe(401);
    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [s.client] });
    await signIn(portal.id);
    expect((await call(s.item0.ulid, 'arquivo')).status).toBe(200);
    expect((await call(s.item1.ulid, 'arquivo')).status).toBe(404);

    const otherClient = await createClient();
    const stranger = await createUser({ role: RoleName.ClientAdmin, clients: [otherClient] });
    await signIn(stranger.id);
    expect((await call(s.item0.ulid, 'arquivo')).status).toBe(403);

    await signIn(s.owner.id);
    expect((await call(s.item1.ulid, 'arquivo')).status).toBe(200);
  });

  it('CSV, Lightroom e comprovante: só a agência; nada de token, PIN ou IP no CSV', async () => {
    const s = await scenario({ includedCount: null });
    await submitAll(s.access, [s.item1.ulid]);
    const ctx = await contextFor(s.owner);

    const csv = await getSelectionCsv(ctx, s.gallery.ulid);
    expect(csv.filename).toBe(`Escolha - Clínica Luz - ${s.gallery.title}.csv`);
    expect(csv.body.startsWith(CSV_BOM)).toBe(true);
    const lines = csv.body.slice(1).trim().split('\n');
    expect(lines[0]).toBe('Número;Arquivo;Escolhida;"Sugerida por";Liberada;"Pedidos de ajuste"');
    expect(lines[2]).toContain('IMG_0002.jpg;Sim');
    expect(csv.body).not.toContain(s.token);
    expect(csv.body).not.toContain(TEST_META.ip);

    await signIn(s.owner.id);
    const response = await selectionCsvRoute(new Request('http://localhost/x'), {
      params: Promise.resolve({ ulid: s.gallery.ulid }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/csv');
    expect(response.headers.get('cache-control')).toBe('no-store');

    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [s.client] });
    await expect(getSelectionCsv(await contextFor(portal), s.gallery.ulid)).rejects.toBeInstanceOf(
      ForbiddenError,
    );

    const lightroom = await getLightroomNames(ctx, s.gallery.ulid);
    expect(lightroom).toMatchObject({ text: 'IMG_0002', count: 1 });

    const receipt = await getGallerySubmission(ctx, s.gallery.ulid, 1);
    expect(receipt).toMatchObject({ round: 1, itemCount: 1, submittedByName: 'Dra. Bia Rocha' });
    expect(receipt.items).toEqual([
      { number: 2, filename: 'IMG_0002.jpg', itemUlid: s.item1.ulid },
    ]);
    await expect(getGallerySubmission(ctx, s.gallery.ulid, 2)).rejects.toMatchObject({
      status: 404,
    });
    // Quem decide no portal também vê o comprovante.
    await expect(
      getGallerySubmission(await contextFor(portal), s.gallery.ulid, 1),
    ).resolves.toMatchObject({
      round: 1,
    });
  });

  it('pedido de ajuste: a agência responde e marca como feito', async () => {
    const s = await scenario({ includedCount: null });
    const comment = await commentOnItem(s.access, {
      itemUlid: s.item0.ulid,
      body: 'Tirar a mancha',
    });
    const ctx = await contextFor(s.owner);
    await resolveGalleryComment(ctx, { commentUlid: comment.commentUlid, resolved: 'on' });
    const [resolved] = await getDb()
      .select()
      .from(galleryComments)
      .where(eq(galleryComments.ulid, comment.commentUlid));
    expect(resolved?.resolvedBy).toBe(s.owner.id);
    await resolveGalleryComment(ctx, { commentUlid: comment.commentUlid, resolved: '' });
    const reply = await replyToGalleryComment(ctx, { itemUlid: s.item0.ulid, body: 'Feito!' });
    const [saved] = await getDb()
      .select()
      .from(galleryComments)
      .where(eq(galleryComments.ulid, reply.commentUlid));
    expect(saved).toMatchObject({ userId: s.owner.id, body: 'Feito!' });
    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [s.client] });
    await expect(
      resolveGalleryComment(await contextFor(portal), {
        commentUlid: comment.commentUlid,
        resolved: 'on',
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
