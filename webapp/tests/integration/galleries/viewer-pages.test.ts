import { and, eq } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { marcarFotoNoPortal, sugerirFotoNoPortal } from '@/app/_actions/galleries';
import GalleryLinkPage, { generateMetadata as linkMetadata } from '@/app/galeria/[token]/page';
import GalleryNotFound, { metadata as notFoundMetadata } from '@/app/galeria/not-found';
import PortalHomePage from '@/app/portal/(inicio)/page';
import PortalGalleryPage, {
  generateMetadata as portalGalleryMetadata,
} from '@/app/portal/galerias/[ulid]/page';
import PortalGalleriesPage from '@/app/portal/galerias/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import {
  galleryItems,
  galleryReviewers,
  gallerySelectionItems,
  gallerySuggestions,
} from '@/server/db/schema';
import { encryptSecret } from '@/server/lib/crypto';
import { gallerySessionCookie } from '@/server/modules/galleries/access';
import { getShellBranding } from '@/server/modules/shell/queries';
import { GalleryItemKind, GalleryReviewerRole, RoleName } from '@/shared/enums';
import { GALLERY_ROUTES } from '@/shared/galleries-view';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { GALLERY_VIEWER_FIELDS as V } from '@/shared/schemas/galleries';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createGallery,
  createGalleryItem,
  createGalleryReviewer,
  createUser,
} from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/portal/galerias',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({
    refresh: () => undefined,
    replace: () => undefined,
    push: () => undefined,
  }),
}));
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh: () => undefined,
  revalidatePath: () => undefined,
}));

/**
 * As telas de quem escolhe (G10; ESPEC-FASES-2-4 F.2.3, F.2.4 e F.6.1), renderizadas no servidor:
 * o link `/galeria/<token>` (404, indisponível, entrada com e sem PIN, a grade com a sessão do
 * cookie) e o portal (`/portal/galerias`, a grade pelo portal, o cartão "Fotos esperando sua
 * escolha"). Nada de token, PIN, ULID de mídia ou tela técnica no HTML; isolamento entre clientes
 * e a galeria com paciente escondida de quem só acompanha.
 */

type Element = Parameters<typeof renderToStaticMarkup>[0];

async function markup(element: Promise<unknown> | unknown): Promise<string> {
  return renderToStaticMarkup((await element) as Element)
    .replaceAll('<!-- -->', '')
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
}

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

/** Código do erro HTTP do Next (`forbidden()` → 403, `notFound()` → 404). */
async function httpError(promise: Promise<unknown>): Promise<number | null> {
  try {
    await promise;
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest === 'string' && digest.startsWith('NEXT_HTTP_ERROR_FALLBACK;')) {
      return Number(digest.split(';')[1]);
    }
    throw error;
  }
  return null;
}

function linkPage(token: string, query: Record<string, string> = {}) {
  return GalleryLinkPage({
    params: Promise.resolve({ token }),
    searchParams: Promise.resolve(query),
  });
}

function portalPage(ulid: string, query: Record<string, string> = {}) {
  return PortalGalleryPage({
    params: Promise.resolve({ ulid }),
    searchParams: Promise.resolve(query),
  });
}

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}

/** Galeria aberta com três fotos (grade pronta) e a pessoa que decide com link. */
async function openGallery(
  attrs: Parameters<typeof createGallery>[0] = {},
  clientAttrs: Parameters<typeof createClient>[0] = {},
) {
  const client = await createClient({ name: 'Clínica Sorriso', ...clientAttrs });
  const gallery = await createGallery({
    state: 'published',
    title: 'Ensaio de dezembro',
    clientId: client.id,
    ...attrs,
  });
  const items = [];
  for (const name of ['IMG_0001.jpg', 'IMG_0002.jpg', 'IMG_0003.jpg']) {
    items.push(
      await createGalleryItem({
        gallery,
        originalFilename: name,
        proofPath: `galerias/${gallery.ulid}/${name}.prova.webp`,
        gridPath: `galerias/${gallery.ulid}/${name}.grade.webp`,
      }),
    );
  }
  const { reviewer, token } = await createGalleryReviewer({
    gallery,
    name: 'Dra. Ana Souza',
    email: 'ana@clinica.test',
  });
  return { client, gallery, items, reviewer, token: token as string };
}

