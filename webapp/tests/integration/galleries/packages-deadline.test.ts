import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  galleries,
  galleryEvents,
  galleryItems,
  quoteItems,
  serviceCatalogItems,
} from '@/server/db/schema';
import {
  ConflictError,
  ForbiddenError,
  GoneError,
  NotFoundError,
  ValidationError,
} from '@/server/lib/errors';
import {
  archiveCatalogItem,
  createCatalogItem as createCatalogItemUseCase,
  updateCatalogItem,
} from '@/server/modules/commercial/actions/catalog';
import { saveQuoteDraft } from '@/server/modules/commercial/actions/quotes';
import { acceptedItemsOf } from '@/server/modules/commercial/contract-data';
import {
  findGalleryLinkByToken,
  portalGalleryActor,
  resolveGalleryLink,
} from '@/server/modules/galleries/access';
import { createGallery } from '@/server/modules/galleries/actions/create';
import { extendSelectionDeadline } from '@/server/modules/galleries/actions/lifecycle';
import { setSelected } from '@/server/modules/galleries/actions/selection';
import { updateGallerySettings } from '@/server/modules/galleries/actions/settings';
import { resolveSessionItemFile, resolveVisitorSession } from '@/server/modules/galleries/delivery';
import { getPortalGallery, loadVisitorPage } from '@/server/modules/galleries/viewer';
import {
  BillingKind,
  ContractStatus,
  ContractVersionStatus,
  GalleryEventKind,
  GalleryStatus,
  RoleName,
  ServiceUnit,
} from '@/shared/enums';
import { PHOTO_PACKAGE_MESSAGES } from '@/shared/rules/commercial/catalog';
import { defaultContractTerms } from '@/shared/rules/commercial/contract-terms';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { contextFor } from '../../helpers/auth';
import { createCatalogItem, createContract } from '../../helpers/commercial';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createGalleryItem,
  createGalleryReviewer,
  createGallery as createGalleryRow,
  createMediaAsset,
  createUser,
} from '../../helpers/factories';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { draftQuote, quoteWorld } from '../../helpers/quote-flow';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

setupTemporaryStorage('rj-galeria-prazo-');

/**
 * Trilha G1 (ESPEC-FASE-5, G5-D1 a G5-D10): o pacote de fotos do catálogo e do contrato congelado
 * na galeria (origem, nome e valor; arquivado no meio → 409), e o prazo vencido = link expirado
 * (página 200 com "Este link expirou", ações 410, mídia 404, portal 410, nada apagado), com
 * **Prorrogar prazo** reabrindo o mesmo link e avisando quem decide.
 */

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  resetFakeRequest();
});

const RECIFE = 'America/Recife';

async function errorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('deveria falhar');
}

function fieldMessages(error: unknown, field: string): string[] {
  expect(error).toBeInstanceOf(ValidationError);
  return (error as ValidationError).fieldErrors[field] ?? [];
}

const galleryForm = (clientUlid: string, extra: Record<string, unknown> = {}) => ({
  clientUlid,
  title: 'Ensaio consultório',
  mode: 'selection',
  includedCount: '25',
  allowExtras: 'on',
  extraPrice: '60,00',
  dueLocal: '',
  expiresOn: '',
  ...extra,
});

async function galleryRow(id: number) {
  const [row] = await getDb().select().from(galleries).where(eq(galleries.id, id));
  if (row === undefined) throw new Error('galeria sumiu');
  return row;
}

