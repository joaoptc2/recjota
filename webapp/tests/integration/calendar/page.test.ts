import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import CalendarPage from '@/app/painel/calendario/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { savePostDraft } from '@/server/modules/posts/actions/save-post';
import { PostStatus, PostType, RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachMediaToPost,
  createCampaign,
  createClient,
  createMediaAsset,
  createPost,
  createSocialAccount,
  createUser,
} from '../../helpers/factories';
import { expectRedirect, fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined }),
}));

/**
 * A tela `/painel/calendario` renderizada no servidor com o usuário do
 * cookie (o `Phase2PagesTest` e os `assertSee` do Laravel): cabeçalho,
 * seletor de cliente, barra de navegação, visões, filtros, chips, Lista,
 * Grade, estados vazios e quem pode arrastar.
 */

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

type Element = Parameters<typeof renderToStaticMarkup>[0];

function markup(element: unknown): string {
  return renderToStaticMarkup(element as Element).replaceAll('<!-- -->', '');
}

async function calendar(query: Record<string, string> = {}): Promise<string> {
  return markup(await CalendarPage({ searchParams: Promise.resolve(query) }));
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

/** O trecho do HTML de um dia da grade larga (`<li data-day="…">` até o próximo dia). */
function wideDay(html: string, key: string): string {
  const wide = html.slice(html.indexOf('data-testid="calendar-wide"'));
  const start = wide.indexOf(`data-day="${key}"`);
  if (start < 0) {
    return '';
  }
  const next = wide.indexOf('data-day="', start + 10);
  return wide.slice(start, next < 0 ? undefined : next);
}

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

beforeEach(async () => {
  await resetDb();
  await resetRedis();
});

describe('/painel/calendario', () => {
  it('abre para o gestor com título, "Todos os clientes", seletor, barra, visões e filtros (POSTS-187, POSTS-188, POSTS-190, POSTS-283, TELAS-257)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const bonsai = await createClient({ name: 'Bonsai Studio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme, bonsai] });
    await signIn(gestor.id);

    const html = await calendar({ anchor: '2026-03-15' });
    expect(html).toContain('Calendário');
    expect(html).toContain('Todos os clientes');
    // Seletor com "Todos os clientes" e um item por cliente; troca pelo botão "Ver".
    expect(html).toMatch(/<option value="" selected="">Todos os clientes<\/option>/);
    expect(html).toContain(`<option value="${acme.ulid}">Acme Café</option>`);
    expect(html).toMatch(/<button type="submit"[^>]*>Ver<\/button>/);
    // O seletor mantém a âncora (TELAS-384).
    expect(html).toContain('<input type="hidden" name="anchor" value="2026-03-15"/>');
    expect(html).toContain('aria-label="Período anterior"');
    expect(html).toContain('aria-label="Próximo período"');
    expect(html).toContain('>Hoje</a>');
    expect(html).toContain('data-testid="period-label" aria-live="polite">Março de 2026</h2>');
    // Visões como links; a ativa com aria-current (as quatro também no celular).
    expect(html).toContain('aria-label="Visões do calendário"');
    expect(html).toMatch(/aria-current="page"[^>]*>Mês<\/a>/);
    for (const label of ['Semana', 'Lista', 'Grade']) {
      expect(html).toMatch(
        new RegExp(
          `href="[^"]*view=${label === 'Semana' ? 'semana' : label === 'Lista' ? 'lista' : 'grade'}[^"]*"[^>]*>${label}</a>`,
        ),
      );
    }
    expect(html).toContain('Filtrar por status');
    expect(html).toContain('>Todos os status</option>');
    expect(html).toContain('>Todos os tipos</option>');
    // Sem cliente escolhido, sem filtros de conta e campanha (POSTS-096).
    expect(html).not.toContain('Filtrar por conta');
    expect(html).not.toContain('Filtrar por campanha');
    expect(html).toContain('Cada post aparece no dia e na hora do fuso do seu cliente');
    // Cabeçalho da grade do mês de segunda a domingo.
    expect(html).toMatch(/>Seg<\/div><div[^>]*>Ter<\/div>[\s\S]*>Dom<\/div>/);
    // Mês desktop sem posts: o estado vazio aparece também acima da grade (TELAS-392).
    expect(html).toContain('Nenhum post neste período');
    expect(html).toContain(
      'Use as setas para navegar, ou crie um post para o calendário começar a encher.',
    );
  });

  it('cliente escolhido: subtítulo, filtros de conta e campanha, chip com hora, texto, dica e puxador (POSTS-191, TELAS-136)', async () => {
    const acme = await createClient({ name: 'Acme Café', timezone: 'America/Sao_Paulo' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const account = await createSocialAccount({ clientId: acme.id, username: 'acmecafe' });
    await createCampaign({ clientId: acme.id, name: 'Lançamento março' });
    const post = await createPost({
      clientId: acme.id,
      socialAccountId: account.id,
      state: 'awaitingClient',
      caption: 'Chegou a nova linha. Deslize para ver tudo.',
      scheduledAt: new Date('2026-03-10T21:00:00Z'),
    });
    const published = await createPost({
      clientId: acme.id,
      state: 'published',
      caption: 'Obrigado por mais um mês.',
      scheduledAt: new Date('2026-03-05T13:00:00Z'),
    });
    await signIn(gestor.id);

    const html = await calendar({ cliente: acme.ulid, anchor: '2026-03-15' });
    expect(html).toContain('Acme Café');
    // Um cliente só: sem seletor (POSTS-240).
    expect(html).not.toContain('Todos os clientes</option>');
    expect(html).toContain('Filtrar por conta');
    expect(html).toContain('>Todas as contas</option>');
    expect(html).toContain(`<option value="${account.ulid}">@acmecafe</option>`);
    expect(html).toContain('>Todas as campanhas</option>');
    expect(html).toContain('>Lançamento março</option>');
    expect(html).toContain('Dias e horas no fuso do cliente (horário de Brasília).');

    const day = wideDay(html, '2026-03-10');
    expect(day).toContain(`href="/painel/posts/${post.ulid}"`);
    expect(day).toContain('title="10/03/2026 18:00 — Aguardando cliente"');
    expect(day).toContain('18:00 Chegou a nova linha. D...');
    expect(day).toContain('<span class="sr-only">, Aguardando cliente</span>');
    expect(day).toContain(
      'aria-label="Reagendar “Chegou a nova linha. Deslize para ver tudo.” (10/03/2026 18:00)"',
    );
    expect(day).toContain('aria-roledescription="botão arrastável"');
    // Publicado não tem puxador (POSTS-099).
    const publishedDay = wideDay(html, '2026-03-05');
    expect(publishedDay).toContain(`href="/painel/posts/${published.ulid}"`);
    expect(publishedDay).not.toContain('data-move-handle');
    // Dias de fora do mês e o dia de hoje não dependem de opacidade no texto dos chips.
    expect(wideDay(html, '2026-02-23')).toContain('segunda-feira, 23 de fevereiro de 2026');
  });

  it('criador vê o calendário sem puxadores (sem posts.schedule, POSTS-159, TELAS-101)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const criador = await createUser({ role: RoleName.Criador, clients: [acme] });
    await createPost({ clientId: acme.id, scheduledAt: new Date('2026-03-10T21:00:00Z') });
    await signIn(criador.id);
    const html = await calendar({ anchor: '2026-03-15' });
    expect(html).toContain('18:00 Legenda de teste');
    expect(html).not.toContain('data-move-handle');
    // Com um cliente só, o calendário abre nele (divergência de POSTS-240), e o criador,
    // que cria posts, tem o "Novo post" já com o cliente.
    expect(html).toContain(`href="/painel/posts/novo?cliente=${acme.ulid}"`);
    expect(html).toContain('Dias e horas no fuso do cliente');
  });

  it('Lista: cabeçalho do dia em pt-BR, miniatura, "{HH:MM} · {tipo} · {@conta ou conta a definir}" e selo (POSTS-193, TELAS-138)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const bonsai = await createClient({ name: 'Bonsai Studio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme, bonsai] });
    const media = await createMediaAsset({
      clientId: acme.id,
      localThumbPath: 'clients/1/derivados/a-thumb.webp',
    });
    const post = await createPost({
      clientId: acme.id,
      type: PostType.Reel,
      caption: null,
      scheduledAt: new Date('2026-04-01T13:30:00Z'),
    });
    await attachMediaToPost(post, media);
    await signIn(gestor.id);

    const html = await calendar({ view: 'lista', anchor: '2026-04-01' });
    expect(html).toContain('Abril de 2026');
    // Texto normal no HTML; maiúsculas só pelo CSS (POSTS-327).
    expect(html).toMatch(/class="[^"]*uppercase[^"]*">qua, 01 de abril/);
    expect(html).toContain(`src="/api/midia/${media.ulid}/miniatura"`);
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('10:30 · Reel · conta a definir');
    expect(html).toContain('>Rascunho</span>');
    // Visão agregada: o nome do cliente na linha (divergência de POSTS-329).
    expect(html).toContain('Acme Café</span><span class="block text-sm font-medium">Reel</span>');
  });

  it('Lista e Grade vazias dizem o próximo passo; com filtro, "Limpar filtros" (POSTS-194, POSTS-195)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    await signIn(gestor.id);
    const list = await calendar({ view: 'lista', anchor: '2026-04-01' });
    expect(list).toContain('Nenhum post neste período');
    expect(list).toContain('>Novo post</a>');
    const grid = await calendar({ view: 'grade', anchor: '2026-04-01' });
    expect(grid).toContain('Nada publicado ainda');
    expect(grid).toContain(
      'A grade simula o perfil do Instagram e mostra apenas o que já foi publicado.',
    );
    expect(grid).toContain('Novembro de 2025 a abril de 2026');
    const filtered = await calendar({ view: 'lista', anchor: '2026-04-01', status: 'published' });
    expect(filtered).toContain('Nenhum post com estes filtros neste período');
    expect(filtered).toContain('>Limpar filtros</a>');
  });

  it('Grade: quadrados com a miniatura, "❏" com mais de uma mídia e o nome do link com a data (POSTS-195, TELAS-139)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const first = await createMediaAsset({
      clientId: acme.id,
      localThumbPath: 'clients/1/derivados/b-thumb.webp',
    });
    const second = await createMediaAsset({ clientId: acme.id });
    const post = await createPost({
      clientId: acme.id,
      state: 'published',
      type: PostType.Carousel,
      caption: 'Carrossel publicado',
      publishedAt: new Date('2026-03-20T15:00:00Z'),
    });
    await attachMediaToPost(post, first);
    await attachMediaToPost(post, second);
    await signIn(gestor.id);
    const html = await calendar({ cliente: acme.ulid, view: 'grade', anchor: '2026-03-25' });
    expect(html).toContain('data-testid="feed-grid"');
    expect(html).toContain('aria-label="Publicado em 20/03/2026: Carrossel publicado"');
    expect(html).toContain('title="20/03/2026"');
    expect(html).toContain('❏');
    expect(html).toContain(`src="/api/midia/${first.ulid}/miniatura"`);
  });

  it('aceite da Fase 2: carrossel de 5 imagens agendado para 15/03 18:00 aparece no dia 15 do calendário (POSTS-265, TELAS-302)', async () => {
    const acme = await createClient({ name: 'Acme Café', timezone: 'America/Sao_Paulo' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const account = await createSocialAccount({ clientId: acme.id, username: 'acmecafe' });
    const media = [];
    for (let i = 0; i < 5; i++) {
      media.push(await createMediaAsset({ clientId: acme.id }));
    }
    const { post } = await savePostDraft(
      await contextFor(gestor),
      {
        clientUlid: acme.ulid,
        type: PostType.Carousel,
        caption: 'Carrossel de cinco',
        socialAccount: account.ulid,
        scheduledAt: '2026-03-15T18:00',
        media: media.map((asset) => asset.ulid),
      },
      { mode: 'save' },
    );
    expect(post.scheduledAt?.toISOString()).toBe('2026-03-15T21:00:00.000Z');
    await signIn(gestor.id);

    const html = await calendar({ cliente: acme.ulid, anchor: '2026-03-01' });
    expect(wideDay(html, '2026-03-15')).toContain('title="15/03/2026 18:00 — Rascunho"');
    expect(wideDay(html, '2026-03-16')).not.toContain(post.ulid);
    expect(html).toContain('15/03/2026 18:00');
  });

  it('sem cliente atribuído: o estado vazio diz o que fazer; o owner sem clientes vai para Clientes', async () => {
    const lonely = await createUser({ role: RoleName.Criador });
    await signIn(lonely.id);
    const html = await calendar();
    expect(html).toContain('Nenhum cliente atribuído a você');
    expect(html).not.toContain('data-testid="calendar-toolbar"');

    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const ownerHtml = await calendar();
    expect(ownerHtml).toContain('Nenhum cliente cadastrado');
    expect(ownerHtml).toContain('href="/painel/clientes"');
  });

  it('usuário do portal vai para /portal; cliente alheio na URL → 403 (POSTS-147, POSTS-164)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [acme] });
    await signIn(viewer.id);
    await expectRedirect(calendar(), '/portal');

    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const foreign = await createClient({ name: 'Outro' });
    await signIn(gestor.id);
    expect(await httpError(calendar({ cliente: foreign.ulid }))).toBe(403);
    expect(await httpError(calendar({ cliente: '01J0000000000000000000000Z' }))).toBe(404);
    // Status inexistente não quebra a tela (POSTS-315).
    expect(
      await calendar({ status: `${PostStatus.Published}\u0000`, anchor: 'next monday' }),
    ).toContain('Calendário');
  });
});