/** A sessão do cookie, como `entrarNaGaleria` grava depois do PIN. */
function withVisitorSession(
  reviewer: Parameters<typeof gallerySessionCookie>[0],
  gallery: Parameters<typeof gallerySessionCookie>[1],
) {
  const cookie = gallerySessionCookie(reviewer, gallery, new Date());
  fakeRequest.cookies.set(cookie.name, {
    name: cookie.name,
    value: cookie.value,
    options: {},
  });
}

const MISSING_ULID = '01JZZZZZZZZZZZZZZZZZZZZZZZ';

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

describe('link da galeria (/galeria/<token>)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('título genérico com noindex e no-referrer; token inexistente e galeria em rascunho → 404 com o que fazer', async () => {
    const agency = (await getShellBranding()).name;
    const { token: liveToken } = await openGallery();
    expect(
      await linkMetadata({
        params: Promise.resolve({ token: liveToken }),
        searchParams: Promise.resolve({}),
      }),
    ).toEqual({
      title: { absolute: `Suas fotos · ${agency}` },
      robots: { index: false, follow: false },
      referrer: 'no-referrer',
    });
    expect(notFoundMetadata).toMatchObject({
      title: { absolute: 'Galeria não encontrada' },
      robots: { index: false, follow: false },
    });

    expect(await httpError(linkPage('a'.repeat(64)))).toBe(404);
    // O 404 sai do generateMetadata, para o Next usar o título do not-found.tsx.
    expect(
      await httpError(
        linkMetadata({
          params: Promise.resolve({ token: 'a'.repeat(64) }),
          searchParams: Promise.resolve({}),
        }),
      ),
    ).toBe(404);
    const draft = await createGallery({ state: 'draft' });
    const { token } = await createGalleryReviewer({ gallery: draft });
    expect(await httpError(linkPage(token as string))).toBe(404);

    const html = await markup(GalleryNotFound());
    expect(html).toContain('data-testid="gallery-not-found"');
    expect(html).toContain(GALLERY_MESSAGES.notFound(agency));
    expect(html).toContain(`Falar com a ${agency}`);
    expect(html).not.toContain('Voltar ao início');
  });

  it('link revogado: 200 com o motivo e o próximo passo, sem grade e sem o token', async () => {
    const { reviewer, token } = await openGallery();
    await getDb()
      .update(galleryReviewers)
      .set({ linkRevokedAt: new Date() })
      .where(eq(galleryReviewers.id, reviewer.id));
    const html = await markup(linkPage(token));
    expect(html).toContain('data-testid="gallery-unavailable"');
    expect(html).toContain('Este link não vale mais');
    expect(html).not.toContain('data-testid="viewer-grid"');
    expect(html).not.toContain(token);
  });

  it('galeria encerrada: o aviso com o próximo passo e o contato da agência', async () => {
    const { token } = await openGallery({ state: 'closed' });
    const html = await markup(linkPage(token));
    expect(html).toContain('data-testid="gallery-unavailable"');
    expect(html).toContain('Galeria encerrada');
    expect(html).toContain('data-testid="public-contact"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('sem sessão: a entrada com "Ver as fotos"; com PIN, o campo numérico e "Entrar"; nunca o PIN nem o token', async () => {
    const plain = await openGallery();
    const enter = await markup(linkPage(plain.token));
    expect(enter).toContain('Ver as fotos');
    expect(enter).toContain('Dra. Ana');
    expect(enter).toContain('data-testid="gallery-privacy"');
    expect(enter).not.toContain('data-testid="gallery-pin"');
    expect(enter).not.toContain(plain.token);

    const pinned = await openGallery(
      { pinEncrypted: encryptSecret('482913'), pinVersion: 1 },
      { name: 'Clínica Dois' },
    );
    const withPin = await markup(linkPage(pinned.token));
    expect(withPin).toContain('data-testid="gallery-pin"');
    expect(withPin).toContain('inputMode="numeric"');
    expect(withPin).toContain('autoComplete="one-time-code"');
    expect(withPin).toContain('Entrar');
    expect(withPin).not.toContain('482913');
    expect(withPin).not.toContain(pinned.token);
    // Antes do PIN, nada da grade (nem nome de arquivo).
    expect(withPin).not.toContain('IMG_0001.jpg');
  });

  it('com a sessão: a grade numerada, o coração com aria-pressed e nome, "0 de 25 incluídas", o pacote e o preço; mídia só pelo ULID do item', async () => {
    const { gallery, items, reviewer, token } = await openGallery();
    await getDb()
      .insert(gallerySelectionItems)
      .values({
        clientId: gallery.clientId,
        galleryId: gallery.id,
        itemId: items[1]?.id as number,
        addedByReviewerId: reviewer.id,
      });
    withVisitorSession(reviewer, gallery);
    const html = await markup(linkPage(token));
    expect(html).toContain('data-testid="viewer-grid"');
    expect(html).toContain('GALERIA · 3 FOTOS');
    expect(html).toContain('Ensaio de dezembro');
    expect(html).toContain('1 de 25 incluídas');
    expect(html).toContain('data-testid="viewer-terms"');
    expect(html).toContain('Enviar minha escolha');
    // Numeração pela ordem das fotos (a mesma do CSV e do comprovante).
    expect(html).toContain('Ampliar foto 1, IMG_0001.jpg');
    expect(html).toContain('Ampliar foto 3, IMG_0003.jpg');
    // O coração é botão com nome e estado.
    expect(html).toContain('aria-label="Incluir IMG_0001.jpg na escolha"');
    expect(html.match(/aria-pressed="true"/g)?.length).toBe(1);
    expect(html.match(/aria-pressed="false"/g)?.length).toBe(2);
    // A grade vem pela rota do visitante, com o ULID da pessoa e do item; nunca o da mídia.
    expect(html).toContain(
      GALLERY_ROUTES.visitorMedia(reviewer.ulid, items[0]?.ulid as string, 'grade'),
    );
    expect(html).not.toContain('/api/midia/');
    // O token só aparece no endereço da própria página (os filtros); nunca em imagem, ação ou texto.
    expect(html).toContain(`href="/galeria/${token}?filtro=escolhidas"`);
    expect(html.replaceAll(`href="/galeria/${token}`, '')).not.toContain(token);
    // Sem download antes da liberação.
    expect(html).not.toContain('data-testid="viewer-download"');
  });

  it('entregue com vídeo pelo link do master: o aviso diz que ele baixa no próprio botão e fica fora do .zip; só ele liberado, sem "Baixar todas" (G13-03)', async () => {
    const { gallery, items, reviewer, token } = await openGallery({ includedCount: null });
    const video = await createGalleryItem({
      gallery,
      kind: GalleryItemKind.Video,
      externalFinalUrl: 'https://exemplo.test/master.mov',
      releasedAt: new Date(),
    });
    withVisitorSession(reviewer, gallery);
    const onlyVideo = await markup(linkPage(token));
    expect(onlyVideo).toContain('data-testid="viewer-zip-links"');
    expect(onlyVideo).toContain(GALLERY_MESSAGES.zipLinksNotice(1));
    expect(onlyVideo).not.toContain('data-testid="viewer-zip"');

    await getDb()
      .update(galleryItems)
      .set({ releasedAt: new Date() })
      .where(eq(galleryItems.id, items[0]?.id as number));
    const mixed = await markup(linkPage(token));
    expect(mixed).toContain(GALLERY_MESSAGES.zipLinksNotice(1));
    expect(mixed).toContain('data-testid="viewer-zip"');
    expect(video.externalFinalUrl).not.toBeNull();
    // O link do master nunca aparece na página (o download passa pela rota do visitante).
    expect(mixed).not.toContain('master.mov');
  });

  it('filtro "Escolhidas" pelo endereço mostra só as fotos da escolha', async () => {
    const { gallery, items, reviewer, token } = await openGallery();
    await getDb()
      .insert(gallerySelectionItems)
      .values({
        clientId: gallery.clientId,
        galleryId: gallery.id,
        itemId: items[2]?.id as number,
        addedByReviewerId: reviewer.id,
      });
    withVisitorSession(reviewer, gallery);
    const html = await markup(linkPage(token, { filtro: 'escolhidas' }));
    expect(html).toContain('IMG_0003.jpg');
    expect(html).not.toContain('Ampliar foto 1, IMG_0001.jpg');
  });
});

