import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as uploadRoute } from '@/app/api/midia/enviar/route';
import { hashToken } from '@/server/auth/tokens';
import { getDb } from '@/server/db/client';
import {
  activityLog,
  galleries,
  galleryEvents,
  galleryItems,
  galleryReviewers,
  gallerySelectionItems,
  mediaAssets,
  mediaFolders,
} from '@/server/db/schema';
import { getQueue, QueueName } from '@/server/jobs/queues';
import { decryptSecret } from '@/server/lib/crypto';
import { createGallery as createGalleryAction } from '@/server/modules/galleries/actions/create';
import {
  addItemsFromLibrary,
  removeGalleryItems,
  setItemHighlight,
} from '@/server/modules/galleries/actions/items';
import {
  closeGallery,
  deleteGallery,
  reactivateGallery,
} from '@/server/modules/galleries/actions/lifecycle';
import { revealGalleryPin, setGalleryPin } from '@/server/modules/galleries/actions/pin';
import { publishGallery } from '@/server/modules/galleries/actions/publish';
import {
  getReviewerLink,
  issueReviewerLink,
  removeGalleryReviewer,
  revokeReviewerLink,
  saveGalleryReviewer,
  unlockReviewerLink,
} from '@/server/modules/galleries/actions/reviewers';
import {
  saveGalleryWatermark,
  updateGallerySettings,
} from '@/server/modules/galleries/actions/settings';
import { proofJobId, proofPaths } from '@/server/modules/galleries/proofs';
import {
  getGalleryActivity,
  getGalleryAdmin,
  listGalleries,
} from '@/server/modules/galleries/queries';
import {
  GalleryItemKind,
  GalleryProofStatus,
  GalleryReviewerRole,
  GalleryStatus,
  RoleName,
} from '@/shared/enums';
import { GALLERY_MESSAGES, galleryProofHash } from '@/shared/rules/galleries';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createGallery,
  createGalleryItem,
  createGalleryReviewer,
  createGallerySubmission,
  createMediaAsset,
  createUser,
  type GalleryRow,
} from '../../helpers/factories';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { jpeg, setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

const storage = setupTemporaryStorage('rj-galerias-');

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
});

