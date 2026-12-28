import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as csvRoute } from '@/app/painel/relatorios/[ulid]/exportar.csv/route';
import AgencyReportsPage, {
  generateMetadata as agencyReportsMetadata,
} from '@/app/painel/relatorios/page';
import PortalReportsPage, {
  generateMetadata as portalReportsMetadata,
} from '@/app/portal/relatorios/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { RoleName } from '@/shared/enums';
import { loginUrl } from '@/shared/routes';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createAccountMetricDaily,
  createClient,
  createPost,
  createPostMetric,
  createSocialAccount,
  createUser,
} from '../../helpers/factories';
import { expectRedirect, fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/painel/relatorios',
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined, push: () => undefined }),
}));

/**
 * As telas de relatórios e o download do CSV como o Next os entrega (ReportsTest: painel da
 * agência, portal enxuto, CSV; TELAS-150 a TELAS-154, TELAS-181, TELAS-345 a TELAS-347). O
 * relógio (`Date`) fica parado em 22/09/2026 15:00 UTC: nada depende da data do dia.
 */

const NOW = new Date('2026-09-22T15:00:00.000Z');
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);
const dayKey = (date: Date) => date.toISOString().slice(0, 10);
const MISSING = '01J0000000000000000000000Z';
const FORBIDDEN_TITLE = { title: 'Você não tem acesso a isto' };
/** Legenda longa sem espaço (dentro do corte de 70 caracteres). */
const LONG_CAPTION = `${'legenda-sem-espaco-'.repeat(3)}fim`;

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

const params = (value: Record<string, string> = {}) => ({ searchParams: Promise.resolve(value) });

async function seeded() {
  const client = await createClient({ name: 'Padaria Central', timezone: 'America/Sao_Paulo' });
  const account = await createSocialAccount({ clientId: client.id, username: 'padaria_central' });
  for (let i = 29; i >= 1; i -= 1) {
    if (i === 10 || i === 11) {
      continue;
    }
    await createAccountMetricDaily(account, {
      date: dayKey(daysAgo(i)),
      followers: 4000 + (30 - i) * 10,
      reach: 100 + i,
      impressions: null,
      profileViews: 5,
      websiteClicks: null,
    });
  }
  const best = await createPost({
    clientId: client.id,
    socialAccountId: account.id,
    state: 'published',
    caption: 'Post campeão do mês',
    publishedAt: daysAgo(5),
    externalPermalink: 'https://www.instagram.com/p/CAMPEAO/',
  });
  await createPostMetric(best, { reach: 1500, engagementRate: 12, collectedAt: daysAgo(1) });
  const long = await createPost({
    clientId: client.id,
    socialAccountId: account.id,
    state: 'published',
    caption: LONG_CAPTION,
    publishedAt: daysAgo(3),
  });
  await createPostMetric(long, { reach: 300, engagementRate: 2, collectedAt: daysAgo(1) });
  return { client, account };
}

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

