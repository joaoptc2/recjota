import { eq } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ClientsPage from '@/app/painel/clientes/page';
import DashboardPage from '@/app/painel/page';
import PortalHomePage from '@/app/portal/(inicio)/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { users } from '@/server/db/schema';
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
    // Atalhos e o botão dos avisos no aparelho (com a chave pública do servidor).
    expect(html).toContain('aria-label="Atalhos"');
    expect(html).toContain('href="/painel/posts/novo"');
    expect(html).toContain('data-testid="push-toggle"');
    expect(html).toContain('data-push-state="checking"');
    expect(html).toContain('Avisos neste aparelho');
    expect(TEST_VAPID.publicKey.length).toBeGreaterThan(80);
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
});