describe('galerias da agência', () => {
  useInlineMail();

  const DAY = 24 * 60 * 60 * 1000;

  /** `AAAA-MM-DDTHH:mm` em UTC (os clientes dos testes ficam em UTC). */
  function localIn(ms: number): string {
    return new Date(Date.now() + ms).toISOString().slice(0, 16);
  }

  function dayIn(days: number): string {
    return new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
  }

  async function setup(role: RoleName = RoleName.Gestor) {
    const client = await createClient({ timezone: 'UTC' });
    const user = await createUser({ role, clients: [client] });
    return { client, user, ctx: await contextFor(user) };
  }

  async function galleryRow(id: number) {
    const [row] = await getDb().select().from(galleries).where(eq(galleries.id, id));
    if (row === undefined) throw new Error('galeria sumiu');
    return row;
  }

  async function galleryJobs() {
    const jobs = await getQueue(QueueName.Galleries).getJobs(['waiting', 'delayed', 'prioritized']);
    return jobs.map((job) => ({
      id: job.id,
      data: job.data as { itemId: number; watermarkHash: string },
    }));
  }

  /** Foto da galeria com a prova pronta na marca atual. */
  async function readyItem(
    gallery: GalleryRow,
    attrs: Parameters<typeof createGalleryItem>[0] = {},
  ) {
    return createGalleryItem({
      gallery,
      proofStatus: GalleryProofStatus.Ready,
      proofWatermarkHash: gallery.watermarkHash,
      ...attrs,
    });
  }

  async function put(relative: string, content: Buffer): Promise<void> {
    const absolute = path.join(storage.root(), relative);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }

  async function exists(relative: string): Promise<boolean> {
    try {
      await stat(path.join(storage.root(), relative));
      return true;
    } catch {
      return false;
    }
  }

  describe('criar galeria (createGallery)', () => {
    it('rascunho com a pasta "Galerias › título", a marca padrão copiada com o hash e a auditoria created', async () => {
      const { client, user, ctx } = await setup();
      const result = await createGalleryAction(ctx, {
        clientUlid: client.ulid,
        title: 'Sessão consultório, dezembro',
        mode: 'selection',
        includedCount: '25',
        allowExtras: 'on',
        extraPrice: '40,00',
        dueLocal: localIn(7 * DAY),
        expiresOn: dayIn(90),
        message: 'Escolha as suas preferidas.',
      });
      expect(result.message).toBe(GALLERY_MESSAGES.created);
      const gallery = result.gallery;
      expect(gallery.status).toBe(GalleryStatus.Draft);
      expect(gallery.extraPriceCents).toBe(4000);
      expect(gallery.includedCount).toBe(25);
      expect(gallery.createdBy).toBe(user.id);
      expect(gallery.watermark.kind).toBe('text');
      expect(gallery.watermarkHash).toBe(galleryProofHash(gallery.watermark, false));
      expect(gallery.expiresAt?.toISOString()).toBe(`${dayIn(90)}T23:59:59.999Z`);

      const folders = await getDb()
        .select()
        .from(mediaFolders)
        .where(eq(mediaFolders.clientId, client.id));
      const root = folders.find((folder) => folder.parentId === null);
      const child = folders.find((folder) => folder.id === gallery.mediaFolderId);
      expect(root?.name).toBe('Galerias');
      expect(child?.name).toBe('Sessão consultório, dezembro');
      expect(child?.parentId).toBe(root?.id);

      const [audit] = await getDb()
        .select()
        .from(activityLog)
        .where(and(eq(activityLog.logName, 'Gallery'), eq(activityLog.subjectId, gallery.id)));
      expect(audit?.description).toBe('created');
      expect((audit?.properties as Record<string, unknown> | undefined)?.client_id).toBe(client.id);

      // Título repetido: a pasta ganha " (2)" e a pasta-mãe não duplica.
      const again = await createGalleryAction(ctx, {
        clientUlid: client.ulid,
        title: 'Sessão consultório, dezembro',
        mode: 'delivery',
      });
      const [second] = await getDb()
        .select()
        .from(mediaFolders)
        .where(eq(mediaFolders.id, again.gallery.mediaFolderId ?? 0));
      expect(second?.name).toBe('Sessão consultório, dezembro (2)');
      expect(second?.parentId).toBe(root?.id);
      expect(again.gallery.includedCount).toBeNull();
      expect(again.gallery.selectionDueAt).toBeNull();
    });

    it('datas no fuso do cliente: prazo no passado, validade antes do prazo e paciente sem validade → 422 por campo', async () => {
      const { client, ctx } = await setup();
      const base = { clientUlid: client.ulid, title: 'Sessão', mode: 'selection' as const };
      await expect(
        createGalleryAction(ctx, { ...base, dueLocal: localIn(-DAY) }),
      ).rejects.toMatchObject({
        status: 422,
        fieldErrors: { dueLocal: [GALLERY_MESSAGES.dueMustBeFuture] },
      });
      await expect(
        createGalleryAction(ctx, { ...base, dueLocal: localIn(10 * DAY), expiresOn: dayIn(5) }),
      ).rejects.toMatchObject({ fieldErrors: { expiresOn: [GALLERY_MESSAGES.expiresAfterDue] } });
      await expect(
        createGalleryAction(ctx, { ...base, containsPatients: 'on' }),
      ).rejects.toMatchObject({
        fieldErrors: { expiresOn: [GALLERY_MESSAGES.patientNeedsExpiry] },
      });
      await expect(
        createGalleryAction(ctx, { ...base, containsPatients: 'on', expiresOn: dayIn(120) }),
      ).rejects.toMatchObject({
        fieldErrors: { expiresOn: [GALLERY_MESSAGES.patientNeedsExpiry] },
      });
      await expect(
        createGalleryAction(ctx, { ...base, allowExtras: 'on', includedCount: '10' }),
      ).rejects.toMatchObject({
        fieldErrors: { extraPrice: [GALLERY_MESSAGES.extraPriceRequired] },
      });
      expect(await getDb().select().from(galleries)).toHaveLength(0);
    });

    it('criador cria; quem é do portal não; cliente arquivado é 404', async () => {
      const { client, ctx } = await setup(RoleName.Criador);
      await expect(
        createGalleryAction(ctx, {
          clientUlid: client.ulid,
          title: 'Do criador',
          mode: 'selection',
        }),
      ).resolves.toMatchObject({ message: GALLERY_MESSAGES.created });
      const portal = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
      await expect(
        createGalleryAction(await contextFor(portal), {
          clientUlid: client.ulid,
          title: 'Do portal',
          mode: 'selection',
        }),
      ).rejects.toMatchObject({ status: 403 });
      const archived = await createClient({ deletedAt: new Date() });
      const owner = await createUser({ role: RoleName.Owner });
      await expect(
        createGalleryAction(await contextFor(owner), {
          clientUlid: archived.ulid,
          title: 'Arquivado',
          mode: 'selection',
        }),
      ).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('configurações e marca d’água', () => {
    it('trava otimista: a versão velha dá 409 e nada muda; a certa soma lock_version e audita', async () => {
      const { client, ctx } = await setup();
      const gallery = await createGallery({ clientId: client.id, title: 'Antes' });
      const form = {
        galleryUlid: gallery.ulid,
        lockVersion: '0',
        title: 'Depois',
        mode: 'selection',
        includedCount: '25',
        allowExtras: 'on',
        extraPrice: '40,00',
        dueLocal: gallery.selectionDueAt?.toISOString().slice(0, 16) ?? '',
        expiresOn: gallery.expiresAt?.toISOString().slice(0, 10) ?? '',
      };
      const saved = await updateGallerySettings(ctx, form);
      expect(saved.gallery.title).toBe('Depois');
      expect(saved.gallery.lockVersion).toBe(1);
      await expect(updateGallerySettings(ctx, { ...form, title: 'De novo' })).rejects.toMatchObject(
        {
          status: 409,
          message: GALLERY_MESSAGES.staleForm,
        },
      );
      expect((await galleryRow(gallery.id)).title).toBe('Depois');
      const audits = await getDb()
        .select()
        .from(activityLog)
        .where(and(eq(activityLog.subjectId, gallery.id), eq(activityLog.description, 'updated')));
      expect(audits).toHaveLength(1);
    });

    it('pacote com a escolha enviada → 409; prazo novo zera os lembretes; criador não mexe no prazo da publicada', async () => {
      const { client, ctx } = await setup();
      const submitted = await createGallery({ clientId: client.id, state: 'submitted' });
      await expect(
        updateGallerySettings(ctx, {
          galleryUlid: submitted.ulid,
          lockVersion: '0',
          title: submitted.title,
          mode: 'selection',
          includedCount: '30',
          allowExtras: 'on',
          extraPrice: '40,00',
        }),
      ).rejects.toMatchObject({
        status: 409,
        message: GALLERY_MESSAGES.packageLocked(25, 4000),
      });

      const open = await createGallery({
        clientId: client.id,
        state: 'published',
        deadlineReminderStage: 2,
        deadlineHandledAt: new Date(),
      });
      const newDue = localIn(10 * DAY);
      const form = {
        galleryUlid: open.ulid,
        lockVersion: '0',
        title: open.title,
        mode: 'selection',
        includedCount: '25',
        allowExtras: 'on',
        extraPrice: '40,00',
        dueLocal: newDue,
        expiresOn: open.expiresAt?.toISOString().slice(0, 10) ?? '',
      };
      const criador = await createUser({ role: RoleName.Criador, clients: [client] });
      await expect(updateGallerySettings(await contextFor(criador), form)).rejects.toMatchObject({
        status: 403,
      });
      const saved = await updateGallerySettings(ctx, form);
      expect(saved.gallery.deadlineReminderStage).toBe(0);
      expect(saved.gallery.deadlineHandledAt).toBeNull();
      expect(saved.gallery.selectionDueAt?.toISOString().slice(0, 16)).toBe(newDue);
    });

    it('marca nova: hash novo e as provas da marca antiga voltam para a fila com a versão no id', async () => {
      const { client, ctx } = await setup();
      const gallery = await createGallery({ clientId: client.id });
      const item = await readyItem(gallery);
      const video = await createGalleryItem({ gallery, kind: GalleryItemKind.Video });
      await obliterateQueues([QueueName.Galleries]);
      const result = await saveGalleryWatermark(ctx, {
        galleryUlid: gallery.ulid,
        lockVersion: '0',
        watermark: { kind: 'text', text: 'PROVA', opacity: '0.3', size: 'lg' },
        watermarkOnGrid: 'on',
      });
      const hash = galleryProofHash(
        { kind: 'text', text: 'PROVA', opacity: 0.3, size: 'lg' },
        true,
      );
      expect(result.gallery.watermarkHash).toBe(hash);
      expect(result.gallery.watermarkOnGrid).toBe(true);
      expect(result.message).toBe(GALLERY_MESSAGES.watermarkSaved(1));
      const jobs = await galleryJobs();
      expect(jobs.map((job) => job.id)).toEqual([proofJobId(item.id, hash, 'v1')]);
      expect(jobs.some((job) => job.data.itemId === video.id)).toBe(false);
      await expect(
        saveGalleryWatermark(ctx, {
          galleryUlid: gallery.ulid,
          lockVersion: '1',
          watermark: { kind: 'logo', logoSha256: 'a'.repeat(64), opacity: '0.3', size: 'md' },
        }),
      ).rejects.toMatchObject({ status: 422 });
      await obliterateQueues([QueueName.Galleries]);
    });
  });

  describe('fotos da galeria', () => {
    it('da biblioteca: entram em ordem natural, a repetida é contada, as provas vão para a fila', async () => {
      const { client, ctx } = await setup();
      const gallery = await createGallery({ clientId: client.id });
      const second = await createMediaAsset({ clientId: client.id, filename: 'IMG_10.jpg' });
      const first = await createMediaAsset({ clientId: client.id, filename: 'IMG_2.jpg' });
      await obliterateQueues([QueueName.Galleries]);
      const result = await addItemsFromLibrary(ctx, {
        galleryUlid: gallery.ulid,
        assetUlids: [second.ulid, first.ulid],
      });
      expect(result).toMatchObject({ added: 2, already: 0 });
      const items = await getDb()
        .select()
        .from(galleryItems)
        .where(eq(galleryItems.galleryId, gallery.id))
        .orderBy(galleryItems.position);
      expect(items.map((item) => item.originalFilename)).toEqual(['IMG_2.jpg', 'IMG_10.jpg']);
      expect(items.every((item) => item.proofStatus === GalleryProofStatus.Pending)).toBe(true);
      expect(items.map((item) => item.filenameStem)).toEqual(['img_2', 'img_10']);
      expect((await galleryJobs()).map((job) => job.data.itemId).sort()).toEqual(
        items.map((item) => item.id).sort(),
      );

      const again = await addItemsFromLibrary(ctx, {
        galleryUlid: gallery.ulid,
        assetUlids: [first.ulid],
      });
      expect(again.message).toBe(GALLERY_MESSAGES.itemsAdded(0, 1));
      await obliterateQueues([QueueName.Galleries]);
    });

    it('mídia de outro cliente ou excluída → 404 sem gravar; escolha enviada → 409', async () => {
      const { client, ctx } = await setup();
      const gallery = await createGallery({ clientId: client.id });
      const mine = await createMediaAsset({ clientId: client.id });
      const foreign = await createMediaAsset();
      const deleted = await createMediaAsset({ clientId: client.id, deletedAt: new Date() });
      for (const intruder of [foreign, deleted]) {
        await expect(
          addItemsFromLibrary(ctx, {
            galleryUlid: gallery.ulid,
            assetUlids: [mine.ulid, intruder.ulid],
          }),
        ).rejects.toMatchObject({ status: 404, message: GALLERY_MESSAGES.libraryItemsGone });
      }
      expect(await getDb().select().from(galleryItems)).toHaveLength(0);
      const submitted = await createGallery({ clientId: client.id, state: 'submitted' });
      await expect(
        addItemsFromLibrary(ctx, { galleryUlid: submitted.ulid, assetUlids: [mine.ulid] }),
      ).rejects.toMatchObject({ status: 409, message: GALLERY_MESSAGES.addLockedSubmitted });
    });

    it('tirar da galeria leva o ♥ junto, soma selection_version e apaga a prova do disco; a mídia fica', async () => {
      const { client, ctx } = await setup();
      const gallery = await createGallery({ clientId: client.id, state: 'published' });
      const paths = proofPaths(client.id, gallery.ulid, 'X', gallery.watermarkHash);
      const item = await readyItem(gallery, { proofPath: paths.proof, gridPath: paths.grid });
      await put(paths.proof, Buffer.from('prova'));
      await put(paths.grid, Buffer.from('grade'));
      await getDb()
        .insert(gallerySelectionItems)
        .values({ clientId: client.id, galleryId: gallery.id, itemId: item.id });
      const result = await removeGalleryItems(ctx, {
        galleryUlid: gallery.ulid,
        itemUlids: [item.ulid],
      });
      expect(result.message).toBe(GALLERY_MESSAGES.itemsRemoved(1));
      expect(await getDb().select().from(gallerySelectionItems)).toHaveLength(0);
      expect((await galleryRow(gallery.id)).selectionVersion).toBe(1);
      expect(await exists(paths.proof)).toBe(false);
      expect(await exists(paths.grid)).toBe(false);
      const [asset] = await getDb()
        .select()
        .from(mediaAssets)
        .where(eq(mediaAssets.id, item.mediaAssetId));
      expect(asset?.deletedAt).toBeNull();

      const submitted = await createGallery({ clientId: client.id, state: 'submitted' });
      const kept = await readyItem(submitted);
      await expect(
        removeGalleryItems(ctx, { galleryUlid: submitted.ulid, itemUlids: [kept.ulid] }),
      ).rejects.toMatchObject({ status: 409, message: GALLERY_MESSAGES.removeLockedSubmitted });
      const other = await readyItem(await createGallery({ clientId: client.id }));
      await expect(
        removeGalleryItems(ctx, { galleryUlid: gallery.ulid, itemUlids: [other.ulid] }),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('destaque liga e desliga', async () => {
      const { client, ctx } = await setup(RoleName.Criador);
      const item = await readyItem(await createGallery({ clientId: client.id }));
      const on = await setItemHighlight(ctx, { itemUlid: item.ulid, highlighted: 'on' });
      expect(on.item.highlighted).toBe(true);
      expect(on.message).toBe(GALLERY_MESSAGES.itemHighlighted(true));
      const off = await setItemHighlight(ctx, { itemUlid: item.ulid });
      expect(off.item.highlighted).toBe(false);
    });
  });

  describe('envio com ?galeria= (POST /api/midia/enviar)', () => {
    async function upload(
      params: Record<string, string>,
      content: Buffer,
      filename = 'IMG_0042.jpg',
    ) {
      const response = await uploadRoute(
        new Request(`http://localhost:3000/api/midia/enviar?${new URLSearchParams(params)}`, {
          method: 'POST',
          headers: {
            origin: 'http://localhost:3000',
            'x-filename': encodeURIComponent(filename),
            'content-type': 'application/octet-stream',
          },
          body: Uint8Array.from(content),
          duplex: 'half',
        } as RequestInit),
      );
      return {
        status: response.status,
        json: (await response.json()) as { ok: boolean; message: string; data?: { ulid: string } },
      };
    }

    it('a foto vai para a biblioteca e entra na galeria com a prova na fila; o mesmo arquivo de novo avisa que já estava', async () => {
      const { client, user } = await setup(RoleName.Criador);
      const gallery = await createGallery({ clientId: client.id });
      await signIn(user.id);
      await obliterateQueues([QueueName.Galleries]);
      const photo = await jpeg(640, 480);
      const first = await upload({ cliente: client.ulid, galeria: gallery.ulid }, photo);
      expect(first.status).toBe(200);
      expect(first.json.message).toBe(GALLERY_MESSAGES.itemsAdded(1, 0));
      const [item] = await getDb()
        .select()
        .from(galleryItems)
        .where(eq(galleryItems.galleryId, gallery.id));
      expect(item?.originalFilename).toBe('IMG_0042.jpg');
      expect((await galleryJobs()).map((job) => job.id)).toEqual([
        proofJobId(item?.id ?? 0, gallery.watermarkHash),
      ]);

      const other = await createGallery({ clientId: client.id });
      const again = await upload({ cliente: client.ulid, galeria: other.ulid }, photo, 'copia.jpg');
      expect(again.json.message).toBe(GALLERY_MESSAGES.alreadyInLibrary('copia.jpg'));
      expect(await getDb().select().from(mediaAssets)).toHaveLength(1);
      await obliterateQueues([QueueName.Galleries]);
    });

    it('galeria com a escolha enviada: a foto fica na biblioteca e a resposta é 409 com o motivo', async () => {
      const { client, user } = await setup();
      const gallery = await createGallery({ clientId: client.id, state: 'submitted' });
      await signIn(user.id);
      const result = await upload(
        { cliente: client.ulid, galeria: gallery.ulid },
        await jpeg(320, 240),
      );
      expect(result.status).toBe(409);
      expect(result.json.message).toBe(GALLERY_MESSAGES.notAttachedSubmitted);
      expect(await getDb().select().from(mediaAssets)).toHaveLength(1);
      expect(await getDb().select().from(galleryItems)).toHaveLength(0);
    });

    it('galeria fora do alcance → 403; de outro cliente que a pessoa alcança → 404; nos dois, nada gravado', async () => {
      const { client, user } = await setup();
      const foreign = await createGallery();
      await signIn(user.id);
      const denied = await upload(
        { cliente: client.ulid, galeria: foreign.ulid },
        await jpeg(320, 240),
      );
      expect(denied.status).toBe(403);
      const owner = await createUser({ role: RoleName.Owner });
      await signIn(owner.id);
      const mismatch = await upload(
        { cliente: client.ulid, galeria: foreign.ulid },
        await jpeg(330, 240),
      );
      expect(mismatch.status).toBe(404);
      expect(mismatch.json.message).toBe(GALLERY_MESSAGES.galleryNotFound);
      expect(await getDb().select().from(mediaAssets)).toHaveLength(0);
    });

    it('papel=final pareia a editada pelo nome e marca o .zip antigo como velho na foto liberada', async () => {
      const { client, user } = await setup();
      const gallery = await createGallery({ clientId: client.id, state: 'delivered' });
      const original = await createMediaAsset({
        clientId: client.id,
        filename: 'IMG_0042.CR3.jpg',
      });
      const item = await readyItem(gallery, {
        mediaAsset: original,
        originalFilename: 'IMG_0042.jpg',
        releasedAt: new Date(),
      });
      await signIn(user.id);
      const result = await upload(
        { cliente: client.ulid, galeria: gallery.ulid, papel: 'final' },
        await jpeg(800, 600),
        'IMG_0042-editada.jpg',
      );
      expect(result.status).toBe(200);
      expect(result.json.message).toBe(GALLERY_MESSAGES.finalMatched('IMG_0042-editada.jpg'));
      const [row] = await getDb().select().from(galleryItems).where(eq(galleryItems.id, item.id));
      expect(row?.finalMediaAssetId).not.toBeNull();
      expect((await galleryRow(gallery.id)).releaseVersion).toBe(2);
      const none = await upload(
        { cliente: client.ulid, galeria: gallery.ulid, papel: 'final' },
        await jpeg(810, 600),
        'OUTRA.jpg',
      );
      expect(none.json.message).toBe(GALLERY_MESSAGES.finalNoMatch('OUTRA.jpg'));
    });
  });

  describe('pessoas, links e PIN', () => {
    it('no rascunho a pessoa entra sem link; publicada, ganha link com hash e cópia cifrada', async () => {
      const { client, ctx } = await setup();
      const draft = await createGallery({ clientId: client.id });
      const saved = await saveGalleryReviewer(ctx, {
        galleryUlid: draft.ulid,
        name: 'Dra. Ana',
        email: 'Ana@Clinica.test',
        phone: '(81) 99999-0000',
        role: GalleryReviewerRole.Decider,
      });
      expect(saved.url).toBeNull();
      expect(saved.reviewer.email).toBe('ana@clinica.test');
      expect(saved.reviewer.phone).toBe('81999990000');
      expect(saved.reviewer.tokenHash).toBeNull();
      expect(saved.message).toBe(GALLERY_MESSAGES.reviewerSaved('Dra. Ana'));

      const open = await createGallery({ clientId: client.id, state: 'published' });
      const live = await saveGalleryReviewer(ctx, {
        galleryUlid: open.ulid,
        name: 'Júlia',
        email: 'julia@clinica.test',
        role: GalleryReviewerRole.Reviewer,
      });
      expect(live.url).toMatch(/\/galeria\/[A-Za-z0-9]{64}$/);
      const token = live.url?.split('/').pop() ?? '';
      expect(live.reviewer.tokenHash).toBe(hashToken(token));
      expect(decryptSecret(live.reviewer.tokenEncrypted ?? '')).toBe(token);
      expect(await getReviewerLink(ctx, live.reviewer.ulid)).toBe(live.url);

      await expect(
        saveGalleryReviewer(ctx, {
          galleryUlid: open.ulid,
          name: 'Outra Júlia',
          email: 'JULIA@clinica.test',
          role: GalleryReviewerRole.Reviewer,
        }),
      ).rejects.toMatchObject({ status: 409, message: GALLERY_MESSAGES.reviewerEmailTaken });
    });

    it('gerar link novo troca o token, soma link_version, desbloqueia e manda o convite; desativar e desbloquear', async () => {
      const { client, ctx } = await setup();
      const gallery = await createGallery({ clientId: client.id, state: 'published' });
      const { reviewer, token } = await createGalleryReviewer({
        gallery,
        email: 'ana@clinica.test',
        name: 'Dra. Ana',
        lockedAt: new Date(),
        pinFailures: 10,
      });
      const issued = await issueReviewerLink(ctx, { reviewerUlid: reviewer.ulid, sendEmail: 'on' });
      expect(issued.emailed).toBe(true);
      expect(issued.message).toBe(GALLERY_MESSAGES.linkIssuedEmailed('ana@clinica.test'));
      const [row] = await getDb()
        .select()
        .from(galleryReviewers)
        .where(eq(galleryReviewers.id, reviewer.id));
      expect(row?.tokenHash).not.toBe(hashToken(token ?? ''));
      expect(row?.linkVersion).toBe(reviewer.linkVersion + 1);
      expect(row?.lockedAt).toBeNull();
      expect(row?.pinFailures).toBe(0);
      const [mail] = mailsTo('ana@clinica.test');
      expect(mail?.subject).toContain('Suas fotos estão prontas para escolher');
      expect(mail?.text).toContain(issued.url);

      await revokeReviewerLink(ctx, { reviewerUlid: reviewer.ulid });
      const [revoked] = await getDb()
        .select()
        .from(galleryReviewers)
        .where(eq(galleryReviewers.id, reviewer.id));
      expect(revoked?.linkRevokedAt).not.toBeNull();
      expect(await getReviewerLink(ctx, reviewer.ulid)).toBeNull();
      await getDb()
        .update(galleryReviewers)
        .set({ lockedAt: new Date(), pinFailures: 10 })
        .where(eq(galleryReviewers.id, reviewer.id));
      await unlockReviewerLink(ctx, { reviewerUlid: reviewer.ulid });
      const [unlocked] = await getDb()
        .select()
        .from(galleryReviewers)
        .where(eq(galleryReviewers.id, reviewer.id));
      expect(unlocked).toMatchObject({ lockedAt: null, pinFailures: 0 });

      const events = await getDb()
        .select()
        .from(galleryEvents)
        .where(eq(galleryEvents.galleryId, gallery.id));
      expect(events.map((event) => event.kind).sort()).toEqual(['link_issued', 'link_revoked']);
      // Nenhum token (nem o cifrado) na auditoria ou na trilha.
      const logs =
        JSON.stringify(await getDb().select().from(activityLog)) + JSON.stringify(events);
      expect(logs).not.toContain(issued.url.split('/').pop());
      expect(logs).not.toContain(row?.tokenEncrypted ?? '-');
    });

    it('link no rascunho → 409; pessoa do portal não tem link; criador não mexe em pessoas', async () => {
      const { client, ctx } = await setup();
      const draft = await createGallery({ clientId: client.id });
      const { reviewer } = await createGalleryReviewer({ gallery: draft, token: null });
      await expect(issueReviewerLink(ctx, { reviewerUlid: reviewer.ulid })).rejects.toMatchObject({
        status: 409,
        message: GALLERY_MESSAGES.linkNeedsPublished,
      });
      const open = await createGallery({ clientId: client.id, state: 'published' });
      const portalUser = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
      const { reviewer: portal } = await createGalleryReviewer({
        gallery: open,
        token: null,
        userId: portalUser.id,
      });
      await expect(issueReviewerLink(ctx, { reviewerUlid: portal.ulid })).rejects.toMatchObject({
        status: 409,
        message: GALLERY_MESSAGES.portalReviewerNoLink,
      });
      const criador = await createUser({ role: RoleName.Criador, clients: [client] });
      await expect(
        saveGalleryReviewer(await contextFor(criador), {
          galleryUlid: open.ulid,
          name: 'X',
          role: GalleryReviewerRole.Decider,
        }),
      ).rejects.toMatchObject({ status: 403 });
    });

    it('a única pessoa que decide não sai da galeria publicada; com um aprovador no portal, sai', async () => {
      const { client, ctx } = await setup();
      const gallery = await createGallery({ clientId: client.id, state: 'published' });
      const { reviewer } = await createGalleryReviewer({
        gallery,
        role: GalleryReviewerRole.Decider,
      });
      await expect(
        removeGalleryReviewer(ctx, { reviewerUlid: reviewer.ulid }),
      ).rejects.toMatchObject({
        status: 409,
        message: GALLERY_MESSAGES.lastDecider,
      });
      await createUser({ role: RoleName.ClientAdmin, clients: [client] });
      const removed = await removeGalleryReviewer(ctx, { reviewerUlid: reviewer.ulid });
      expect(removed.message).toBe(GALLERY_MESSAGES.reviewerRemoved(reviewer.name));
      expect(await getDb().select().from(galleryReviewers)).toHaveLength(0);
    });

    it('PIN: 6 números cifrados, pin_version sobe, falhas zeram; Ver PIN auditado sem o valor; paciente não fica sem PIN', async () => {
      const { client, ctx } = await setup();
      const gallery = await createGallery({ clientId: client.id, state: 'published' });
      const { reviewer } = await createGalleryReviewer({ gallery, pinFailures: 4 });
      const result = await setGalleryPin(ctx, { galleryUlid: gallery.ulid, enabled: 'on' });
      expect(result.pin).toMatch(/^\d{6}$/);
      expect(result.message).toBe(GALLERY_MESSAGES.pinShown(result.pin ?? ''));
      const row = await galleryRow(gallery.id);
      expect(decryptSecret(row.pinEncrypted ?? '')).toBe(result.pin);
      expect(row.pinVersion).toBe(1);
      const [person] = await getDb()
        .select()
        .from(galleryReviewers)
        .where(eq(galleryReviewers.id, reviewer.id));
      expect(person?.pinFailures).toBe(0);
      const revealed = await revealGalleryPin(ctx, { galleryUlid: gallery.ulid });
      expect(revealed.pin).toBe(result.pin);
      const audit = await getDb()
        .select()
        .from(activityLog)
        .where(eq(activityLog.subjectId, gallery.id));
      expect(audit.map((entry) => entry.description).sort()).toEqual([
        'pin_changed',
        'pin_revealed',
      ]);
      expect(JSON.stringify(audit)).not.toContain(result.pin);

      const off = await setGalleryPin(ctx, { galleryUlid: gallery.ulid });
      expect(off).toMatchObject({ pin: null, message: GALLERY_MESSAGES.pinDisabled });
      await expect(revealGalleryPin(ctx, { galleryUlid: gallery.ulid })).rejects.toMatchObject({
        status: 409,
      });
      const patients = await createGallery({ clientId: client.id, containsPatients: true });
      await expect(setGalleryPin(ctx, { galleryUlid: patients.ulid })).rejects.toMatchObject({
        status: 422,
        fieldErrors: { enabled: [GALLERY_MESSAGES.patientNeedsPin] },
      });
    });
  });

  describe('publicar (publishGallery)', () => {
    it('conferências na ordem: fotos, prévias, quem decide, paciente com PIN', async () => {
      const { client, ctx } = await setup();
      const gallery = await createGallery({ clientId: client.id, containsPatients: true });
      const publish = () => publishGallery(ctx, { galleryUlid: gallery.ulid });
      await expect(publish()).rejects.toMatchObject({
        status: 422,
        message: GALLERY_MESSAGES.publishNeedsItems,
      });
      const pending = await createGalleryItem({ gallery, proofStatus: GalleryProofStatus.Pending });
      await expect(publish()).rejects.toMatchObject({
        message: GALLERY_MESSAGES.publishProofsPending(1),
      });
      await getDb()
        .update(galleryItems)
        .set({ proofStatus: GalleryProofStatus.Failed })
        .where(eq(galleryItems.id, pending.id));
      await expect(publish()).rejects.toMatchObject({
        message: GALLERY_MESSAGES.publishProofsFailed(1),
      });
      await getDb()
        .update(galleryItems)
        .set({ proofStatus: GalleryProofStatus.Ready, proofWatermarkHash: gallery.watermarkHash })
        .where(eq(galleryItems.id, pending.id));
      await expect(publish()).rejects.toMatchObject({
        message: GALLERY_MESSAGES.publishNeedsDecider,
      });
      await createGalleryReviewer({ gallery, token: null, role: GalleryReviewerRole.Decider });
      await expect(publish()).rejects.toMatchObject({
        message: GALLERY_MESSAGES.publishPatientNeedsPinAndExpiry,
      });
      expect((await galleryRow(gallery.id)).status).toBe(GalleryStatus.Draft);
    });

    it('publica: "Aguardando escolha", links para quem não tinha, convite por e-mail sem o PIN, trilha e auditoria', async () => {
      const { client, ctx } = await setup();
      const gallery = await createGallery({ clientId: client.id });
      await readyItem(gallery);
      await setGalleryPin(ctx, { galleryUlid: gallery.ulid, enabled: 'on' });
      const pin = decryptSecret((await galleryRow(gallery.id)).pinEncrypted ?? '');
      const { reviewer } = await createGalleryReviewer({
        gallery,
        token: null,
        email: 'ana@clinica.test',
        name: 'Dra. Ana',
        role: GalleryReviewerRole.Decider,
      });
      const result = await publishGallery(ctx, { galleryUlid: gallery.ulid, notifyByEmail: 'on' });
      expect(result.message).toBe(GALLERY_MESSAGES.published);
      expect(result.gallery.status).toBe(GalleryStatus.Open);
      expect(result.gallery.publishedAt).not.toBeNull();
      const [row] = await getDb()
        .select()
        .from(galleryReviewers)
        .where(eq(galleryReviewers.id, reviewer.id));
      expect(row?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      const [mail] = mailsTo('ana@clinica.test');
      expect(mail?.text).toContain('/galeria/');
      expect(mail?.text).not.toContain(pin);
      expect(mail?.html).not.toContain(pin);
      const token = decryptSecret(row?.tokenEncrypted ?? '');
      expect(mail?.text).toContain(token);
      const kinds = (
        await getDb().select().from(galleryEvents).where(eq(galleryEvents.galleryId, gallery.id))
      ).map((event) => event.kind);
      expect(kinds.sort()).toEqual(['link_issued', 'published']);
      const audit = await getDb()
        .select()
        .from(activityLog)
        .where(eq(activityLog.subjectId, gallery.id));
      expect(audit.map((entry) => entry.description)).toEqual(
        expect.arrayContaining(['published', 'updated']),
      );
      await expect(publishGallery(ctx, { galleryUlid: gallery.ulid })).rejects.toMatchObject({
        status: 409,
        message: GALLERY_MESSAGES.alreadyPublished,
      });
    });

    it('modo "Só entrega": publicar já entrega, libera todas as fotos e soma release_version', async () => {
      const { client, ctx, user } = await setup();
      const gallery = await createGallery({
        clientId: client.id,
        mode: 'delivery',
        includedCount: null,
        selectionDueAt: null,
      });
      const item = await readyItem(gallery);
      await createUser({ role: RoleName.ClientAdmin, clients: [client] });
      const result = await publishGallery(ctx, { galleryUlid: gallery.ulid });
      expect(result.gallery.status).toBe(GalleryStatus.Delivered);
      expect(result.gallery.releaseVersion).toBe(1);
      const [row] = await getDb().select().from(galleryItems).where(eq(galleryItems.id, item.id));
      expect(row?.releasedAt).not.toBeNull();
      expect(row?.releasedBy).toBe(user.id);
    });
  });

  describe('encerrar, reativar e excluir', () => {
    it('encerrar guarda a situação; reativar volta para ela e pede validade nova quando a antiga venceu', async () => {
      const { client, ctx } = await setup();
      const gallery = await createGallery({ clientId: client.id, state: 'submitted' });
      const closed = await closeGallery(ctx, { galleryUlid: gallery.ulid });
      expect(closed.gallery).toMatchObject({
        status: GalleryStatus.Closed,
        statusBeforeClose: GalleryStatus.Submitted,
        closedReason: 'agency',
      });
      await getDb()
        .update(galleries)
        .set({ expiresAt: new Date(Date.now() - DAY) })
        .where(eq(galleries.id, gallery.id));
      await expect(reactivateGallery(ctx, { galleryUlid: gallery.ulid })).rejects.toMatchObject({
        status: 422,
        fieldErrors: { expiresOn: [GALLERY_MESSAGES.reactivateNeedsExpiry] },
      });
      const purged = await createGalleryItem({
        gallery,
        proofStatus: GalleryProofStatus.Pending,
        proofWatermarkHash: null,
      });
      await obliterateQueues([QueueName.Galleries]);
      const back = await reactivateGallery(ctx, {
        galleryUlid: gallery.ulid,
        expiresOn: dayIn(30),
      });
      expect(back.gallery).toMatchObject({
        status: GalleryStatus.Submitted,
        statusBeforeClose: null,
        closedAt: null,
        expiryNoticeStage: 0,
      });
      expect((await galleryJobs()).map((job) => job.data.itemId)).toEqual([purged.id]);
      await obliterateQueues([QueueName.Galleries]);
      const draft = await createGallery({ clientId: client.id });
      await expect(closeGallery(ctx, { galleryUlid: draft.ulid })).rejects.toMatchObject({
        status: 409,
      });
    });

    it('excluir: só rascunho ou encerrada, com o título digitado; leva a pasta das provas, a mídia fica', async () => {
      const { client, ctx } = await setup();
      const open = await createGallery({
        clientId: client.id,
        state: 'published',
        title: 'Sessão A',
      });
      await expect(
        deleteGallery(ctx, { galleryUlid: open.ulid, confirmTitle: 'Sessão A' }),
      ).rejects.toMatchObject({ status: 409, message: GALLERY_MESSAGES.deleteNeedsClosed });
      const closed = await createGallery({
        clientId: client.id,
        state: 'closed',
        title: 'Sessão B',
      });
      const item = await readyItem(closed);
      // O comprovante (imutável para UPDATE) sai junto na cascata.
      await createGallerySubmission({ gallery: closed, items: [item] });
      const paths = proofPaths(client.id, closed.ulid, item.ulid, closed.watermarkHash);
      await put(paths.proof, Buffer.from('prova'));
      await expect(
        deleteGallery(ctx, { galleryUlid: closed.ulid, confirmTitle: 'Sessão C' }),
      ).rejects.toMatchObject({
        status: 422,
        fieldErrors: { confirmTitle: [GALLERY_MESSAGES.deleteConfirmTitle] },
      });
      const result = await deleteGallery(ctx, {
        galleryUlid: closed.ulid,
        confirmTitle: ' sessão b ',
      });
      expect(result.message).toBe(GALLERY_MESSAGES.deleted('Sessão B'));
      expect(
        await getDb().select().from(galleries).where(eq(galleries.id, closed.id)),
      ).toHaveLength(0);
      expect(
        await getDb().select().from(galleryItems).where(eq(galleryItems.id, item.id)),
      ).toHaveLength(0);
      expect(await exists(`clients/${client.id}/galerias/${closed.ulid}`)).toBe(false);
      const [asset] = await getDb()
        .select()
        .from(mediaAssets)
        .where(eq(mediaAssets.id, item.mediaAssetId));
      expect(asset?.deletedAt).toBeNull();
      const [audit] = await getDb()
        .select()
        .from(activityLog)
        .where(and(eq(activityLog.subjectId, closed.id), eq(activityLog.description, 'deleted')));
      expect((audit?.properties as Record<string, unknown> | undefined)?.client_id).toBe(client.id);
      const criador = await createUser({ role: RoleName.Criador, clients: [client] });
      const draft = await createGallery({ clientId: client.id, title: 'Rascunho' });
      await expect(
        deleteGallery(await contextFor(criador), {
          galleryUlid: draft.ulid,
          confirmTitle: 'Rascunho',
        }),
      ).rejects.toMatchObject({ status: 403 });
    });
  });

  describe('consultas da agência', () => {
    it('lista com contagens, detalhe sem token nem PIN, atividade com resumo por pessoa', async () => {
      const { client, ctx } = await setup();
      const gallery = await createGallery({
        clientId: client.id,
        state: 'published',
        title: 'Lista',
      });
      const item = await readyItem(gallery);
      await getDb()
        .insert(gallerySelectionItems)
        .values({ clientId: client.id, galleryId: gallery.id, itemId: item.id });
      await setGalleryPin(ctx, { galleryUlid: gallery.ulid, enabled: 'on' });
      const { reviewer, token } = await createGalleryReviewer({ gallery, name: 'Dra. Ana' });
      await createGallery({ title: 'De outro cliente' });

      const list = await listGalleries(ctx);
      expect(list.rows.map((row) => row.title)).toEqual(['Lista']);
      expect(list.rows[0]).toMatchObject({
        itemCount: 1,
        selectedCount: 1,
        statusLabel: 'Aguardando escolha',
      });

      const admin = await getGalleryAdmin(ctx, gallery.ulid);
      expect(admin.gallery.hasPin).toBe(true);
      expect(admin.reviewers).toEqual([
        expect.objectContaining({ ulid: reviewer.ulid, linkState: 'active', name: 'Dra. Ana' }),
      ]);
      expect(admin.can).toEqual({
        manage: true,
        share: true,
        deliver: true,
        delete: true,
        purge: false,
      });
      const serialized = JSON.stringify(admin);
      expect(serialized).not.toContain(token ?? '-');
      expect(serialized).not.toContain('tokenHash');
      expect(serialized).not.toContain('pinEncrypted');
      expect(serialized).not.toMatch(/"id":/);

      const activity = await getGalleryActivity(ctx, gallery.ulid);
      expect(activity.selectedCount).toBe(1);
      expect(activity.people).toEqual([expect.objectContaining({ name: 'Dra. Ana', comments: 0 })]);
      const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
      await expect(getGalleryAdmin(await contextFor(viewer), gallery.ulid)).rejects.toMatchObject({
        status: 403,
      });
      await expect(listGalleries(await contextFor(viewer))).rejects.toMatchObject({ status: 403 });
    });
  });
});