describe('pacote de fotos no catálogo (G5-D1/D2)', () => {
  it('a unidade "Pacote de fotos" exige fotos incluídas (1 a 1.000) e aceita extra até R$ 10.000,00; nas outras unidades os campos saem nulos', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const base = {
      name: 'Pacote Essencial',
      description: '',
      unit: ServiceUnit.PacoteFotos,
      unitLabel: '',
      defaultPrice: '1.500,00',
      billing: BillingKind.Once,
      includedRevisionRounds: '',
      deliveryBusinessDays: '',
    };
    expect(
      fieldMessages(await errorOf(createCatalogItemUseCase(ctx, base)), 'photosIncluded'),
    ).toContain(PHOTO_PACKAGE_MESSAGES.photosRequired);
    expect(
      fieldMessages(
        await errorOf(createCatalogItemUseCase(ctx, { ...base, photosIncluded: '1001' })),
        'photosIncluded',
      ),
    ).toContain(PHOTO_PACKAGE_MESSAGES.photosRequired);
    expect(
      fieldMessages(
        await errorOf(
          createCatalogItemUseCase(ctx, {
            ...base,
            photosIncluded: '25',
            extraPhotoPrice: '10.000,01',
          }),
        ),
        'extraPhotoPrice',
      ),
    ).toContain(PHOTO_PACKAGE_MESSAGES.extraTooHigh);

    const created = await createCatalogItemUseCase(ctx, {
      ...base,
      photosIncluded: '25',
      extraPhotoPrice: '60,00',
    });
    const [row] = await getDb()
      .select()
      .from(serviceCatalogItems)
      .where(eq(serviceCatalogItems.ulid, created.item.ulid));
    expect(row).toMatchObject({
      photosIncluded: 25,
      extraPhotoCents: 6_000,
      defaultPriceCents: 150_000,
    });

    // Vazio = este pacote não vende extra.
    const noExtras = await createCatalogItemUseCase(ctx, {
      ...base,
      name: 'Pacote Simples',
      photosIncluded: '10',
      extraPhotoPrice: '',
    });
    expect(noExtras.item.extraPhotoCents).toBeNull();

    // Outra unidade: o que vier nos campos do pacote é ignorado.
    const diaria = await createCatalogItemUseCase(ctx, {
      ...base,
      name: 'Diária',
      unit: ServiceUnit.Diaria,
      photosIncluded: 'abc',
      extraPhotoPrice: 'x',
    });
    expect(diaria.item).toMatchObject({ photosIncluded: null, extraPhotoCents: null });
  });
});