describe('portal: Fotos (/portal/galerias)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('lista só as galerias publicadas do próprio cliente; paciente só para quem decide; vazio diz o que acontece depois', async () => {
    const { client, gallery } = await openGallery();
    await createGallery({ state: 'draft', title: 'Rascunho escondido', clientId: client.id });
    await createGallery({
      state: 'published',
      title: 'Clareamento (paciente)',
      clientId: client.id,
      containsPatients: true,
      pinEncrypted: encryptSecret('123456'),
      pinVersion: 1,
    });
    const other = await createClient({ name: 'Bonsai Studio' });
    await createGallery({ state: 'published', title: 'Galeria de outro', clientId: other.id });

    const admin = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await signIn(admin.id);
    const html = await markup(PortalGalleriesPage());
    expect(html).toContain('data-testid="portal-galleries"');
    expect(html).toContain(gallery.title);
    expect(html).toContain('Clareamento (paciente)');
    expect(html).toContain('0 de 25 incluídas');
    expect(html).toContain('Aguardando escolha');
    expect(html).toContain(`href="${GALLERY_ROUTES.portalShow(gallery.ulid)}"`);
    expect(html).not.toContain('Rascunho escondido');
    expect(html).not.toContain('Galeria de outro');

    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    await signIn(viewer.id);
    const viewerHtml = await markup(PortalGalleriesPage());
    expect(viewerHtml).toContain(gallery.title);
    expect(viewerHtml).not.toContain('Clareamento (paciente)');

    const lonely = await createClient({ name: 'Sem fotos' });
    const empty = await createUser({ role: RoleName.ClientAdmin, clients: [lonely] });
    await signIn(empty.id);
    const agency = (await getShellBranding()).name;
    const emptyHtml = await markup(PortalGalleriesPage());
    expect(emptyHtml).toContain('data-testid="portal-galleries-empty"');
    expect(emptyHtml).toContain(GALLERY_MESSAGES.portalEmpty(agency));
  });

  it('a grade pelo portal: quem decide marca e envia; a primeira visita cria a pessoa do portal; nada técnico', async () => {
    const { client, gallery, items } = await openGallery();
    const admin = await createUser({
      role: RoleName.ClientAdmin,
      clients: [client],
      name: 'Marina Lopes',
    });
    await signIn(admin.id);
    expect(
      await portalGalleryMetadata({
        params: Promise.resolve({ ulid: gallery.ulid }),
        searchParams: Promise.resolve({}),
      }),
    ).toEqual({ title: gallery.title });

    const html = await markup(portalPage(gallery.ulid));
    expect(html).toContain('data-testid="viewer-grid"');
    expect(html).toContain('Enviar minha escolha');
    expect(html).toContain('0 de 25 incluídas');
    // No portal a grade vem pela rota da sessão, com o ULID do item.
    expect(html).toContain(GALLERY_ROUTES.itemFile(items[0]?.ulid as string, 'grade'));
    for (const technical of ['token', 'Token', 'fila', 'PIN']) {
      expect(html).not.toContain(technical);
    }
    const rows = await getDb()
      .select()
      .from(galleryReviewers)
      .where(
        and(eq(galleryReviewers.galleryId, gallery.id), eq(galleryReviewers.userId, admin.id)),
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.role).toBe(GalleryReviewerRole.Decider);
    expect(rows[0]?.tokenHash).toBeNull();

    // A Server Action do portal marca a foto (o ULID da galeria vem do .bind).
    const result = await marcarFotoNoPortal(
      gallery.ulid,
      null,
      form({ [V.itemUlid]: items[0]?.ulid as string, [V.selected]: 'on' }),
    );
    expect(result).toMatchObject({ ok: true });
    const selected = await getDb()
      .select()
      .from(gallerySelectionItems)
      .where(eq(gallerySelectionItems.galleryId, gallery.id));
    expect(selected).toHaveLength(1);
  });

  it('quem só acompanha sugere (não marca) e vê quem envia a escolha', async () => {
    const { client, gallery, items } = await openGallery();
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    await signIn(viewer.id);
    const html = await markup(portalPage(gallery.ulid));
    expect(html).toContain('data-testid="viewer-suggest"');
    expect(html).toContain('aria-label="Sugerir IMG_0001.jpg"');
    expect(html).not.toContain('data-testid="viewer-send"');
    expect(html).toContain('Quem envia a escolha é');

    const refused = await marcarFotoNoPortal(
      gallery.ulid,
      null,
      form({ [V.itemUlid]: items[0]?.ulid as string, [V.selected]: 'on' }),
    );
    expect(refused).toMatchObject({ ok: false, status: 403 });

    const suggested = await sugerirFotoNoPortal(
      gallery.ulid,
      null,
      form({ [V.itemUlid]: items[0]?.ulid as string, [V.suggested]: 'on' }),
    );
    expect(suggested).toMatchObject({ ok: true });
    expect(
      await getDb()
        .select()
        .from(gallerySuggestions)
        .where(eq(gallerySuggestions.galleryId, gallery.id)),
    ).toHaveLength(1);
  });

  it('de outro cliente → 403; inexistente ou rascunho → 404; paciente para quem só acompanha → 403; encerrada → o aviso com o caminho de volta', async () => {
    const { client, gallery } = await openGallery();
    const other = await createClient({ name: 'Bonsai Studio' });
    const foreign = await createGallery({ state: 'published', clientId: other.id });
    const draft = await createGallery({ state: 'draft', clientId: client.id });
    const patients = await createGallery({
      state: 'published',
      clientId: client.id,
      containsPatients: true,
      pinEncrypted: encryptSecret('123456'),
      pinVersion: 1,
    });
    const closed = await createGallery({
      state: 'closed',
      clientId: client.id,
      title: 'Ensaio antigo',
    });

    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    await signIn(viewer.id);
    expect(await httpError(portalPage(foreign.ulid))).toBe(403);
    expect(await httpError(portalPage(MISSING_ULID))).toBe(404);
    expect(await httpError(portalPage(draft.ulid))).toBe(404);
    expect(await httpError(portalPage(patients.ulid))).toBe(403);
    expect(await httpError(portalPage(gallery.ulid))).toBeNull();

    const html = await markup(portalPage(closed.ulid));
    expect(html).toContain('data-testid="portal-gallery-unavailable"');
    expect(html).toContain('Ensaio antigo');
    expect(html).toContain('Galeria encerrada');
    expect(html).toContain('Ver suas galerias');
    expect(html).not.toContain('data-testid="viewer-grid"');
  });

  it('"Seu painel": o cartão "Fotos esperando sua escolha" para quem decide e "a escolha" para quem acompanha; sem galeria aberta, nada', async () => {
    const { client, gallery } = await openGallery();
    const admin = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await signIn(admin.id);
    const home = await markup(PortalHomePage());
    expect(home).toContain('data-testid="portal-galleries-pending"');
    expect(home).toContain('Fotos esperando sua escolha');
    expect(home).toContain(gallery.title);
    expect(home).toContain(`href="${GALLERY_ROUTES.portalShow(gallery.ulid)}"`);

    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    await signIn(viewer.id);
    const viewerHome = await markup(PortalHomePage());
    expect(viewerHome).toContain('Fotos esperando a escolha');

    const quiet = await createClient({ name: 'Sem galeria aberta' });
    await createGallery({ state: 'submitted', clientId: quiet.id });
    const nobody = await createUser({ role: RoleName.ClientAdmin, clients: [quiet] });
    await signIn(nobody.id);
    expect(await markup(PortalHomePage())).not.toContain('data-testid="portal-galleries-pending"');
  });
});
