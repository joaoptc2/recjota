import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestContext } from '@/server/authz/context';
import { getDb } from '@/server/db/client';
import { galleries, galleryItems, galleryReviewers } from '@/server/db/schema';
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
import {
  getGalleryActivity,
  getGalleryAdmin,
  listClientGalleries,
  listGalleries,
} from '@/server/modules/galleries/queries';
import { GalleryReviewerRole, RoleName } from '@/shared/enums';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { contextFor } from '../../helpers/auth';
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
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
});

/** Cada caso de uso da agência que recebe a galeria por ULID. */
function galleryActions(gallery: GalleryRow) {
  const ulid = gallery.ulid;
  return {
    updateGallerySettings: (ctx: RequestContext) =>
      updateGallerySettings(ctx, {
        galleryUlid: ulid,
        lockVersion: '0',
        title: 'X',
        mode: 'selection',
      }),
    saveGalleryWatermark: (ctx: RequestContext) =>
      saveGalleryWatermark(ctx, {
        galleryUlid: ulid,
        lockVersion: '0',
        watermark: { kind: 'text', text: 'PROVA', opacity: '0.25', size: 'md' },
      }),
    addItemsFromLibrary: (ctx: RequestContext) =>
      addItemsFromLibrary(ctx, { galleryUlid: ulid, assetUlids: ['01JD0000000000000000000000'] }),
    removeGalleryItems: (ctx: RequestContext) =>
      removeGalleryItems(ctx, { galleryUlid: ulid, itemUlids: ['01JD0000000000000000000000'] }),
    saveGalleryReviewer: (ctx: RequestContext) =>
      saveGalleryReviewer(ctx, { galleryUlid: ulid, name: 'X', role: GalleryReviewerRole.Decider }),
    setGalleryPin: (ctx: RequestContext) =>
      setGalleryPin(ctx, { galleryUlid: ulid, enabled: 'on' }),
    revealGalleryPin: (ctx: RequestContext) => revealGalleryPin(ctx, { galleryUlid: ulid }),
    publishGallery: (ctx: RequestContext) => publishGallery(ctx, { galleryUlid: ulid }),
    closeGallery: (ctx: RequestContext) => closeGallery(ctx, { galleryUlid: ulid }),
    reactivateGallery: (ctx: RequestContext) => reactivateGallery(ctx, { galleryUlid: ulid }),
    deleteGallery: (ctx: RequestContext) =>
      deleteGallery(ctx, { galleryUlid: ulid, confirmTitle: gallery.title }),
    getGalleryAdmin: (ctx: RequestContext) => getGalleryAdmin(ctx, ulid),
    getGalleryActivity: (ctx: RequestContext) => getGalleryActivity(ctx, ulid),
  };
}

function reviewerActions(reviewerUlid: string) {
  return {
    issueReviewerLink: (ctx: RequestContext) => issueReviewerLink(ctx, { reviewerUlid }),
    revokeReviewerLink: (ctx: RequestContext) => revokeReviewerLink(ctx, { reviewerUlid }),
    unlockReviewerLink: (ctx: RequestContext) => unlockReviewerLink(ctx, { reviewerUlid }),
    removeGalleryReviewer: (ctx: RequestContext) => removeGalleryReviewer(ctx, { reviewerUlid }),
    getReviewerLink: (ctx: RequestContext) => getReviewerLink(ctx, reviewerUlid),
  };
}

