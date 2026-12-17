import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateMetadata as approvalsMetadata } from '@/app/painel/aprovacoes/page';
import { generateMetadata as libraryMetadata } from '@/app/painel/biblioteca/page';
import { generateMetadata as newBriefMetadata } from '@/app/painel/briefings/novo/page';
import { generateMetadata as briefsMetadata } from '@/app/painel/briefings/page';
import { generateMetadata as eventMetadata } from '@/app/painel/calendario/eventos/[ulid]/page';
import { generateMetadata as newEventMetadata } from '@/app/painel/calendario/eventos/novo/page';
import { generateMetadata as calendarMetadata } from '@/app/painel/calendario/page';
import { generateMetadata as editCampaignMetadata } from '@/app/painel/campanhas/[ulid]/editar/page';
import { generateMetadata as newCampaignMetadata } from '@/app/painel/campanhas/nova/page';
import { generateMetadata as campaignsMetadata } from '@/app/painel/campanhas/page';
import { generateMetadata as clientEditMetadata } from '@/app/painel/clientes/[ulid]/editar/page';
import { generateMetadata as clientMetadata } from '@/app/painel/clientes/[ulid]/page';
import { generateMetadata as newClientMetadata } from '@/app/painel/clientes/novo/page';
import { generateMetadata as clientsMetadata } from '@/app/painel/clientes/page';
import { generateMetadata as settingsMetadata } from '@/app/painel/configuracoes/page';
import { generateMetadata as integrationsMetadata } from '@/app/painel/integracoes/page';
import { generateMetadata as editPostMetadata } from '@/app/painel/posts/[ulid]/editar/page';
import { generateMetadata as postMetadata } from '@/app/painel/posts/[ulid]/page';
import { generateMetadata as newPostMetadata } from '@/app/painel/posts/novo/page';
import { generateMetadata as reportsMetadata } from '@/app/painel/relatorios/page';
import { generateMetadata as tasksMetadata } from '@/app/painel/tarefas/page';
import { generateMetadata as portalApprovalsMetadata } from '@/app/portal/aprovacoes/page';
import { generateMetadata as portalReportsMetadata } from '@/app/portal/relatorios/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { calendarEvents, clients, posts, tasks } from '@/server/db/schema';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { loadEventPage } from '@/server/modules/calendar-events/queries';
import { loadClientDetailPage, loadClientEditPage } from '@/server/modules/clients/queries';
import { loadPortalPostPage } from '@/server/modules/portal/queries';
import { loadPostDetailPage } from '@/server/modules/posts/queries';
import { loadTaskBoard } from '@/server/modules/tasks/queries';
import { RoleName, UserType } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createCampaign, createClient, createPost, createUser } from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Título da aba das páginas com `generateMetadata` que podem negar acesso
 * (pendência do D2): no 403, o título da página de acesso negado — antes o
 * `forbidden()` saía do `generateMetadata` e o Next resolvia os metadados
 * pela convenção do not-found ("Página não encontrada"). No 404, o
 * `notFound()` continua saindo de lá (o título do `not-found.tsx`). E a
 * leitura da página e a do `generateMetadata` são uma só por requisição
 * (pendência METADATA-DUPLA).
 */

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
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

// `forbidden()` do Next 16 (experimental.authInterrupts, ligado no next.config.ts).
beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});
afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

const MISSING = '01J0000000000000000000000Z';
const FORBIDDEN_TITLE = { title: 'Você não tem acesso a isto' };

describe('título da aba no 403 e no 404 (generateMetadata)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('cliente, editar cliente e evento: o próprio título; de outro cliente, o do acesso negado; inexistente, 404', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const foreign = await createClient({ name: 'Cliente Alheio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const [own, alien] = await getDb()
      .insert(calendarEvents)
      .values([
        {
          clientId: acme.id,
          title: 'Reunião de pauta',
          startsAt: new Date('2027-03-10T17:00:00Z'),
        },
        {
          clientId: foreign.id,
          title: 'Evento alheio',
          startsAt: new Date('2027-03-10T17:00:00Z'),
        },
      ])
      .returning();
    await signIn(gestor.id);

    const params = (ulid: string) => ({ params: Promise.resolve({ ulid }) });
    expect(await clientMetadata(params(acme.ulid))).toEqual({ title: 'Acme Café' });
    expect(await clientMetadata(params(foreign.ulid))).toEqual(FORBIDDEN_TITLE);
    expect(await httpError(clientMetadata(params(MISSING)))).toBe(404);

    expect(await clientEditMetadata(params(acme.ulid))).toEqual({ title: 'Editar Acme Café' });
    expect(await clientEditMetadata(params(foreign.ulid))).toEqual(FORBIDDEN_TITLE);
    expect(await httpError(clientEditMetadata(params(MISSING)))).toBe(404);

    expect(await eventMetadata(params(own?.ulid ?? ''))).toEqual({ title: 'Reunião de pauta' });
    expect(await eventMetadata(params(alien?.ulid ?? ''))).toEqual(FORBIDDEN_TITLE);
    expect(await httpError(eventMetadata(params(MISSING)))).toBe(404);

    // Editar exige `update`: o criador vinculado vê o cliente, mas não a edição (403).
    const criador = await createUser({ role: RoleName.Criador, clients: [acme] });
    await signIn(criador.id);
    expect(await clientMetadata(params(acme.ulid))).toEqual({ title: 'Acme Café' });
    expect(await clientEditMetadata(params(acme.ulid))).toEqual(FORBIDDEN_TITLE);
  });
});

