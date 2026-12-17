import { eq } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ClientsPage from '@/app/painel/clientes/page';
import DashboardPage from '@/app/painel/page';
import PortalHomePage from '@/app/portal/(inicio)/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { clients, users } from '@/server/db/schema';
import { seedDemo } from '@/server/db/seed';
import { RoleName } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';
import { TEST_VAPID, useVapidKeys } from '../../helpers/push';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/painel',
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined }),
}));

/**
 * O painel inicial renderizado como o Next o entrega (passo D3): a fumaça do
 * `DashboardRenderingTest` do Laravel com o seed de demonstração, o vazio de
 * quem não tem cliente e o botão "Avisos neste aparelho" no painel e no
 * portal (só para quem recebe aviso).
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

async function userByEmail(email: string) {
  const [user] = await getDb().select().from(users).where(eq(users.email, email)).limit(1);
  if (user === undefined) throw new Error(`sem ${email}`);
  return user;
}

describe('painel inicial renderizado (TELAS-249 a TELAS-251, TELAS-112)', () => {
  useVapidKeys();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('owner do seed abre /painel com "Travado com o cliente", Acme Café e Bonsai Studio (test_painel_da_agencia_renderiza_para_o_owner)', async () => {
    await seedDemo();
    await signIn((await userByEmail('owner@agencia.test')).id);
    const html = markup(await DashboardPage());
    expect(html).toContain('Travado com o cliente');
    expect(html).toContain('Acme Café');
    expect(html).toContain('Bonsai Studio');
    for (const text of [
      'Aguardando cliente',
      'posts parados na aprovação',
      'Vence em 24h',
      'prazos de aprovação',
      'Publicações com falha',
      'exigem diagnóstico',
      'Tokens expirando',
      'nos próximos 7 dias',
      'Contas que vão parar de publicar',
      'Minhas tarefas',
      'Próximas publicações',
      'Volume publicado no mês',
    ]) {
      expect(html).toContain(text);
    }
    // O seed tem um post com falha: o erro aparece e a linha leva ao post.
    expect(html).toContain('Token da conta expirado. Reconecte a conta para retomar a publicação.');
    expect(html).toMatch(/href="\/painel\/posts\/[0-9A-Z]{26}"/);
    // Atalhos; o botão dos avisos no aparelho, não: a decisão vai só para gestor e criador
    // vinculados (APROVACAO-042), e o owner só é o reserva da falha de publicação quando um
    // cliente não arquivado está sem gestor ativo — no seed, os dois clientes têm gestor.
    expect(html).toContain('aria-label="Atalhos"');
    expect(html).toContain('href="/painel/posts/novo"');
    expect(html).not.toContain('data-testid="push-toggle"');
    expect(html).not.toContain('Avisos neste aparelho');
  });

  it('o botão dos avisos aparece para quem recebe a decisão do cliente (gestor e criador vinculados) ou a falha de publicação (owner/admin, autor), não para quem só tem cliente arquivado', async () => {
    await seedDemo();
    // Gestor do seed: vinculado com papel gestor, recebe o aviso da decisão.
    await signIn((await userByEmail('gestor@agencia.test')).id);
    const gestor = markup(await DashboardPage());
    expect(gestor).toContain('data-testid="push-toggle"');
    expect(gestor).toContain('data-push-state="checking"');
    expect(gestor).toContain('Avisos neste aparelho');
    expect(gestor).toContain('quando um cliente decide um post que você acompanha');
    expect(gestor).toContain('quando uma publicação no Instagram falha');
    expect(TEST_VAPID.publicKey.length).toBeGreaterThan(80);

    const acme = await createClient({ name: 'Cliente do Criador' });
    const criador = await createUser({ role: RoleName.Criador, clients: [acme] });
    await signIn(criador.id);
    expect(markup(await DashboardPage())).toContain('data-testid="push-toggle"');

    // Admin vinculado como admin (sem papel de equipe no vínculo): não recebe a decisão, mas o
    // cliente do criador não tem gestor, então ele é o reserva da falha de publicação
    // (publishingManagers) e recebe esse push.
    const admin = await createUser({ role: RoleName.Admin, clients: [acme] });
    await signIn(admin.id);
    const adminHtml = markup(await DashboardPage());
    expect(adminHtml).toContain('Cliente do Criador');
    expect(adminHtml).toContain('data-testid="push-toggle"');

    // O único cliente do gestor foi arquivado: nenhuma decisão chega mais a ele.
    const archived = await createClient({ name: 'Arquivado' });
    const lonely = await createUser({ role: RoleName.Gestor, clients: [archived, acme] });
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, acme.id));
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, archived.id));
    await signIn(lonely.id);
    expect(markup(await DashboardPage())).not.toContain('data-testid="push-toggle"');
  });

  it('gestor do seed vê em /painel/clientes e no painel os dois clientes dele (test_lista_de_clientes_mostra_apenas_os_clientes_do_gestor)', async () => {
    await seedDemo();
    await createClient({ name: 'Cliente de Outro Gestor' });
    await signIn((await userByEmail('gestor@agencia.test')).id);
    const list = markup(await ClientsPage({ searchParams: Promise.resolve({}) }));
    expect(list).toContain('Acme Café');
    expect(list).toContain('Bonsai Studio');
    expect(list).not.toContain('Cliente de Outro Gestor');
    const dashboard = markup(await DashboardPage());
    expect(dashboard).toContain('Acme Café');
    expect(dashboard).toContain('Bonsai Studio');
    expect(dashboard).not.toContain('Cliente de Outro Gestor');
  });

  it('criador sem vínculo vê o vazio com o próximo passo, sem indicadores nem o botão de avisos (TELAS-251, TELAS-426)', async () => {
    await createClient({ name: 'Bonsai Studio' });
    const criador = await createUser({ role: RoleName.Criador });
    await signIn(criador.id);
    const html = markup(await DashboardPage());
    expect(html).toContain('Nenhum cliente atribuído a você');
    expect(html).toContain('Peça a um administrador para vincular você a um cliente.');
    expect(html).not.toContain('Bonsai Studio');
    expect(html).not.toContain('data-testid="dashboard-stats"');
    expect(html).not.toContain('data-testid="push-toggle"');
  });
});

describe('"Avisos neste aparelho" no portal', () => {
  useVapidKeys();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('o aprovador vê o botão; o visualizador, que não recebe aviso de aprovação, não', async () => {
    const client = await createClient({ name: 'Acme Café' });
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    await signIn(approver.id);
    const html = markup(await PortalHomePage());
    expect(html).toContain('data-testid="push-toggle"');
    expect(html).toContain('quando um post precisar da sua aprovação');
    await signIn(viewer.id);
    expect(markup(await PortalHomePage())).not.toContain('data-testid="push-toggle"');
  });

  it('o vínculo decide, não o papel global (APROVACAO-294), e cliente arquivado não conta', async () => {
    const client = await createClient({ name: 'Acme Café' });
    // Papel global de aprovador, vínculo de visualizador (dado importado): não recebe push.
    const globalOnly = await createUser({
      role: RoleName.ClientAdmin,
      clients: [{ client, role: RoleName.ClientViewer }],
    });
    // O inverso: papel global de visualizador, vínculo de aprovador: recebe o push do pedido.
    const byLink = await createUser({
      role: RoleName.ClientViewer,
      clients: [{ client, role: RoleName.ClientAdmin }],
    });
    await signIn(globalOnly.id);
    expect(markup(await PortalHomePage())).not.toContain('data-testid="push-toggle"');
    await signIn(byLink.id);
    expect(markup(await PortalHomePage())).toContain('data-testid="push-toggle"');

    // Aprovador só de um cliente arquivado: nenhum pedido chega, nada de botão.
    const archived = await createClient({ name: 'Antiga Ltda' });
    const archivedApprover = await createUser({ role: RoleName.ClientAdmin, clients: [archived] });
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, archived.id));
    await signIn(archivedApprover.id);
    expect(markup(await PortalHomePage())).not.toContain('data-testid="push-toggle"');
  });
});