describe('galerias: isolamento entre clientes', () => {
  it('gestor de outro cliente recebe 403 em todos os casos de uso e nada muda', async () => {
    const mine = await createClient();
    const theirs = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [mine] });
    const ctx = await contextFor(gestor);
    const gallery = await createGallery({
      clientId: theirs.id,
      state: 'published',
      title: 'Alheia',
    });
    const item = await createGalleryItem({ gallery });
    const { reviewer } = await createGalleryReviewer({ gallery });

    for (const [name, action] of Object.entries(galleryActions(gallery))) {
      await expect(action(ctx), name).rejects.toMatchObject({ status: 403 });
    }
    for (const [name, action] of Object.entries(reviewerActions(reviewer.ulid))) {
      await expect(action(ctx), name).rejects.toMatchObject({ status: 403 });
    }
    await expect(
      setItemHighlight(ctx, { itemUlid: item.ulid, highlighted: 'on' }),
    ).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      createGalleryAction(ctx, { clientUlid: theirs.ulid, title: 'Intrusa', mode: 'selection' }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(listClientGalleries(ctx, theirs.ulid)).rejects.toMatchObject({ status: 403 });
    expect((await listGalleries(ctx)).rows).toEqual([]);

    const [row] = await getDb().select().from(galleries).where(eq(galleries.id, gallery.id));
    expect(row).toMatchObject({ title: 'Alheia', pinEncrypted: null, lockVersion: 0 });
    const [person] = await getDb()
      .select()
      .from(galleryReviewers)
      .where(eq(galleryReviewers.id, reviewer.id));
    expect(person?.tokenHash).toBe(reviewer.tokenHash);
  });

  it('quem é do portal (mesmo do próprio cliente) não usa nenhum caso de uso da agência', async () => {
    const client = await createClient();
    const gallery = await createGallery({ clientId: client.id, state: 'published' });
    const { reviewer } = await createGalleryReviewer({ gallery });
    for (const role of [RoleName.ClientAdmin, RoleName.ClientViewer]) {
      const ctx = await contextFor(await createUser({ role, clients: [client] }));
      for (const [name, action] of Object.entries(galleryActions(gallery))) {
        await expect(action(ctx), `${role} ${name}`).rejects.toMatchObject({ status: 403 });
      }
      for (const [name, action] of Object.entries(reviewerActions(reviewer.ulid))) {
        await expect(action(ctx), `${role} ${name}`).rejects.toMatchObject({ status: 403 });
      }
    }
  });

  it('ULID malformado ou inexistente → 404; cliente arquivado → 404 até para o dono', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    for (const ulid of ['nao-e-ulid', '01JD0000000000000000000000']) {
      await expect(getGalleryAdmin(ctx, ulid)).rejects.toMatchObject({
        status: 404,
        message: GALLERY_MESSAGES.galleryNotFound,
      });
      await expect(issueReviewerLink(ctx, { reviewerUlid: ulid })).rejects.toMatchObject({
        status: 404,
      });
    }
    const archived = await createClient({ deletedAt: new Date() });
    const gallery = await createGallery({ clientId: archived.id, state: 'published' });
    const { reviewer } = await createGalleryReviewer({ gallery });
    for (const [name, action] of Object.entries(galleryActions(gallery))) {
      await expect(action(ctx), name).rejects.toMatchObject({ status: 404 });
    }
    for (const [name, action] of Object.entries(reviewerActions(reviewer.ulid))) {
      await expect(action(ctx), name).rejects.toMatchObject({ status: 404 });
    }
    expect((await listGalleries(ctx)).rows).toEqual([]);
  });

  it('ULIDs cruzados: mídia de outro cliente, item e pessoa de outra galeria do mesmo cliente → 404', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const ctx = await contextFor(gestor);
    const a = await createGallery({ clientId: client.id, state: 'published' });
    const b = await createGallery({ clientId: client.id, state: 'published' });
    const itemOfB = await createGalleryItem({ gallery: b });
    const { reviewer: personOfB } = await createGalleryReviewer({ gallery: b });

    // A mídia de outro cliente (que a pessoa nem alcança) não entra na galeria.
    const foreignAsset = await createMediaAsset();
    await expect(
      addItemsFromLibrary(ctx, { galleryUlid: a.ulid, assetUlids: [foreignAsset.ulid] }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      removeGalleryItems(ctx, { galleryUlid: a.ulid, itemUlids: [itemOfB.ulid] }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      saveGalleryReviewer(ctx, {
        galleryUlid: a.ulid,
        reviewerUlid: personOfB.ulid,
        name: 'Trocada',
        role: GalleryReviewerRole.Decider,
      }),
    ).rejects.toMatchObject({ status: 404, message: GALLERY_MESSAGES.reviewerNotFound });

    expect(
      await getDb().select().from(galleryItems).where(eq(galleryItems.galleryId, a.id)),
    ).toHaveLength(0);
    const [still] = await getDb()
      .select()
      .from(galleryItems)
      .where(eq(galleryItems.id, itemOfB.id));
    expect(still?.galleryId).toBe(b.id);
    const [person] = await getDb()
      .select()
      .from(galleryReviewers)
      .where(eq(galleryReviewers.id, personOfB.id));
    expect(person?.name).toBe(personOfB.name);
  });

  it('a lista só traz os clientes alcançados e respeita o filtro de cliente', async () => {
    const mine = await createClient({ name: 'Meu cliente' });
    const other = await createClient({ name: 'Outro cliente' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [mine] });
    await createGallery({ clientId: mine.id, title: 'Minha' });
    await createGallery({ clientId: other.id, title: 'Alheia' });
    const ctx = await contextFor(gestor);
    expect((await listGalleries(ctx)).rows.map((row) => row.title)).toEqual(['Minha']);
    await expect(listGalleries(ctx, { clientUlid: other.ulid })).rejects.toMatchObject({
      status: 403,
    });
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    expect((await listGalleries(owner)).rows.map((row) => row.title).sort()).toEqual([
      'Alheia',
      'Minha',
    ]);
    expect(
      (await listGalleries(owner, { clientUlid: other.ulid })).rows.map((row) => row.title),
    ).toEqual(['Alheia']);
    expect((await listClientGalleries(owner, mine.ulid)).map((row) => row.title)).toEqual([
      'Minha',
    ]);
  });
});