describe('pacote congelado na galeria (G5-D3/D4)', () => {
  it('do catálogo: congela nome e valor; os números vêm dos campos; mudar ou arquivar o pacote não mexe na galeria; arquivado antes de criar → 409', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const client = await createClient({ timezone: RECIFE });
    const item = await createCatalogItem({
      name: 'Pacote Essencial',
      unit: ServiceUnit.PacoteFotos,
      defaultPriceCents: 150_000,
      photosIncluded: 25,
      extraPhotoCents: 6_000,
    });
    const { gallery } = await createGallery(
      ctx,
      galleryForm(client.ulid, { package: `catalogo:${item.ulid}`, includedCount: '30' }),
    );
    expect(gallery).toMatchObject({
      packageSource: 'catalog',
      packageCatalogItemId: item.id,
      packageContractId: null,
      packageName: 'Pacote Essencial',
      packagePriceCents: 150_000,
      // Os números são os da galeria (o formulário mandou 30).
      includedCount: 30,
      extraPriceCents: 6_000,
    });

    // Muda e arquiva o pacote: a galeria fica como estava, e salvar as configurações não relê.
    const [fresh] = await getDb()
      .select()
      .from(serviceCatalogItems)
      .where(eq(serviceCatalogItems.id, item.id));
    await updateCatalogItem(ctx, {
      itemUlid: item.ulid,
      lockVersion: String(fresh?.lockVersion ?? 0),
      name: 'Pacote Essencial 2027',
      description: '',
      unit: ServiceUnit.PacoteFotos,
      unitLabel: '',
      defaultPrice: '2.000,00',
      billing: BillingKind.Once,
      includedRevisionRounds: '',
      deliveryBusinessDays: '',
      photosIncluded: '40',
      extraPhotoPrice: '80,00',
    });
    const [updated] = await getDb()
      .select()
      .from(serviceCatalogItems)
      .where(eq(serviceCatalogItems.id, item.id));
    await archiveCatalogItem(ctx, {
      itemUlid: item.ulid,
      lockVersion: String(updated?.lockVersion ?? 0),
    });
    expect(await galleryRow(gallery.id)).toMatchObject({
      packageName: 'Pacote Essencial',
      packagePriceCents: 150_000,
      includedCount: 30,
    });
    const saved = await updateGallerySettings(ctx, {
      ...galleryForm(client.ulid, { package: `catalogo:${item.ulid}`, includedCount: '30' }),
      galleryUlid: gallery.ulid,
      lockVersion: String(gallery.lockVersion),
      title: 'Ensaio consultório (revisado)',
    });
    expect(saved.gallery).toMatchObject({
      title: 'Ensaio consultório (revisado)',
      packageSource: 'catalog',
      packageName: 'Pacote Essencial',
      packagePriceCents: 150_000,
    });

    // Galeria nova com o pacote já arquivado: 409 com o que fazer.
    const archived = await errorOf(
      createGallery(ctx, galleryForm(client.ulid, { package: `catalogo:${item.ulid}` })),
    );
    expect(archived).toBeInstanceOf(ConflictError);
    expect((archived as Error).message).toBe(GALLERY_MESSAGES.packageArchived);

    // Item que não é pacote de fotos: 422 no campo "Pacote".
    const diaria = await createCatalogItem({ unit: ServiceUnit.Diaria });
    expect(
      fieldMessages(
        await errorOf(
          createGallery(ctx, galleryForm(client.ulid, { package: `catalogo:${diaria.ulid}` })),
        ),
        'package',
      ),
    ).toContain(GALLERY_MESSAGES.packageNotFound);
  });

  it('do contrato: só o contrato assinado do mesmo cliente; nome do termo, sem valor; de outro cliente → 409', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const client = await createClient({ timezone: RECIFE });
    const other = await createClient();
    const terms = defaultContractTerms({
      contratanteKind: 'cnpj',
      items: [
        {
          name: 'Pacote Essencial',
          description: 'Ensaio com 25 fotos tratadas.',
          unit: 'pacote_fotos',
          quantityMilli: 1000,
          unitPriceCents: 150_000,
          lineTotalCents: 150_000,
          billing: 'once',
          months: null,
          includedRevisionRounds: null,
          deliveryBusinessDays: null,
          license: null,
          photosIncluded: 25,
          extraPhotoCents: 4_000,
        },
      ],
      installmentKinds: ['parcela'],
      settings: {
        lateFeeBpsPj: 200,
        interestMonthlyBpsPj: 100,
        correctionIndex: 'IPCA',
        incidentNoticeBusinessDays: 2,
        suboperators: null,
        forumCityUf: 'Recife/PE',
      },
    });
    expect(terms.photoPackage).toEqual({
      name: 'Pacote Essencial',
      photosIncluded: 25,
      extraPhotoCents: 4_000,
    });
    const signed = { status: ContractStatus.Signed, signedAt: new Date() };
    const mine = await createContract({
      clientId: client.id,
      columns: signed,
      versionColumns: { status: ContractVersionStatus.Signed, terms },
    });
    const theirs = await createContract({
      clientId: other.id,
      columns: signed,
      versionColumns: { status: ContractVersionStatus.Signed, terms },
    });

    const { gallery } = await createGallery(
      ctx,
      galleryForm(client.ulid, { package: `contrato:${mine.contract.ulid}`, extraPrice: '40,00' }),
    );
    expect(gallery).toMatchObject({
      packageSource: 'contract',
      packageContractId: mine.contract.id,
      packageCatalogItemId: null,
      packageName: 'Pacote Essencial',
      packagePriceCents: null,
    });

    const crossed = await errorOf(
      createGallery(ctx, galleryForm(client.ulid, { package: `contrato:${theirs.contract.ulid}` })),
    );
    expect(crossed).toBeInstanceOf(ConflictError);
    expect((crossed as Error).message).toBe(GALLERY_MESSAGES.packageContractGone);
  });

  it('com a escolha enviada, trocar o pacote dá 409 (reabrir antes)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const client = await createClient({ timezone: RECIFE });
    const item = await createCatalogItem({
      name: 'Pacote Premium',
      unit: ServiceUnit.PacoteFotos,
      defaultPriceCents: 300_000,
      photosIncluded: 50,
      extraPhotoCents: 5_000,
    });
    const gallery = await createGalleryRow({
      clientId: client.id,
      state: 'submitted',
      includedCount: 25,
      allowExtras: true,
      extraPriceCents: 6_000,
    });
    const refused = await errorOf(
      updateGallerySettings(ctx, {
        ...galleryForm(client.ulid, { package: `catalogo:${item.ulid}` }),
        galleryUlid: gallery.ulid,
        lockVersion: String(gallery.lockVersion),
        title: gallery.title,
      }),
    );
    expect(refused).toBeInstanceOf(ConflictError);
    expect((await galleryRow(gallery.id)).packageSource).toBe('custom');
  });
});