describe('telas de relatórios', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    await resetDb();
    await resetRedis();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('agência: o painel com os números, "indisponível", "Exportar CSV" e a seção "Relatórios em PDF" com "Mês do PDF" e "Gerar PDF" (ReportsTest::test_painel_da_agencia_mostra_indisponivel_e_troca_de_periodo)', async () => {
    const { client } = await seeded();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);

    const html = markup(await AgencyReportsPage(params({ cliente: client.ulid })));
    for (const text of [
      'Relatórios',
      'Padaria Central',
      'Período',
      '24/08/2026 a 22/09/2026 · fuso America/Sao_Paulo',
      'Seguidores',
      '4.290',
      '+280 no período',
      'indisponível',
      'soma dos dias com dado',
      'Engajamento médio',
      '7,0%',
      '2 de 2 posts medidos',
      'Alcance por dia',
      'Seguidores por dia',
      'Ver os valores por dia',
      'Dias em UTC',
      'Melhores posts do período',
      'Post campeão do mês',
      LONG_CAPTION,
      'Mês a mês',
      'Set/2026',
      'Exportar CSV',
      `/painel/relatorios/${client.ulid}/exportar.csv?dias=30`,
      'Relatórios em PDF',
      'Mês do PDF',
      'Gerar PDF',
      'Setembro/2026',
      'Nenhum relatório gerado ainda',
      'Escolha o mês acima e clique em &quot;Gerar PDF&quot;. No dia 1 de cada mês o sistema gera e envia sozinho.',
    ]) {
      expect(html).toContain(text);
    }
    // Legenda longa sem espaço quebra dentro da linha (390 px), em vez de alargar a página.
    expect(html).toMatch(/class="min-w-0 flex-1 \[overflow-wrap:anywhere\]"/);
    // "ver no Instagram" abre em nova aba, sem levar a página de origem (TELAS-205).
    expect(html).toMatch(
      /href="https:\/\/www\.instagram\.com\/p\/[^"]+" target="_blank" rel="noopener noreferrer"[^>]*>ver no Instagram/,
    );
    expect(html).not.toContain('Os relatórios em PDF chegam');
    expect(html).not.toContain('A coleta roda diariamente');
    expect(await agencyReportsMetadata(params({ cliente: client.ulid }))).toEqual({
      title: 'Relatórios',
    });

    // "7 dias" é um link com o período na URL; o escolhido leva aria-current.
    const week = markup(await AgencyReportsPage(params({ cliente: client.ulid, periodo: '7' })));
    expect(week).toMatch(/aria-current="page"[^>]*>7 dias/);
    expect(week).toContain('16/09/2026 a 22/09/2026');
    expect(week).toContain(`exportar.csv?dias=7`);
  });

  it('agência: cliente sem coleta mostra o vazio com a coleta das 04:10 UTC; sem cliente volta para Clientes; alheio → 403 (título do acesso negado); inexistente → 404 (METRICAS-127, METRICAS-081)', async () => {
    const empty = await createClient({ name: 'Ateliê Novo' });
    const alien = await createClient({ name: 'Cliente Alheio' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [empty] });
    await signIn(gestor.id);

    const html = markup(await AgencyReportsPage(params()));
    expect(html).toContain('Ainda não há métricas para este período');
    expect(html).toContain('A coleta roda diariamente às 04:10 UTC para contas conectadas.');
    expect(html).not.toContain('4.290');
    expect(html).toContain('Relatórios em PDF');

    expect(await httpError(AgencyReportsPage(params({ cliente: alien.ulid })))).toBe(403);
    expect(await agencyReportsMetadata(params({ cliente: alien.ulid }))).toEqual(FORBIDDEN_TITLE);
    expect(await httpError(AgencyReportsPage(params({ cliente: MISSING })))).toBe(404);

    const lonely = await createUser({ role: RoleName.Gestor });
    await signIn(lonely.id);
    await expectRedirect(
      AgencyReportsPage(params()),
      '/painel/clientes?erro=sem-cliente-relatorios',
    );
  });

  it('agência: dia coletado sem post medido nem seguidores mostra os números, o vazio dos melhores posts e o do gráfico de seguidores (METRICAS-136, TELAS-152)', async () => {
    const client = await createClient({ name: 'Só Conta', timezone: 'America/Sao_Paulo' });
    const account = await createSocialAccount({ clientId: client.id, username: 'so_conta' });
    await createAccountMetricDaily(account, {
      date: dayKey(daysAgo(2)),
      followers: null,
      reach: 30,
    });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);

    const html = markup(await AgencyReportsPage(params()));
    expect(html).toContain('data-testid="metrics-stats"');
    expect(html).toContain('Nenhum post medido no período');
    expect(html).toContain('Os posts publicados entram aqui no dia seguinte à coleta de métricas.');
    expect(html).toContain('0 de 0 posts medidos');
    expect(html).toContain('Contagem de seguidores indisponível neste período.');
    expect(html).not.toContain('Alcance diário indisponível neste período.');
    expect(html).not.toContain('Ainda não há métricas para este período');
  });

  it('portal: enxuto, com os números e sem nada técnico (sem CSV, sem PDF, sem UTC); união dos clientes com o seletor (ReportsTest::test_portal_mostra_o_painel_enxuto_sem_exportar_nem_gerar)', async () => {
    const { client } = await seeded();
    const second = await createClient({ name: 'Bonsai Studio' });
    const admin = await createUser({
      role: RoleName.ClientAdmin,
      type: 'client',
      clients: [client, second],
    });
    await signIn(admin.id);

    const html = markup(await PortalReportsPage(params()));
    expect(html).toContain('Como o perfil está indo');
    expect(html).toContain('4.290');
    expect(html).toContain('horário de Brasília');
    expect(html).toContain('id="seletor-cliente"');
    expect(html).toContain('Bonsai Studio');
    for (const technical of ['Exportar CSV', 'Gerar PDF', '04:10 UTC', 'UTC', 'exportar.csv']) {
      expect(html).not.toContain(technical);
    }
    expect(await portalReportsMetadata(params())).toEqual({ title: 'Relatórios' });

    const other = markup(await PortalReportsPage(params({ cliente: second.ulid })));
    expect(other).toContain('data-testid="portal-reports-client"');
    expect(other).toContain('Os números do Instagram chegam aqui todo dia de madrugada');
    expect(other).not.toContain('4.290');

    const alien = await createClient({ name: 'Cliente Alheio' });
    expect(await httpError(PortalReportsPage(params({ cliente: alien.ulid })))).toBe(403);
    expect(await portalReportsMetadata(params({ cliente: alien.ulid }))).toEqual(FORBIDDEN_TITLE);
    expect(await httpError(PortalReportsPage(params({ cliente: MISSING })))).toBe(404);
  });
});

