import { eq } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import PortalCalendarPage, {
  generateMetadata as portalCalendarMetadata,
} from '@/app/portal/calendario/page';
import PortalLayout from '@/app/portal/layout';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import { ForbiddenError } from '@/server/lib/errors';
import { getPortalCalendar } from '@/server/modules/portal/calendar';
import { PostStatus, RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createApproval, createClient, createPost, createUser } from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/portal/calendario',
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined }),
}));

/**
 * Calendário do portal (`/portal/calendario`; Fase 1, ARQUITETURA §34): a leitura contra o banco
 * de verdade (tenancy, status escondidos do cliente, fuso de cada cliente, mês da URL, contador)
 * e a página renderizada como o Next a entrega.
 */

type Element = Parameters<typeof renderToStaticMarkup>[0];

function markup(element: unknown): string {
  return renderToStaticMarkup(element as Element).replaceAll('<!-- -->', '');
}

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

/** "Hoje" fixo: 15/03/2026, meio-dia UTC. */
const NOW = new Date('2026-03-15T12:00:00Z');
const at = (iso: string) => new Date(iso);

beforeAll(() => {
  // `forbidden()` do Next só funciona com a opção ligada (`next.config.ts`).
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

beforeEach(async () => {
  await resetDb();
  await resetRedis();
});

describe('calendário do portal: leitura (tenancy, status, fuso, mês)', () => {
  it('só os clientes do usuário, sem rascunho nem revisão interna, com a situação no vocabulário do cliente', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const other = await createClient({ name: 'Outra Marca' });
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [{ client: acme }] });
    const visible = {
      awaiting: await createPost({
        clientId: acme.id,
        state: 'awaitingClient',
        caption: 'Aguardando',
        scheduledAt: at('2026-03-10T15:00:00Z'),
      }),
      changes: await createPost({
        clientId: acme.id,
        status: PostStatus.ChangesRequested,
        caption: 'Ajustes',
        scheduledAt: at('2026-03-11T15:00:00Z'),
      }),
      approved: await createPost({
        clientId: acme.id,
        state: 'approved',
        caption: 'Aprovado',
        scheduledAt: at('2026-03-12T15:00:00Z'),
      }),
      scheduled: await createPost({
        clientId: acme.id,
        state: 'scheduled',
        caption: 'Agendado',
        scheduledAt: at('2026-03-13T15:00:00Z'),
      }),
      published: await createPost({
        clientId: acme.id,
        state: 'published',
        caption: 'Publicado',
        scheduledAt: at('2026-03-14T15:00:00Z'),
        publishedAt: at('2026-03-14T16:00:00Z'),
      }),
    };
    const draft = await createPost({
      clientId: acme.id,
      state: 'draft',
      caption: 'Rascunho',
      scheduledAt: at('2026-03-16T15:00:00Z'),
    });
    const review = await createPost({
      clientId: acme.id,
      state: 'inReview',
      caption: 'Revisão',
      scheduledAt: at('2026-03-17T15:00:00Z'),
    });
    const foreign = await createPost({
      clientId: other.id,
      state: 'approved',
      caption: 'De outro',
      scheduledAt: at('2026-03-12T15:00:00Z'),
    });
    const deleted = await createPost({
      clientId: acme.id,
      state: 'approved',
      scheduledAt: at('2026-03-18T15:00:00Z'),
      deletedAt: new Date(),
    });

    const page = await getPortalCalendar(await contextFor(viewer), { mes: '2026-03' }, NOW);
    expect(page.hasClients).toBe(true);
    expect(page.monthLabel).toBe('Março de 2026');
    const ulids = page.posts.map((post) => post.ulid);
    expect(ulids).toEqual(Object.values(visible).map((post) => post.ulid));
    for (const hidden of [draft, review, foreign, deleted]) {
      expect(ulids).not.toContain(hidden.ulid);
    }
    expect(page.posts.map((post) => post.statusLabel)).toEqual([
      'Aguardando você',
      'Ajustes pedidos',
      'Aprovado',
      'Agendado',
      'Publicado',
    ]);
    const [first] = page.posts;
    expect(first).toMatchObject({
      href: `/portal/posts/${visible.awaiting.ulid}`,
      dayKey: '2026-03-10',
      timeLabel: '12:00',
      statusClasses: PostStatus.badgeClasses(PostStatus.AwaitingClient),
      clientName: null,
    });
    // Nada de id inteiro nem de conta do Instagram na resposta.
    expect(JSON.stringify(page)).not.toMatch(/"id"|socialAccount|instagram|token/i);
  });

  it('cliente arquivado sai; usuário sem cliente vê o aviso, sem posts nem contador', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [{ client: acme }] });
    await createPost({
      clientId: acme.id,
      state: 'approved',
      scheduledAt: at('2026-03-12T15:00:00Z'),
    });
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, acme.id));
    const page = await getPortalCalendar(await contextFor(viewer), { mes: '2026-03' }, NOW);
    expect(page).toMatchObject({
      hasClients: false,
      posts: [],
      awaitingLine: null,
      nothingPendingLine: null,
    });

    const lonely = await createUser({ role: RoleName.ClientAdmin });
    expect((await getPortalCalendar(await contextFor(lonely), {}, NOW)).hasClients).toBe(false);
  });

  it('sem posts.view (usuário do cliente sem papel) → 403 pela policy', async () => {
    const acme = await createClient();
    const nobody = await createUser({
      role: null,
      type: 'client',
      clients: [{ client: acme, role: RoleName.ClientViewer }],
    });
    await expect(getPortalCalendar(await contextFor(nobody), {}, NOW)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('cada post no dia do fuso do seu cliente; quem acompanha dois clientes vê o nome de cada um', async () => {
    const saoPaulo = await createClient({ name: 'Marca SP', timezone: 'America/Sao_Paulo' });
    const tokyo = await createClient({ name: 'Marca Tóquio', timezone: 'Asia/Tokyo' });
    const admin = await createUser({
      role: RoleName.ClientAdmin,
      clients: [{ client: saoPaulo }, { client: tokyo }],
    });
    // 31/03 16:00 UTC: 13:00 do dia 31 em São Paulo; 01:00 do dia 1º de abril em Tóquio.
    const sp = await createPost({
      clientId: saoPaulo.id,
      state: 'scheduled',
      scheduledAt: at('2026-03-31T16:00:00Z'),
    });
    const tk = await createPost({
      clientId: tokyo.id,
      state: 'scheduled',
      scheduledAt: at('2026-03-31T16:00:00Z'),
    });
    const ctx = await contextFor(admin);

    const march = await getPortalCalendar(ctx, { mes: '2026-03' }, NOW);
    const bySp = march.posts.find((post) => post.ulid === sp.ulid);
    const byTk = march.posts.find((post) => post.ulid === tk.ulid);
    expect(bySp).toMatchObject({
      dayKey: '2026-03-31',
      timeLabel: '13:00',
      clientName: 'Marca SP',
    });
    // O post de Tóquio cai em 1º de abril: aparece na semana da ponta da grade de março, mas não
    // conta no mês nem entra na lista do celular.
    expect(byTk).toMatchObject({
      dayKey: '2026-04-01',
      timeLabel: '01:00',
      clientName: 'Marca Tóquio',
    });
    expect(march.monthPostCount).toBe(1);
    expect(march.listDays.map((day) => day.key)).toEqual(['2026-03-31']);

    const april = await getPortalCalendar(ctx, { mes: '2026-04' }, NOW);
    expect(april.monthPostCount).toBe(1);
    expect(april.listDays.map((day) => day.key)).toEqual(['2026-04-01']);
  });

  it('publicado cai no dia em que foi ao ar; o mês vem da URL, inválido volta para hoje; setas e "Hoje"', async () => {
    const acme = await createClient();
    const admin = await createUser({ role: RoleName.ClientAdmin, clients: [{ client: acme }] });
    // Planejado para fevereiro, marcado como publicado em março.
    const late = await createPost({
      clientId: acme.id,
      state: 'published',
      scheduledAt: at('2026-02-27T15:00:00Z'),
      publishedAt: at('2026-03-02T15:00:00Z'),
    });
    const ctx = await contextFor(admin);

    const march = await getPortalCalendar(ctx, { mes: '2026-03' }, NOW);
    expect(march.posts.find((post) => post.ulid === late.ulid)?.dayKey).toBe('2026-03-02');
    const february = await getPortalCalendar(ctx, { mes: '2026-02' }, NOW);
    expect(february.posts.map((post) => post.ulid)).not.toContain(late.ulid);

    for (const bad of [{}, { mes: '2026-13' }, { mes: 'ontem' }, { mes: ['2026-01', '2026-02'] }]) {
      const page = await getPortalCalendar(ctx, bad, NOW);
      expect(page.monthLabel).toBe(
        bad.mes === undefined || typeof bad.mes === 'string' ? 'Março de 2026' : 'Janeiro de 2026',
      );
    }
    expect(march.hrefs).toEqual({
      previous: '/portal/calendario?mes=2026-02',
      next: '/portal/calendario?mes=2026-04',
      today: '/portal/calendario',
    });
    // A grade tem as semanas inteiras (segunda a domingo) e marca hoje no fuso do portal.
    expect(march.days[0]?.key).toBe('2026-02-23');
    expect(march.days.at(-1)?.key).toBe('2026-04-05');
    expect(march.days.filter((day) => day.isToday).map((day) => day.key)).toEqual(['2026-03-15']);
    expect(march.timeZoneNote).toBe('Dias e horas no seu fuso (horário de Brasília).');
  });

  it('contador: todos os aguardando (de qualquer mês, com ou sem data); "Decidir" só com pedido da versão atual; visualizador sem "sua"', async () => {
    const acme = await createClient();
    const admin = await createUser({ role: RoleName.ClientAdmin, clients: [{ client: acme }] });
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [{ client: acme }] });
    const withRequest = await createPost({
      clientId: acme.id,
      state: 'awaitingClient',
      scheduledAt: at('2026-05-10T15:00:00Z'),
    });
    await createPost({ clientId: acme.id, state: 'awaitingClient', scheduledAt: null });
    await createPost({
      clientId: acme.id,
      state: 'awaitingClient',
      scheduledAt: at('2026-03-20T15:00:00Z'),
    });

    const before = await getPortalCalendar(await contextFor(admin), { mes: '2026-03' }, NOW);
    expect(before.awaitingLine).toBe('3 posts aguardando sua aprovação');
    expect(before.canDecide).toBe(false);
    expect(before.nothingPendingLine).toBeNull();
    expect(before.approvalsHref).toBe('/portal/aprovacoes');

    await createApproval({ post: withRequest });
    expect((await getPortalCalendar(await contextFor(admin), {}, NOW)).canDecide).toBe(true);
    const asViewer = await getPortalCalendar(await contextFor(viewer), {}, NOW);
    expect(asViewer.awaitingLine).toBe('3 posts aguardando aprovação');
    expect(asViewer.canDecide).toBe(false);
  });

  it('sem nada pendente: "Nada pendente." e a data do próximo post planejado no fuso do cliente', async () => {
    const acme = await createClient({ timezone: 'America/Sao_Paulo' });
    const admin = await createUser({ role: RoleName.ClientAdmin, clients: [{ client: acme }] });
    const ctx = await contextFor(admin);
    expect((await getPortalCalendar(ctx, {}, NOW)).nothingPendingLine).toBe('Nada pendente.');
    await createPost({
      clientId: acme.id,
      state: 'approved',
      scheduledAt: at('2026-01-10T15:00:00Z'),
    });
    await createPost({
      clientId: acme.id,
      state: 'scheduled',
      scheduledAt: at('2026-04-02T02:00:00Z'),
    });
    await createPost({
      clientId: acme.id,
      state: 'scheduled',
      scheduledAt: at('2026-05-02T15:00:00Z'),
    });
    const page = await getPortalCalendar(ctx, {}, NOW);
    expect(page.awaitingLine).toBeNull();
    // 02/04 02:00 UTC = 01/04 23:00 em São Paulo.
    expect(page.nothingPendingLine).toBe('Nada pendente. Próximo post previsto para 01/04/2026.');
  });
});