describe('prazo vencido = link expirado (G5-D7 a G5-D9)', () => {
  useInlineMail();

  async function expiredGallery() {
    const client = await createClient({ name: 'Clínica Vida', timezone: RECIFE });
    const due = new Date(Date.now() - 2 * 3_600_000);
    const gallery = await createGalleryRow({
      clientId: client.id,
      state: 'published',
      selectionDueAt: due,
      expiresAt: new Date(Date.now() + 30 * 86_400_000),
    });
    const item = await createGalleryItem({
      gallery,
      proofPath: `galerias/${gallery.ulid}/p.webp`,
      gridPath: `galerias/${gallery.ulid}/g.webp`,
    });
    const { reviewer, token } = await createGalleryReviewer({
      gallery,
      name: 'Dra. Ana Souza',
      email: 'ana@clinica.test',
    });
    return { client, gallery, item, reviewer, token: token as string };
  }

  it('o link mostra "Este link expirou" (sem sessão nem PIN), as ações dão 410, a mídia 404 e nada é apagado', async () => {
    const { gallery, item, reviewer, token } = await expiredGallery();
    expect((await resolveGalleryLink(token, { sessionValue: null })).state).toBe(
      'deadline_expired',
    );

    const page = await loadVisitorPage(token);
    expect(page).toMatchObject({
      kind: 'unavailable',
      state: 'deadline_expired',
      title: 'Este link expirou',
    });
    if (page.kind !== 'unavailable') throw new Error('deveria estar indisponível');
    expect(page.message).toMatch(
      /^O prazo para escolher as fotos terminou em \p{Ll}{3}\., \d{2}\/\d{2}, \d{2}:\d{2}\. Suas fotos continuam guardadas com a .+\. Fale com ela para receber um novo prazo\.$/u,
    );

    const gone = await errorOf(
      setSelected(
        { kind: 'link', token, sessionValue: null },
        { itemUlid: item.ulid, selected: 'on' },
      ),
    );
    expect(gone).toBeInstanceOf(GoneError);
    expect((gone as Error).message).toBe(page.message);

    expect(await errorOf(resolveVisitorSession(reviewer.ulid, null))).toBeInstanceOf(NotFoundError);

    // Nada foi apagado: a foto, a prova e o link continuam lá.
    const [kept] = await getDb().select().from(galleryItems).where(eq(galleryItems.id, item.id));
    expect(kept?.proofPath).toBe(item.proofPath);
    expect(await findGalleryLinkByToken(token)).not.toBeNull();
    expect((await galleryRow(gallery.id)).status).toBe(GalleryStatus.Open);
  });

  it('no portal: a página mostra "Este link expirou" e as ações dão 410', async () => {
    const { client, gallery } = await expiredGallery();
    const decider = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const ctx = await contextFor(decider);
    const view = await getPortalGallery(ctx, gallery.ulid);
    expect(view).toMatchObject({ kind: 'unavailable', title: 'Este link expirou' });
    expect(await errorOf(portalGalleryActor(ctx, gallery.ulid))).toBeInstanceOf(GoneError);
  });

  it('no portal, a rota autenticada dos itens (SEG-02): prazo vencido sem nada liberado → prova, grade e arquivo 404; com fotos já liberadas (G5-D9), a foto liberada continua baixando', async () => {
    const { client, gallery, item } = await expiredGallery();
    const { getStorage } = await import('@/server/storage');
    const media = await createMediaAsset({
      clientId: client.id,
      filename: 'IMG_0001.jpg',
      localPath: `clients/${client.id}/midia/IMG_0001.jpg`,
    });
    for (const relative of [
      item.proofPath as string,
      item.gridPath as string,
      media.localPath as string,
    ]) {
      const absolute = getStorage().absolutePath(relative);
      await mkdir(path.dirname(absolute), { recursive: true });
      await writeFile(absolute, Buffer.from('conteudo'));
    }
    await getDb()
      .update(galleryItems)
      .set({ mediaAssetId: media.id })
      .where(eq(galleryItems.id, item.id));
    const decider = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const ctx = await contextFor(decider);
    for (const variant of ['prova', 'grade', 'arquivo'] as const) {
      const refused = await errorOf(resolveSessionItemFile(ctx, item.ulid, variant));
      expect(refused, variant).toBeInstanceOf(NotFoundError);
    }
    // A agência continua vendo a prova (a galeria não foi apagada).
    const owner = await contextFor(await createUser({ role: RoleName.Owner }));
    expect((await resolveSessionItemFile(owner, item.ulid, 'prova')).kind).toBe('file');

    // G5-D9: com algo já liberado, o link e o portal seguem abrindo; a foto liberada baixa.
    await getDb().update(galleries).set({ releaseVersion: 1 }).where(eq(galleries.id, gallery.id));
    await getDb()
      .update(galleryItems)
      .set({ releasedAt: new Date() })
      .where(eq(galleryItems.id, item.id));
    expect((await resolveSessionItemFile(ctx, item.ulid, 'prova')).kind).toBe('file');
    expect((await resolveSessionItemFile(ctx, item.ulid, 'arquivo')).kind).toBe('file');
  });

  it('com fotos já liberadas (G5-D9): o link continua abrindo (só a escolha trava)', async () => {
    const { gallery, token } = await expiredGallery();
    await getDb().update(galleries).set({ releaseVersion: 1 }).where(eq(galleries.id, gallery.id));
    expect((await resolveGalleryLink(token, { sessionValue: null })).state).toBe('ok');
  });

  it('Prorrogar prazo: reabre o mesmo link, zera os avisos, grava o evento {de, para} e avisa quem decide', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const { gallery, token } = await expiredGallery();
    await getDb()
      .update(galleries)
      .set({ deadlineReminderStage: 3, deadlineHandledAt: new Date() })
      .where(eq(galleries.id, gallery.id));
    const before = await galleryRow(gallery.id);
    const newDay = new Date(Date.now() + 5 * 86_400_000);
    const newDueLocal = `${newDay.toISOString().slice(0, 10)}T18:00`;

    const result = await extendSelectionDeadline(ctx, {
      galleryUlid: gallery.ulid,
      newDueLocal,
      notify: 'on',
      lockVersion: String(before.lockVersion),
    });
    expect(result.message).toMatch(
      /^Prazo prorrogado para \p{Ll}{3}\., \d{2}\/\d{2}, 18:00\. O link voltou a abrir\. Avisamos Dra\. Ana Souza\.$/u,
    );
    const after = await galleryRow(gallery.id);
    expect(after.deadlineReminderStage).toBe(0);
    expect(after.deadlineHandledAt).toBeNull();
    expect(after.lockVersion).toBe(before.lockVersion + 1);
    // 18:00 em Recife = 21:00 UTC.
    expect(after.selectionDueAt?.toISOString()).toBe(`${newDueLocal.slice(0, 10)}T21:00:00.000Z`);
    // O mesmo token volta a abrir.
    expect((await resolveGalleryLink(token, { sessionValue: null })).state).toBe('ok');
    const events = await getDb()
      .select()
      .from(galleryEvents)
      .where(eq(galleryEvents.galleryId, gallery.id));
    const extended = events.filter((event) => event.kind === GalleryEventKind.DeadlineExtended);
    expect(extended).toHaveLength(1);
    expect(extended[0]?.details).toEqual({
      de: before.selectionDueAt?.toISOString(),
      para: after.selectionDueAt?.toISOString(),
    });
    const mails = mailsTo('ana@clinica.test');
    expect(mails.at(-1)?.subject).toBe('Novo prazo para escolher suas fotos — Clínica Vida');
    expect(mails.at(-1)?.text).toContain(`/galeria/${token}`);
  });

  it('Prorrogar prazo recusa: data no passado (422), depois de "Disponível até" (422), escolha enviada (409), versão velha (409) e quem não compartilha (403)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const { client, gallery } = await expiredGallery();
    const input = {
      galleryUlid: gallery.ulid,
      newDueLocal: '2020-01-01T18:00',
      notify: '',
      lockVersion: String(gallery.lockVersion),
    };
    expect(
      fieldMessages(await errorOf(extendSelectionDeadline(ctx, input)), 'newDueLocal'),
    ).toContain(GALLERY_MESSAGES.extendDueMustBeFuture);

    const late = new Date(Date.now() + 60 * 86_400_000);
    const afterExpiry = await errorOf(
      extendSelectionDeadline(ctx, {
        ...input,
        newDueLocal: `${late.toISOString().slice(0, 10)}T18:00`,
      }),
    );
    const [message] = fieldMessages(afterExpiry, 'newDueLocal');
    expect(message).toMatch(
      /^'Disponível até' \(\d{2}\/\d{2}\) vem antes do novo prazo\. Mude 'Disponível até' em Configurações › Acesso e prorrogue de novo\.$/,
    );

    const soon = new Date(Date.now() + 3 * 86_400_000);
    const stale = await errorOf(
      extendSelectionDeadline(ctx, {
        ...input,
        newDueLocal: `${soon.toISOString().slice(0, 10)}T18:00`,
        lockVersion: String(gallery.lockVersion + 7),
      }),
    );
    expect(stale).toBeInstanceOf(ConflictError);

    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    expect(
      await errorOf(
        extendSelectionDeadline(await contextFor(criador), {
          ...input,
          newDueLocal: `${soon.toISOString().slice(0, 10)}T18:00`,
        }),
      ),
    ).toBeInstanceOf(ForbiddenError);

    const submitted = await createGalleryRow({ clientId: client.id, state: 'submitted' });
    const refused = await errorOf(
      extendSelectionDeadline(ctx, {
        ...input,
        galleryUlid: submitted.ulid,
        newDueLocal: `${soon.toISOString().slice(0, 10)}T18:00`,
        lockVersion: String(submitted.lockVersion),
      }),
    );
    expect(refused).toBeInstanceOf(ConflictError);
    expect((refused as Error).message).toBe(GALLERY_MESSAGES.extendAlreadySubmitted);
    // Nenhum e-mail saiu nas recusas.
    expect(mailsTo('ana@clinica.test')).toHaveLength(0);
  });
});

