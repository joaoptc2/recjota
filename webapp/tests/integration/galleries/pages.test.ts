import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ClientPage from '@/app/painel/clientes/[ulid]/page';
import SettingsPage from '@/app/painel/configuracoes/page';
import GalleryReceiptPage from '@/app/painel/galerias/[ulid]/comprovante/[rodada]/page';
import GalleryPage from '@/app/painel/galerias/[ulid]/page';
import NewGalleryPage from '@/app/painel/galerias/nova/page';
import GalleriesPage from '@/app/painel/galerias/page';
import DashboardPage from '@/app/painel/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import {
  deleteGalleryAction,
  registerSelectionAction,
} from '@/server/modules/galleries/form-actions';
import { newGalleryDefaults } from '@/server/modules/galleries/pages';
import { getGalleryAdmin } from '@/server/modules/galleries/queries';
import { GalleryMode, RoleName } from '@/shared/enums';
import { panelNoticeText } from '@/shared/panel-notices';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { GALLERY_ACTION_FIELDS as A } from '@/shared/schemas/galleries';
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
} from '../../helpers/factories';
import { expectRedirect, fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
// Componentes cliente com useRouter/usePathname (envio, abas, atualização) fora do roteador do Next.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/painel/galerias',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({
    refresh: () => undefined,
    replace: () => undefined,
    push: () => undefined,
  }),
}));
// `refresh()` das Server Actions só existe dentro de uma requisição do Next.
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh: () => undefined,
  revalidatePath: () => undefined,
}));

/**
 * As telas da agência nas galerias (G9; ESPEC-FASES-2-4 F.2 e F.6) renderizadas no servidor com o
 * usuário do cookie: lista com filtros, nova galeria, página com as seis abas, comprovante, seção
 * do cliente, bloco do painel inicial e Configurações › Galerias. Autorização por papel e
 * isolamento entre clientes (403 da policy, 404 do inexistente, usuário do cliente vai ao portal).
 */

type Element = Parameters<typeof renderToStaticMarkup>[0];