describe('calendário do portal: página', () => {
  it('renderiza o contador, o mês, a grade e a lista com links para o post, e nada técnico', async () => {
    const acme = await createClient({ name: 'Acme Café' });
    const admin = await createUser({ role: RoleName.ClientAdmin, clients: [{ client: acme }] });
    const post = await createPost({
      clientId: acme.id,
      state: 'awaitingClient',
      caption: 'Promoção de março',
      scheduledAt: at('2026-03-10T15:00:00Z'),
    });
    await createApproval({ post });
    await createPost({
      clientId: acme.id,
      state: 'draft',
      caption: 'Rascunho secreto',
      scheduledAt: at('2026-03-11T15:00:00Z'),
    });
    await signIn(admin.id);

    const searchParams = Promise.resolve({ mes: '2026-03' });
    const html = markup(await PortalCalendarPage({ searchParams }));
    expect(html).toContain('1 post aguardando sua aprovação');
    expect(html).toContain('href="/portal/aprovacoes"');
    expect(html).toContain('Decidir em Aprovações');
    expect(html).toContain('Março de 2026');
    expect(html).toContain('aria-label="Mês anterior"');
    expect(html).toContain('href="/portal/calendario?mes=2026-02"');
    expect(html).toContain('aria-label="Próximo mês"');
    expect(html).toContain('data-testid="portal-calendar-grid"');
    expect(html).toContain('data-testid="portal-calendar-list"');
    expect(html).toContain(`href="/portal/posts/${post.ulid}"`);
    expect(html).toContain('Aguardando você');
    expect(html).toContain('Promoção de março');
    expect(html).not.toContain('Rascunho secreto');
    for (const technical of ['Instagram', 'token', 'Publicar de novo', 'Integrações']) {
      expect(html).not.toContain(technical);
    }
    expect(await portalCalendarMetadata({ searchParams })).toEqual({ title: 'Calendário' });

    // Mês vazio: o próximo passo, sem grade em branco.
    const empty = markup(
      await PortalCalendarPage({ searchParams: Promise.resolve({ mes: '2026-06' }) }),
    );
    expect(empty).toContain('Nenhum post neste mês');
    expect(empty).toContain('Use as setas para ver outros meses.');
    expect(empty).not.toContain('data-testid="portal-calendar-grid"');

    // O menu do portal leva ao calendário (deixou de ser "em breve").
    const shell = markup(await PortalLayout({ children: 'conteúdo' }));
    expect(shell).toContain('href="/portal/calendario"');
  });

  it('sem cliente vinculado: o aviso e o que fazer; sem posts.view: 403', async () => {
    const lonely = await createUser({ role: RoleName.ClientViewer });
    await signIn(lonely.id);
    const html = markup(await PortalCalendarPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain('Nenhum perfil vinculado à sua conta');
    expect(html).not.toContain('Nada pendente');

    const acme = await createClient();
    const nobody = await createUser({
      role: null,
      type: 'client',
      clients: [{ client: acme, role: RoleName.ClientViewer }],
    });
    await signIn(nobody.id);
    expect(await httpError(PortalCalendarPage({ searchParams: Promise.resolve({}) }))).toBe(403);
  });
});
