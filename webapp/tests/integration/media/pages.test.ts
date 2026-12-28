import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import MediaPage from '@/app/painel/biblioteca/page';
import ClientsPage from '@/app/painel/clientes/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { createMediaFolder } from '@/server/modules/media/actions/folders';
import { MediaProcessingStatus, RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createMediaAsset, createUser } from '../../helpers/factories';
import { expectRedirect, fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
// Componentes cliente com useRouter (grade, envio, pastas) fora do roteador do Next.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined }),
}));

/**
 * A tela `/painel/biblioteca` renderizada no servidor com o usuário do
 * cookie (o `Phase2PagesTest`/`MediaLibraryTest` do Laravel com
 * `assertSee`): textos, grade, estados vazios, permissões e 403/404.
 */

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

function render(query: Record<string, string> = {}) {
  return MediaPage({ searchParams: Promise.resolve(query) });
}

async function html(query: Record<string, string> = {}): Promise<string> {
  return renderToStaticMarkup((await render(query)) as Parameters<typeof renderToStaticMarkup>[0]);
}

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

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

describe('tela /painel/biblioteca', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('abre com o título, o cliente, a barra e a grade com a miniatura autenticada (MIDIA-189 a MIDIA-194, MIDIA-336, TELAS-140, TELAS-141, TELAS-257)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    await createClient({ name: 'Bonsai Studio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const asset = await createMediaAsset({
      clientId: acme.id,
      filename: 'campanha-verão.jpg',
      localThumbPath: 'x-thumb.webp',
      localPreviewPath: 'x-preview.webp',
    });
    const video = await createMediaAsset({ clientId: acme.id, kind: 'video', videoSeconds: 42 });
    await signIn(gestor.id);

    const page = await html();
    expect(page).toContain('Biblioteca');
    expect(page).toContain('Acme Café');
    // Gestor de um cliente só: sem seletor de cliente.
    expect(page).not.toContain('Bonsai Studio');
    expect(page).toContain('placeholder="nome do arquivo"');
    for (const option of ['Todos', 'Imagens', 'Vídeos']) {
      expect(page).toContain(`>${option}</option>`);
    }
    expect(page).toContain('Enviar arquivos');
    expect(page).toContain(
      'accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime"',
    );
    expect(page).toContain(`src="/api/midia/${asset.ulid}/miniatura"`);
    expect(page).toContain('alt="campanha-verão.jpg"');
    expect(page).toContain('loading="lazy"');
    expect(page).toContain('1080×1350 · 1,1 MB');
    expect(page).toContain('vídeo · 0:42');
    expect(page).toContain(`Selecionar ${video.filename}`);
    expect(page).toContain('Mover para');
    expect(page).toContain('Excluir');
    expect(page).toContain('Nova pasta');
    // Desde o passo C3: o seletor da nuvem (sem conexão, o gestor vê "Conectar …").
    expect(page).not.toContain('chega na próxima');
    expect(page).toContain('data-testid="seletor-nuvem"');
    expect(page).toContain('Conectar Google Drive');
    expect(page).toContain('Conectar OneDrive');
  });

  it('owner com vários clientes vê o seletor; ?cliente= troca o cliente (MIDIA-029, MIDIA-189)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const bonsai = await createClient({ name: 'Bonsai Studio' });
    await createMediaAsset({ clientId: bonsai.id, filename: 'bonsai.png', mimeType: 'image/png' });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const first = await html();
    expect(first).toContain('<label for="seletor-cliente" class="sr-only">Cliente</label>');
    expect(first).toContain(`value="${acme.ulid}"`);
    expect(first).toContain('Nenhum arquivo aqui ainda');

    const other = await html({ cliente: bonsai.ulid });
    expect(other).toContain('bonsai.png');
    expect(other).not.toContain('Nenhum arquivo aqui ainda');
  });

  it('criador: envia, move e cria pastas, mas não exclui nem vê "Conectar" da nuvem (MIDIA-177, MIDIA-254, TELAS-100, TELAS-237)', async () => {
    const client = await createClient();
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    await createMediaAsset({ clientId: client.id });
    await signIn(criador.id);

    const page = await html();
    expect(page).toContain('Enviar arquivos');
    expect(page).toContain('Mover para');
    expect(page).toContain('Nova pasta');
    expect(page).not.toContain('Excluir');
    // Sem conexão e sem poder conectar, o seletor da nuvem não aparece (como no Blade).
    expect(page).not.toContain('data-testid="seletor-nuvem"');
    expect(page).not.toContain('Conectar Google Drive');
  });

  it('estados vazios: biblioteca vazia, pasta vazia e busca sem resultado dizem o próximo passo (MIDIA-193, MIDIA-341, TELAS-142)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const empty = await html();
    expect(empty).toContain('Nenhum arquivo aqui ainda');
    // Desde o passo C3 o vazio cita a nuvem, como o Blade (MIDIA-193).
    expect(empty).toContain(
      'Envie imagens e vídeos pelo botão &quot;Enviar arquivos&quot; ou escolha do Google Drive / OneDrive do cliente. O original fica fora da área pública; a interface usa apenas miniaturas.',
    );

    const { folder } = await createMediaFolder(await contextFor(owner), {
      clientUlid: client.ulid,
      parentUlid: null,
      name: 'Campanha de Natal',
    });
    await createMediaAsset({ clientId: client.id, filename: 'foto.jpg' });

    const inFolder = await html({ pasta: folder.ulid });
    expect(inFolder).toContain('Nenhum arquivo nesta pasta');
    expect(inFolder).toContain('Envie arquivos com esta pasta aberta');
    expect(inFolder).toContain('Campanha de Natal');

    const search = await html({ busca: 'inexistente', tipo: 'video' });
    expect(search).toContain('Nenhum arquivo encontrado');
    expect(search).toContain(
      'Não há vídeos com &quot;inexistente&quot; no nome nesta biblioteca. Limpe a busca ou troque o tipo para ver tudo.',
    );
    const onlyType = await html({ tipo: 'imagem', pasta: folder.ulid });
    expect(onlyType).toContain('Não há imagens na pasta &quot;Campanha de Natal&quot;.');
    expect(search).toContain(`href="/painel/biblioteca?cliente=${client.ulid}"`);
    expect(search).toContain('Limpar a busca');
    expect(search).not.toContain('Nenhum arquivo aqui ainda');
  });

  it('mídia processando aparece com o estado; paginação em pt-BR com 24 por página (MIDIA-030, TELAS-238)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await createMediaAsset({
      clientId: client.id,
      filename: 'chegando.jpg',
      processingStatus: MediaProcessingStatus.Pending,
    });
    for (let index = 0; index < 25; index++) {
      await createMediaAsset({
        clientId: client.id,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)),
      });
    }
    await signIn(owner.id);

    const page = await html();
    expect(page).toContain('Processando…');
    expect(page).toContain('Mostrando 1–24 de 26');
    expect(page).toContain('Próxima');
    expect(page).toContain(`href="/painel/biblioteca?cliente=${client.ulid}&amp;pagina=2"`);
    expect(page.match(/data-testid="media-item"/g)).toHaveLength(24);

    const second = await html({ pagina: '2' });
    expect(second).toContain('Mostrando 25–26 de 26');
  });

  it('sem cliente → Clientes com o erro; cliente alheio 403; inexistente 404; portal vai para /portal (MIDIA-128, MIDIA-184, MIDIA-273, TELAS-054)', async () => {
    const acme = await createClient();
    const other = await createClient();
    const criadorSemCliente = await createUser({ role: RoleName.Criador });
    await signIn(criadorSemCliente.id);
    await expectRedirect(render(), '/painel/clientes?erro=sem-cliente-biblioteca');
    const clients = renderToStaticMarkup(
      (await ClientsPage({
        searchParams: Promise.resolve({ erro: 'sem-cliente-biblioteca' }),
      })) as Parameters<typeof renderToStaticMarkup>[0],
    );
    expect(clients).toContain(
      'Você precisa de ao menos um cliente atribuído para usar a biblioteca.',
    );
    expect(clients).toContain('Nenhum cliente atribuído a você');

    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    await signIn(gestor.id);
    expect(await httpError(render({ cliente: other.ulid }))).toBe(403);
    expect(await httpError(render({ cliente: '01JZZZZZZZZZZZZZZZZZZZZZZZ' }))).toBe(404);
    // Malformado também é 404 (no Laravel, `firstWhere` nulo → 404, MIDIA-029); vazio abre o primeiro.
    expect(await httpError(render({ cliente: 'abc' }))).toBe(404);
    expect(await html({ cliente: '' })).toContain('Biblioteca');

    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [acme] });
    await signIn(portal.id);
    await expectRedirect(render(), '/portal');
  });
});