async function markup(element: Promise<unknown>): Promise<string> {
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

function list(query: Record<string, string> = {}) {
  return GalleriesPage({ searchParams: Promise.resolve(query) });
}

function show(ulid: string, aba?: string) {
  return GalleryPage({
    params: Promise.resolve({ ulid }),
    searchParams: Promise.resolve(aba === undefined ? {} : { aba }),
  });
}

function receipt(ulid: string, rodada: string) {
  return GalleryReceiptPage({ params: Promise.resolve({ ulid, rodada }) });
}

const MISSING_ULID = '01JZZZZZZZZZZZZZZZZZZZZZZZ';

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

describe('telas das galerias da agência', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('lista: o gestor vê só as galerias dos clientes dele; "Link expirado" filtra as abertas com o prazo passado', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const bonsai = await createClient({ name: 'Bonsai Studio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    await createGallery({ clientId: acme.id, title: 'Ensaio no prazo', state: 'published' });
    await createGallery({
      clientId: acme.id,
      title: 'Ensaio atrasado',
      state: 'published',
      selectionDueAt: new Date(Date.now() - 2 * 86_400_000),
    });
    await createGallery({ clientId: bonsai.id, title: 'Ensaio de outro cliente' });
    await signIn(gestor.id);

    const all = await markup(list());
    expect(all).toContain('Ensaio no prazo');
    expect(all).toContain('Ensaio atrasado');
    expect(all).not.toContain('Ensaio de outro cliente');
    expect(all).toContain('Nova galeria');
    expect(all).toContain('Link expirado');

    const overdue = await markup(list({ status: 'prazo_vencido' }));
    expect(overdue).toContain('Ensaio atrasado');
    expect(overdue).not.toContain('Ensaio no prazo');

    // Cliente alheio no filtro não abre a lista dele (resolveClientSelection nega).
    expect(await httpError(list({ cliente: bonsai.ulid }))).toBe(403);
  });

  it('lista vazia diz o próximo passo: criar a primeira, ou limpar os filtros', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const empty = await markup(list());
    expect(empty).toContain('Nenhuma galeria ainda');
    expect(empty).toContain(GALLERY_MESSAGES.agencyEmpty);
    expect(empty).toContain(`/painel/galerias/nova`);

    // Só o cliente escolhido: o próximo passo continua sendo criar (com o cliente já no endereço).
    const ofClient = await markup(list({ cliente: acme.ulid }));
    expect(ofClient).toContain('Nenhuma galeria de Acme Café ainda');
    expect(ofClient).toContain(`/painel/galerias/nova?cliente=${acme.ulid}`);

    const filtered = await markup(list({ cliente: acme.ulid, status: 'closed' }));
    expect(filtered).toContain('Nenhuma galeria com esses filtros');
    expect(filtered).toContain('Limpar filtros');
  });

  it('usuário do cliente que abre as telas da agência vai para o portal', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const gallery = await createGallery({ clientId: acme.id, state: 'published' });
    const clientAdmin = await createUser({ role: RoleName.ClientAdmin, clients: [acme] });
    await signIn(clientAdmin.id);

    await expectRedirect(list(), '/portal');
    await expectRedirect(show(gallery.ulid), '/portal');
    await expectRedirect(NewGalleryPage({ searchParams: Promise.resolve({}) }), '/portal');
  });

  it('página da galeria: cliente alheio dá 403 e inexistente 404; as seis abas abrem para o gestor', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const bonsai = await createClient({ name: 'Bonsai Studio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const gallery = await createGallery({
      clientId: acme.id,
      title: 'Ensaio da clínica',
      state: 'published',
    });
    await createGalleryItem({ gallery, originalFilename: 'IMG_0001.jpg' });
    await createGalleryItem({ gallery, originalFilename: 'IMG_0002.jpg' });
    const { token } = await createGalleryReviewer({ gallery, name: 'Dra. Ana' });
    const foreign = await createGallery({ clientId: bonsai.id, title: 'Galeria alheia' });
    await signIn(gestor.id);

    expect(await httpError(show(foreign.ulid))).toBe(403);
    expect(await httpError(show(MISSING_ULID))).toBe(404);

    const photos = await markup(show(gallery.ulid));
    expect(photos).toContain('Ensaio da clínica');
    expect(photos).toContain('data-testid="gallery-tab-fotos"');
    expect(photos).toContain('IMG_0001.jpg');
    expect(photos).toContain('IMG_0002.jpg');
    for (const label of ['Fotos', 'Pessoas', 'Escolha', 'Entrega', 'Atividade', 'Configurações']) {
      expect(photos).toContain(`>${label}`);
    }

    const people = await markup(show(gallery.ulid, 'pessoas'));
    expect(people).toContain('data-testid="gallery-tab-pessoas"');
    expect(people).toContain('Dra. Ana');
    expect(people).toContain('Adicionar pessoa');

    const selection = await markup(show(gallery.ulid, 'escolha'));
    expect(selection).toContain('data-testid="gallery-tab-escolha"');
    expect(selection).toContain('A escolha ainda não chegou');
    expect(selection).toContain('Registrar escolha pela agência');

    const delivery = await markup(show(gallery.ulid, 'entrega'));
    expect(delivery).toContain('data-testid="gallery-tab-entrega"');
    expect(delivery).toContain('Liberar download');
    expect(delivery).toContain('Enviar fotos editadas');
    expect(delivery).toContain('Nenhuma foto escolhida ainda.');

    const activity = await markup(show(gallery.ulid, 'atividade'));
    expect(activity).toContain('data-testid="gallery-tab-atividade"');
    expect(activity).toContain('Histórico');

    const settings = await markup(show(gallery.ulid, 'configuracoes'));
    expect(settings).toContain('data-testid="gallery-tab-configuracoes"');
    expect(settings).toContain('Dados da galeria');
    expect(settings).toContain("Marca d'água");
    expect(settings).toContain('Encerrar, reativar e excluir');

    // O link da pessoa nunca vai no HTML da agência: copiar e WhatsApp pedem na hora.
    for (const page of [photos, people, selection, delivery, activity, settings]) {
      expect(token).not.toBeNull();
      expect(page).not.toContain(token as string);
    }
  });

  it('criador abre a galeria, mas não publica nem libera: a tela diz a quem pedir', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const criador = await createUser({ role: RoleName.Criador, clients: [acme] });
    const draft = await createGallery({ clientId: acme.id, title: 'Rascunho do criador' });
    await createGalleryItem({ gallery: draft });
    const open = await createGallery({ clientId: acme.id, title: 'Aberta', state: 'published' });
    await signIn(criador.id);

    const draftPage = await markup(show(draft.ulid));
    expect(draftPage).toContain('Rascunho do criador');
    expect(draftPage).toContain(GALLERY_MESSAGES.creatorCannotShare);

    const delivery = await markup(show(open.ulid, 'entrega'));
    expect(delivery).toContain('Peça a um gestor para liberar o download.');
    expect(delivery).not.toContain('Liberar download');
  });

  it('comprovante da rodada abre com quem enviou e as fotos; rodada sem envio dá 404', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const gallery = await createGallery({
      clientId: acme.id,
      title: 'Ensaio entregue',
      state: 'submitted',
    });
    const one = await createGalleryItem({ gallery, originalFilename: 'IMG_1203.jpg' });
    const two = await createGalleryItem({ gallery, originalFilename: 'IMG_1207.jpg' });
    await createGallerySubmission({
      gallery,
      items: [one, two],
      submittedByName: 'Dra. Ana',
      submittedByEmail: 'ana@clinica.test',
    });
    await signIn(gestor.id);

    const page = await markup(receipt(gallery.ulid, String(gallery.round)));
    expect(page).toContain('data-testid="gallery-receipt"');
    expect(page).toContain(`COMPROVANTE DA ESCOLHA · RODADA ${gallery.round}`);
    expect(page).toContain('Dra. Ana');
    expect(page).toContain('IMG_1203.jpg');
    expect(page).toContain('IMG_1207.jpg');
    expect(page).toContain('Imprimir ou salvar em PDF');

    expect(await httpError(receipt(gallery.ulid, '9'))).toBe(404);
    expect(await httpError(receipt(gallery.ulid, 'abc'))).toBe(404);
  });

  it('nova galeria: padrões de 7 dias às 18:00 e 90 dias no fuso do cliente; o cliente do endereço já vem escolhido', async () => {
    // 23/12/2026 10:00 em São Paulo (13:00 UTC).
    const now = new Date('2026-12-23T13:00:00Z');
    expect(newGalleryDefaults(now, 'America/Sao_Paulo')).toEqual({
      dueLocal: '2026-12-30T18:00',
      expiresOn: '2027-03-23',
    });
    // Em Tóquio já é dia 23 às 22:00; o padrão conta do dia de lá.
    expect(newGalleryDefaults(new Date('2026-12-23T13:30:00Z'), 'Asia/Tokyo')).toEqual({
      dueLocal: '2026-12-30T18:00',
      expiresOn: '2027-03-23',
    });

    const acme = await createClient({ name: 'Acme Café' });
    const bonsai = await createClient({ name: 'Bonsai Studio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme, bonsai] });
    await signIn(gestor.id);
    const page = await markup(
      NewGalleryPage({ searchParams: Promise.resolve({ cliente: acme.ulid }) }),
    );
    expect(page).toContain('Acme Café');
    expect(page).toContain('Bonsai Studio');
    expect(page).toMatch(new RegExp(`<option value="${acme.ulid}" selected="">`));
    expect(page).toContain('Criar galeria');
  });

  it('página do cliente: seção Galerias com "Nova galeria" e as últimas galerias dele', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const bonsai = await createClient({ name: 'Bonsai Studio' });
    const owner = await createUser({ role: RoleName.Owner });
    await createGallery({ clientId: acme.id, title: 'Galeria da Acme' });
    await createGallery({ clientId: bonsai.id, title: 'Galeria da Bonsai' });
    await signIn(owner.id);

    const page = await markup(
      ClientPage({
        params: Promise.resolve({ ulid: acme.ulid }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(page).toContain('data-testid="client-galleries"');
    expect(page).toContain('Galeria da Acme');
    expect(page).not.toContain('Galeria da Bonsai');
    expect(page).toContain(`/painel/galerias/nova?cliente=${acme.ulid}`);
    expect(page).toContain('Ver todas');
  });

  it('painel inicial: "Galerias pedindo ação" vazio diz que não há nada; com escolha recebida mostra a galeria', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const empty = await markup(DashboardPage());
    expect(empty).toContain('Galerias pedindo ação');
    expect(empty).toContain(GALLERY_MESSAGES.dashboardEmpty);

    await createGallery({ clientId: acme.id, title: 'Escolha da Acme', state: 'submitted' });
    const withAction = await markup(DashboardPage());
    expect(withAction).toContain('Escolha recebida: falta entregar');
    expect(withAction).toContain('Escolha da Acme');
    expect(withAction).not.toContain(GALLERY_MESSAGES.dashboardEmpty);
  });

  it('painel inicial: quem não abre galerias não vê o bloco', async () => {
    const noRole = await createUser({ role: null });
    await signIn(noRole.id);
    const page = await markup(DashboardPage());
    expect(page).not.toContain('Galerias pedindo ação');
  });

  it('Configurações › Galerias: o owner vê a marca padrão e o logo; o gestor não abre Configurações', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const page = await markup(SettingsPage());
    expect(page).toContain('data-testid="settings-galleries"');
    expect(page).toContain("Marca d'água padrão");
    expect(page).toContain("Logo da marca d'água");

    const gestor = await createUser({ role: RoleName.Gestor });
    await signIn(gestor.id);
    expect(await httpError(SettingsPage())).toBe(403);
  });

  it('número da foto na tela da agência = ordem de posição (o mesmo do CSV, do comprovante e da lista colada)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const gallery = await createGallery({ clientId: acme.id, state: 'published' });
    // Posição invertida em relação ao nome: a grade ordena pelo nome, o número segue a posição.
    await createGalleryItem({ gallery, originalFilename: 'b.jpg', position: 1 });
    await createGalleryItem({ gallery, originalFilename: 'a.jpg', position: 2 });

    const admin = await getGalleryAdmin(await contextFor(gestor), gallery.ulid);
    expect(admin.items.map((item) => [item.filename, item.number])).toEqual([
      ['a.jpg', 2],
      ['b.jpg', 1],
    ]);
    expect(admin.folderUlid).toBeNull();
  });

  it('"Registrar escolha pela agência": número que não existe volta no campo com o que fazer; os certos registram', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const gallery = await createGallery({
      clientId: acme.id,
      state: 'published',
      mode: GalleryMode.Selection,
    });
    const asset = await createMediaAsset({ clientId: acme.id, filename: 'IMG_1203.jpg' });
    await createGalleryItem({ gallery, mediaAsset: asset, position: 1 });
    await createGalleryItem({ gallery, originalFilename: 'IMG_1207.jpg', position: 2 });
    await signIn(gestor.id);

    const form = (pasted: string) => {
      const data = new FormData();
      data.set(A.pasted, pasted);
      data.set(A.reason, 'A cliente mandou a lista pelo WhatsApp.');
      data.set(A.expectedSelectionVersion, String(gallery.selectionVersion));
      return data;
    };

    const wrong = await registerSelectionAction(gallery.ulid, form('1, 7'));
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) {
      expect(wrong.errors[A.pasted]).toEqual([GALLERY_MESSAGES.pasteUnmatched(['7'])]);
      expect(wrong.values?.[A.pasted]).toBe('1, 7');
    }

    const right = await registerSelectionAction(gallery.ulid, form('IMG_1203 e 2'));
    expect(right.ok).toBe(true);
  });

  it('"Excluir galeria" com a caixa de apagar não diz que as fotos continuam na biblioteca', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const closedGallery = async (title: string) => {
      const gallery = await createGallery({
        clientId: acme.id,
        state: 'closed',
        closedAt: new Date(Date.now() - 86_400_000),
        title,
      });
      const asset = await createMediaAsset({ clientId: acme.id, filename: `${title}.jpg` });
      await createGalleryItem({ gallery, mediaAsset: asset, position: 1 });
      return gallery;
    };
    const notice = (redirectTo: string | undefined) =>
      panelNoticeText(new URL(redirectTo ?? '/', 'http://x').searchParams.get('aviso'));
    const form = (title: string, purge: boolean) => {
      const data = new FormData();
      data.set(A.confirmTitle, title);
      if (purge) {
        data.set(A.alsoPurgeMedia, 'on');
      }
      return data;
    };

    const kept = await closedGallery('Ensaio sem apagar');
    const plain = await deleteGalleryAction(kept.ulid, form('Ensaio sem apagar', false));
    expect(plain.ok).toBe(true);
    expect(notice(plain.ok ? plain.redirectTo : undefined)).toBe(
      'Galeria excluída. As fotos continuam na biblioteca do cliente.',
    );

    const purged = await closedGallery('Ensaio apagando');
    const withPurge = await deleteGalleryAction(purged.ulid, form('Ensaio apagando', true));
    expect(withPurge.ok).toBe(true);
    const text = notice(withPurge.ok ? withPurge.redirectTo : undefined);
    expect(text).toBe(GALLERY_MESSAGES.deletedWithPurgeNotice);
    expect(text).not.toContain('continuam na biblioteca do cliente');
  });
});