describe('orçamento e contrato com o pacote de fotos (G5-D6)', () => {
  it('o rascunho copia fotos incluídas e preço da extra do item "Pacote de fotos" (editáveis), e o contrato ganha `photoPackage`', async () => {
    const world = await quoteWorld();
    const draft = await draftQuote(world.client.id);
    await saveQuoteDraft(world.ownerCtx, {
      quoteUlid: draft.quote.ulid,
      versionUlid: draft.version.ulid,
      lockVersion: String(draft.version.lockVersion),
      title: 'Ensaio consultório',
      subtitle: '',
      contratante: {
        kind: 'cnpj',
        name: 'Clínica Sorriso Ltda',
        document: '11.222.333/0001-81',
        email: 'ana@clinica.test',
      },
      items: [
        {
          name: 'Pacote Essencial',
          description: 'Ensaio com fotos tratadas.',
          unit: 'pacote_fotos',
          quantity: '1',
          unitPrice: '1.500,00',
          billing: 'once',
          months: '',
          includedRevisionRounds: '1',
          deliveryBusinessDays: '10',
          // Editado no rascunho: 30 fotos e extra de R$ 50,00.
          photosIncluded: '30',
          extraPhotoPrice: '50,00',
        },
        {
          name: 'Diária de foto',
          description: 'Até 8 horas.',
          unit: 'diaria',
          quantity: '1',
          unitPrice: '2.500,00',
          billing: 'once',
          months: '',
          includedRevisionRounds: '1',
          deliveryBusinessDays: '10',
          photosIncluded: '99',
          extraPhotoPrice: '1,00',
        },
      ],
      discount: { kind: 'none' },
      installments: [
        {
          label: 'Parcela única',
          kind: 'parcela',
          amount: '4.000,00',
          dueKind: 'on_acceptance',
          dueDays: '5',
          dueDate: '',
          milestoneLabel: '',
          methodHint: 'pix',
        },
      ],
      monthlyDueDay: '',
      conditions: [],
      validDays: '15',
      contractRequired: 'on',
      estimatedTaxesBps: '',
    });
    const items = await getDb()
      .select()
      .from(quoteItems)
      .where(eq(quoteItems.quoteVersionId, draft.version.id))
      .orderBy(quoteItems.position);
    expect(items.map((item) => [item.unit, item.photosIncluded, item.extraPhotoCents])).toEqual([
      ['pacote_fotos', 30, 5_000],
      ['diaria', null, null],
    ]);
    const terms = defaultContractTerms({
      contratanteKind: 'cnpj',
      items: acceptedItemsOf(items),
      installmentKinds: ['parcela'],
      settings: {
        lateFeeBpsPj: 200,
        interestMonthlyBpsPj: 100,
        correctionIndex: 'IPCA',
        incidentNoticeBusinessDays: 2,
        suboperators: null,
        forumCityUf: 'Recife/PE',
      },
    });
    expect(terms.photoPackage).toEqual({
      name: 'Pacote Essencial',
      photosIncluded: 30,
      extraPhotoCents: 5_000,
    });
  });
});