describe('download do CSV (route handler)', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    await resetDb();
    await resetRedis();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const request = (ulid: string, query = '?dias=30') =>
    new Request(`http://localhost/painel/relatorios/${ulid}/exportar.csv${query}`);
  const call = (ulid: string, query?: string) =>
    csvRoute(request(ulid, query), { params: Promise.resolve({ ulid }) });

  it('texto CSV em UTF-8 para baixar, sem cache; sem sessão vai ao login; usuário do cliente vai ao portal; alheio → 403; inexistente → 404 (ReportsTest::test_csv_traz_as_duas_secoes_com_celulas_vazias_para_indisponivel)', async () => {
    const { client } = await seeded();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });

    resetFakeRequest();
    const anonymous = await call(client.ulid);
    expect(anonymous.status).toBe(302);
    expect(anonymous.headers.get('location')).toBe(
      loginUrl(`/painel/relatorios/${client.ulid}/exportar.csv?dias=30`),
    );

    await signIn(gestor.id);
    const response = await call(client.ulid);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/csv; charset=UTF-8');
    expect(response.headers.get('content-disposition')).toContain(
      'attachment; filename="metricas-padaria-central-2026-08-24-a-2026-09-23.csv"',
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain("2026-09-21;'@padaria_central;4290;101;;5;");
    expect(text).toContain('Post campeão do mês');
    expect(text).not.toMatch(/IGQ[0-9a-f]{10}/);

    const alien = await createClient({ name: 'Cliente Alheio' });
    const forbidden = await call(alien.ulid);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.text()).toContain('Você não tem acesso a isto');
    expect((await call(MISSING)).status).toBe(404);

    const portalUser = await createUser({
      role: RoleName.ClientAdmin,
      type: 'client',
      clients: [client],
    });
    await signIn(portalUser.id);
    const portal = await call(client.ulid);
    expect(portal.status).toBe(302);
    expect(portal.headers.get('location')).toBe('/portal');
  });

  it('`mes` com ano fora de 2000–2100 é ignorado (vale `dias`), sem 500: 9999-12 não leva o fim ao ano 10000 e 0050-01 não vira 1950 (METRICAS-282, METRICAS-188)', async () => {
    const { client } = await seeded();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);
    const lastThirtyDays = 'metricas-padaria-central-2026-08-24-a-2026-09-23.csv';
    for (const query of ['?mes=9999-12', '?mes=0050-01', '?mes=0000-01', '?dias=30&mes=1999-12']) {
      const response = await call(client.ulid, query);
      expect(response.status, query).toBe(200);
      expect(response.headers.get('content-disposition'), query).toContain(lastThirtyDays);
      expect(await response.text(), query).toContain("2026-09-21;'@padaria_central;4290;101;;5;");
    }
    // Os extremos da faixa ainda valem como mês.
    const edge = await call(client.ulid, '?mes=2100-12');
    expect(edge.status).toBe(200);
    expect(edge.headers.get('content-disposition')).toContain(
      'metricas-padaria-central-2100-12-01-a-2100-12-31.csv',
    );
  });
});