describe('título da aba no 403 e no 404 das páginas que tinham metadata fixo (B-26)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  const byUlid = (ulid: string) => ({ params: Promise.resolve({ ulid }) });
  const byQuery = (query: Record<string, string>) => ({ searchParams: Promise.resolve(query) });

  it('post, editar post e editar campanha: o título da página; de outro cliente, o do acesso negado; inexistente, 404', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const foreign = await createClient({ name: 'Cliente Alheio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const ownPost = await createPost({ clientId: acme.id });
    const alienPost = await createPost({ clientId: foreign.id });
    const ownCampaign = await createCampaign({ clientId: acme.id });
    const alienCampaign = await createCampaign({ clientId: foreign.id });
    await signIn(gestor.id);

    expect(await postMetadata(byUlid(ownPost.ulid))).toEqual({ title: 'Post' });
    expect(await postMetadata(byUlid(alienPost.ulid))).toEqual(FORBIDDEN_TITLE);
    expect(await httpError(postMetadata(byUlid(MISSING)))).toBe(404);

    expect(await editPostMetadata(byUlid(ownPost.ulid))).toEqual({ title: 'Editar post' });
    expect(await editPostMetadata(byUlid(alienPost.ulid))).toEqual(FORBIDDEN_TITLE);
    expect(await httpError(editPostMetadata(byUlid(MISSING)))).toBe(404);

    expect(await editCampaignMetadata(byUlid(ownCampaign.ulid))).toEqual({
      title: 'Editar campanha',
    });
    expect(await editCampaignMetadata(byUlid(alienCampaign.ulid))).toEqual(FORBIDDEN_TITLE);
    expect(await httpError(editCampaignMetadata(byUlid(MISSING)))).toBe(404);
  });

  it('páginas com ?cliente=: o próprio cliente abre com o título; o alheio, o do acesso negado; o inexistente, 404', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const foreign = await createClient({ name: 'Cliente Alheio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    await signIn(gestor.id);

    const pages: Array<[string, (props: ReturnType<typeof byQuery>) => Promise<unknown>]> = [
      ['Novo post', newPostMetadata],
      ['Biblioteca', libraryMetadata],
      ['Tarefas', tasksMetadata],
      ['Calendário', calendarMetadata],
      ['Aprovações', approvalsMetadata],
      ['Campanhas', campaignsMetadata],
      ['Nova campanha', newCampaignMetadata],
      ['Briefings', briefsMetadata],
      ['Novo briefing', newBriefMetadata],
      ['Novo evento', newEventMetadata],
    ];
    for (const [title, metadata] of pages) {
      expect(await metadata(byQuery({ cliente: acme.ulid })), title).toEqual({ title });
      expect(await metadata(byQuery({})), title).toEqual({ title });
      expect(await metadata(byQuery({ cliente: foreign.ulid })), title).toEqual(FORBIDDEN_TITLE);
      expect(await httpError(metadata(byQuery({ cliente: MISSING }))), title).toBe(404);
    }
  });

  it('telas de índice e o Novo post autorizam sem registro: sem papel, todas dão o acesso negado; com o papel, o próprio título (AUTH-176)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const roleless = await createUser({ type: UserType.Agency });

    const pages: Array<[string, (props: ReturnType<typeof byQuery>) => Promise<unknown>]> = [
      ['Clientes', () => clientsMetadata()],
      ['Aprovações', approvalsMetadata],
      ['Calendário', calendarMetadata],
      ['Biblioteca', libraryMetadata],
      ['Tarefas', tasksMetadata],
      ['Campanhas', campaignsMetadata],
      ['Briefings', briefsMetadata],
      ['Relatórios', reportsMetadata],
      ['Novo post', newPostMetadata],
    ];
    await signIn(gestor.id);
    for (const [title, metadata] of pages) {
      expect(await metadata(byQuery({})), title).toEqual({ title });
    }
    await signIn(roleless.id);
    for (const [title, metadata] of pages) {
      expect(await metadata(byQuery({})), title).toEqual(FORBIDDEN_TITLE);
      expect(await metadata(byQuery({ cliente: acme.ulid })), title).toEqual(FORBIDDEN_TITLE);
    }
  });

  it('áreas do papel: Configurações e Novo cliente negam para a gestora; Integrações, para a criadora; o usuário do cliente sem papel não abre Aprovações nem Relatórios do portal (TELAS-419)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const criador = await createUser({ role: RoleName.Criador, clients: [acme] });
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [acme] });
    const roleless = await createUser({ type: UserType.Client });

    await signIn(owner.id);
    expect(await settingsMetadata()).toEqual({ title: 'Configurações' });
    expect(await newClientMetadata()).toEqual({ title: 'Novo cliente' });
    expect(await integrationsMetadata()).toEqual({ title: 'Integrações' });
    expect(await reportsMetadata(byQuery({}))).toEqual({ title: 'Relatórios' });
    expect(await clientsMetadata()).toEqual({ title: 'Clientes' });

    await signIn(gestor.id);
    expect(await settingsMetadata()).toEqual(FORBIDDEN_TITLE);
    expect(await newClientMetadata()).toEqual(FORBIDDEN_TITLE);
    expect(await reportsMetadata(byQuery({}))).toEqual({ title: 'Relatórios' });

    await signIn(criador.id);
    expect(await integrationsMetadata()).toEqual(FORBIDDEN_TITLE);
    expect(await settingsMetadata()).toEqual(FORBIDDEN_TITLE);

    await signIn(approver.id);
    expect(await portalApprovalsMetadata(byQuery({}))).toEqual({ title: 'Aprovações' });
    expect(await portalReportsMetadata(byQuery({}))).toEqual({ title: 'Relatórios' });

    await signIn(roleless.id);
    expect(await portalApprovalsMetadata(byQuery({}))).toEqual(FORBIDDEN_TITLE);
    expect(await portalReportsMetadata(byQuery({}))).toEqual(FORBIDDEN_TITLE);
  });
});

describe('uma leitura por requisição para a página e o generateMetadata', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('o mesmo contexto recebe a mesma leitura (sem consultar de novo); outro contexto lê de novo, com a policy', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [acme] });
    const post = await createPost({ clientId: acme.id, state: 'awaitingClient' });
    const [event] = await getDb()
      .insert(calendarEvents)
      .values({ clientId: acme.id, title: 'Pauta', startsAt: new Date('2027-03-10T17:00:00Z') })
      .returning();
    const ctx = await contextFor(gestor);
    const clientCtx = await contextFor(approver);

    const first = await loadPortalPostPage(clientCtx, post.ulid);
    const detail = await loadClientDetailPage(ctx, acme.ulid);
    const edit = await loadClientEditPage(ctx, acme.ulid);
    const page = await loadEventPage(ctx, event?.ulid ?? '');

    // Some tudo do banco: a segunda chamada da mesma requisição não consulta de novo.
    await getDb().update(posts).set({ deletedAt: new Date() }).where(eq(posts.id, post.id));
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, acme.id));
    expect(await loadPortalPostPage(clientCtx, post.ulid)).toBe(first);
    expect(await loadClientDetailPage(ctx, acme.ulid)).toBe(detail);
    expect(await loadClientEditPage(ctx, acme.ulid)).toBe(edit);
    expect(await loadEventPage(ctx, event?.ulid ?? '')).toBe(page);

    // Outra requisição (outro contexto) lê de novo e vê o banco atual.
    await expect(loadPortalPostPage(await contextFor(approver), post.ulid)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(loadClientDetailPage(await contextFor(gestor), acme.ulid)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('páginas por ULID e por query string (B-26): a mesma leitura na mesma requisição, também com as chaves em outra ordem; outra query lê de novo', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const post = await createPost({ clientId: acme.id });
    const ctx = await contextFor(gestor);

    const detail = await loadPostDetailPage(ctx, post.ulid);
    const board = await loadTaskBoard(ctx, { cliente: acme.ulid, mine: '1' });
    await getDb()
      .insert(tasks)
      .values({ clientId: acme.id, title: 'Tarefa nova', assigneeId: gestor.id });
    await getDb().update(posts).set({ deletedAt: new Date() }).where(eq(posts.id, post.id));

    expect(await loadPostDetailPage(ctx, post.ulid)).toBe(detail);
    // Mesmo conteúdo em outro objeto, com as chaves em outra ordem e uma ausente: a mesma leitura.
    expect(await loadTaskBoard(ctx, { mine: '1', aviso: undefined, cliente: acme.ulid })).toBe(
      board,
    );
    // Outra query (outro filtro) é outra leitura, e vê a tarefa nova.
    const all = await loadTaskBoard(ctx, { cliente: acme.ulid });
    expect(all).not.toBe(board);
    await expect(loadPostDetailPage(await contextFor(gestor), post.ulid)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('a negativa também é a mesma nas duas chamadas (o 403 não vira acesso na segunda)', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const foreign = await createClient({ name: 'Cliente Alheio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });
    const ctx = await contextFor(gestor);
    const first = loadClientDetailPage(ctx, foreign.ulid);
    await expect(first).rejects.toBeInstanceOf(ForbiddenError);
    expect(loadClientDetailPage(ctx, foreign.ulid)).toBe(first);
  });
});
