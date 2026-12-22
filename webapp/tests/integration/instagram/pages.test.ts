import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import ClientPage from '@/app/painel/clientes/[ulid]/page';
import { GET as connectRoute } from '@/app/painel/integracoes/instagram/conectar/[ulid]/route';
import IntegrationsPage from '@/app/painel/integracoes/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { publishingQuotas, publishLogs } from '@/server/db/schema';
import { resetEnvCache } from '@/server/lib/env';
import { putFlash } from '@/server/lib/flash';
import { loadPublishLogsAction } from '@/server/modules/instagram/form-actions';
import { loadIntegrationHealth } from '@/server/modules/instagram/queries';
import { RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createPost, createSocialAccount, createUser } from '../../helpers/factories';
import { fakeRequest, redirectTarget, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => undefined }),
}));

// tests/Feature/Integrations/IntegrationHealthPageTest.php (INSTAGRAM-168 a INSTAGRAM-182,
// INSTAGRAM-272 a INSTAGRAM-278, INSTAGRAM-358, INSTAGRAM-360, INSTAGRAM-369) e a parte da
// página do cliente de InstagramOAuthTest (INSTAGRAM-259, CLIENTES-257).

const NOW = new Date('2026-12-10T12:00:00Z');
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY);

// O next.config.ts liga experimental.authInterrupts, que define esta variável no build.
beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  vi.stubEnv('IG_APP_ID', 'app-id-paginas');
  vi.stubEnv('IG_APP_SECRET', 'segredo-paginas');
  resetEnvCache();
});

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

async function html(element: Promise<unknown>): Promise<string> {
  return renderToStaticMarkup((await element) as Parameters<typeof renderToStaticMarkup>[0]);
}

async function interrupt(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest === 'string') return digest;
    throw error;
  }
  return 'sem interrupção';
}

describe('Saúde das integrações', () => {
  it('owner vê as contas com semáforo, cota, validade, último erro e "Reconectar" com ?conta=', async () => {
    const shop = await createClient({ name: 'Loja da Maria' });
    const other = await createClient({ name: 'Ateliê Zé' });
    const healthy = await createSocialAccount({
      clientId: shop.id,
      username: 'loja_da_maria',
      accountType: 'business',
      tokenExpiresAt: at(40),
    });
    const expired = await createSocialAccount({
      clientId: other.id,
      username: 'conta_expirada',
      state: 'expired',
      // Validade relativa ao NOW do teste, nunca à data do dia (a da factory é).
      tokenExpiresAt: at(-1),
      lastError: 'O Instagram não reconhece mais o acesso desta conta.',
    });
    await getDb()
      .insert(publishingQuotas)
      .values({
        socialAccountId: healthy.id,
        windowStart: new Date(NOW.getTime() - 3_600_000),
        usedCount: 7,
        quotaTotal: 50,
      });
    // Janela velha (mais de 24 h): "indisponível", nunca zero inventado.
    await getDb()
      .insert(publishingQuotas)
      .values({
        socialAccountId: expired.id,
        windowStart: at(-2),
        usedCount: 3,
        quotaTotal: 50,
      });
    const owner = await createUser({ role: RoleName.Owner });
    const view = await loadIntegrationHealth(await contextFor(owner), NOW);
    expect(view.stats).toEqual({ total: 2, healthy: 1, needReconnect: 1, expiringSoon: 1 });
    expect(view.accounts.map((account) => account.handle)).toEqual([
      '@conta_expirada',
      '@loja_da_maria',
    ]);
    const [first, second] = view.accounts;
    expect(first).toMatchObject({
      light: 'amber',
      statusLabel: 'Token expirado',
      clientLabel: 'Ateliê Zé',
      lastError: 'O Instagram não reconhece mais o acesso desta conta.',
      quota: null,
      tokenExpiry: { text: 'vencido há 1 dia(s)', tone: 'expired' },
      reconnectHref: `/painel/integracoes/instagram/conectar/${other.ulid}?conta=${expired.ulid}`,
    });
    expect(second).toMatchObject({
      light: 'green',
      quota: { used: 7, total: 50, since: '08:00', exhausted: false },
      tokenExpiry: { text: '40 dia(s)', tone: 'normal' },
      reconnectHref: `/painel/integracoes/instagram/conectar/${shop.ulid}?conta=${healthy.ulid}`,
    });

    await signIn(owner.id);
    const page = await html(IntegrationsPage());
    for (const text of [
      'Integrações',
      'Saúde das contas conectadas e histórico de publicação',
      '@loja_da_maria',
      'Loja da Maria',
      '@conta_expirada',
      'Último erro: O Instagram não reconhece mais o acesso desta conta.',
      'Reconectar',
      'Histórico de publicação',
      'Token vence em &lt; 7 dias',
      'bg-emerald-500',
      'bg-amber-500',
    ]) {
      expect(page).toContain(text);
    }
    expect(page).toContain(`?conta=${expired.ulid}`);
    expect(page).not.toContain('access_token');
    // Semáforo (TELAS-430): o ponto é decorativo (aria-hidden, com o rótulo no title) e o
    // status vai em texto para o leitor de tela, além do texto visível da linha.
    expect(page).toMatch(
      /<span class="[^"]*bg-amber-500" title="Token expirado" aria-hidden="true">/,
    );
    expect(page).toMatch(/<span class="[^"]*bg-emerald-500" title="Conectada" aria-hidden="true">/);
    expect(page).toContain('<span class="sr-only">Status: Token expirado. </span>');
    expect(page).toContain('<span class="sr-only">Status: Conectada. </span>');
  });

  it('conta conectada sem a permissão de métricas: continua saudável e ganha o aviso que não bloqueia nada (e o de comentários, quando falta)', async () => {
    const client = await createClient({ name: 'Loja Sem Métricas' });
    await createSocialAccount({
      clientId: client.id,
      username: 'sem_metricas',
      tokenExpiresAt: at(40),
      scopes: [
        'instagram_business_basic',
        'instagram_business_content_publish',
        'instagram_business_manage_comments',
      ],
    });
    await createSocialAccount({
      clientId: client.id,
      username: 'sem_nada_opcional',
      tokenExpiresAt: at(40),
      scopes: ['instagram_business_basic', 'instagram_business_content_publish'],
    });
    await createSocialAccount({
      clientId: client.id,
      username: 'sem_registro',
      tokenExpiresAt: at(40),
      scopes: null,
    });
    await createSocialAccount({
      clientId: client.id,
      username: 'completa',
      tokenExpiresAt: at(40),
    });
    const owner = await createUser({ role: RoleName.Owner });
    const view = await loadIntegrationHealth(await contextFor(owner), NOW);
    expect(view.stats).toMatchObject({ total: 4, healthy: 4, needReconnect: 0 });
    const byHandle = new Map(view.accounts.map((account) => [account.handle, account]));
    expect(byHandle.get('@sem_metricas')).toMatchObject({
      light: 'green',
      statusLabel: 'Conectada',
      needsReconnection: false,
      scopeNotices: ['Métricas indisponíveis: reconecte e aceite a permissão de métricas.'],
    });
    expect(byHandle.get('@sem_nada_opcional')?.scopeNotices).toEqual([
      'Métricas indisponíveis: reconecte e aceite a permissão de métricas.',
      'Primeiro comentário dos posts não será publicado: reconecte e aceite a permissão de comentários.',
    ]);
    expect(byHandle.get('@sem_registro')?.scopeNotices).toEqual([]);
    expect(byHandle.get('@completa')?.scopeNotices).toEqual([]);

    await signIn(owner.id);
    const page = await html(IntegrationsPage());
    expect(page).toContain('Métricas indisponíveis: reconecte e aceite a permissão de métricas.');
    expect(page).toContain('data-testid="aviso-permissao"');
    expect(page).toContain('text-amber-700');
  });

  it('token com menos de 7 dias ganha destaque em âmbar; meio dia negativo arredonda como o PHP', async () => {
    const client = await createClient();
    await createSocialAccount({ clientId: client.id, username: 'tres', tokenExpiresAt: at(3) });
    await createSocialAccount({
      clientId: client.id,
      username: 'meio',
      tokenExpiresAt: new Date(NOW.getTime() - DAY / 2),
    });
    await createSocialAccount({
      clientId: client.id,
      username: 'quase',
      tokenExpiresAt: new Date(NOW.getTime() - DAY / 2 + 60_000),
    });
    await createSocialAccount({
      clientId: client.id,
      username: 'sem_validade',
      tokenExpiresAt: null,
    });
    const owner = await createUser({ role: RoleName.Owner });
    const view = await loadIntegrationHealth(await contextFor(owner), NOW);
    const byHandle = Object.fromEntries(
      view.accounts.map((account) => [account.handle, account.tokenExpiry]),
    );
    expect(byHandle['@tres']).toEqual({ text: '3 dia(s)', tone: 'warn' });
    expect(byHandle['@meio']).toEqual({ text: 'vencido há 1 dia(s)', tone: 'expired' });
    expect(byHandle['@quase']).toEqual({ text: '0 dia(s)', tone: 'warn' });
    expect(byHandle['@sem_validade']).toEqual({ text: 'indisponível', tone: 'normal' });
    expect(view.stats.expiringSoon).toBe(3);
  });

  it('criador recebe 403; usuário do cliente vai para o portal (layout); gestor só vê os próprios clientes', async () => {
    const mine = await createClient();
    const theirs = await createClient();
    await createSocialAccount({ clientId: mine.id, username: 'minha_conta' });
    await createSocialAccount({ clientId: theirs.id, username: 'conta_alheia' });
    const creator = await createUser({ role: RoleName.Criador, clients: [{ id: mine.id }] });
    await signIn(creator.id);
    expect(await interrupt(IntegrationsPage())).toBe('NEXT_HTTP_ERROR_FALLBACK;403');
    const clientAdmin = await createUser({
      role: RoleName.ClientAdmin,
      clients: [{ id: mine.id }],
    });
    await signIn(clientAdmin.id);
    expect(redirectTarget({ digest: await interrupt(IntegrationsPage()) })).toBe('/portal');
    const gestor = await createUser({ role: RoleName.Gestor, clients: [{ id: mine.id }] });
    await signIn(gestor.id);
    const page = await html(IntegrationsPage());
    expect(page).toContain('@minha_conta');
    expect(page).not.toContain('@conta_alheia');
  });

  it('conta de cliente arquivado aparece como "cliente removido" (primeiro) e sem "Reconectar"', async () => {
    const archived = await createClient({ name: 'Arquivado', deletedAt: at(-1) });
    const active = await createClient({ name: 'Ativo' });
    await createSocialAccount({ clientId: archived.id, username: 'zzz' });
    await createSocialAccount({ clientId: active.id, username: 'aaa' });
    const owner = await createUser({ role: RoleName.Owner });
    const view = await loadIntegrationHealth(await contextFor(owner), NOW);
    expect(view.accounts.map((account) => [account.handle, account.clientLabel])).toEqual([
      ['@zzz', 'cliente removido'],
      ['@aaa', 'Ativo'],
    ]);
    expect(view.accounts[0]?.reconnectHref).toBeNull();
  });

  it('ordem por cliente e usuário em pt-BR (sem diferenciar maiúsculas nem acentos)', async () => {
    const beta = await createClient({ name: 'beta' });
    const alpha = await createClient({ name: 'Álvaro' });
    await createSocialAccount({ clientId: beta.id, username: 'b2' });
    await createSocialAccount({ clientId: alpha.id, username: 'Zeta' });
    await createSocialAccount({ clientId: alpha.id, username: 'alfa' });
    const owner = await createUser({ role: RoleName.Owner });
    const view = await loadIntegrationHealth(await contextFor(owner), NOW);
    expect(view.accounts.map((account) => account.handle)).toEqual(['@alfa', '@Zeta', '@b2']);
  });

  it('estado vazio explica como conectar', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const page = await html(IntegrationsPage());
    expect(page).toContain('Nenhuma conta conectada');
    expect(page).toContain('Conectar Instagram');
    expect(page).toContain('Ver clientes');
  });
});

describe('histórico de publicação', () => {
  it('no máximo 20 chamadas da conta, mais recentes primeiro, sem as de outra conta nem de post excluído', async () => {
    const client = await createClient({ timezone: 'America/Sao_Paulo' });
    const account = await createSocialAccount({ clientId: client.id });
    const otherAccount = await createSocialAccount({ clientId: client.id });
    const post = await createPost({ clientId: client.id, socialAccountId: account.id });
    const deletedPost = await createPost({
      clientId: client.id,
      socialAccountId: account.id,
      deletedAt: NOW,
    });
    const foreign = await createPost({ clientId: client.id, socialAccountId: otherAccount.id });
    for (let index = 0; index < 25; index += 1) {
      await getDb()
        .insert(publishLogs)
        .values({
          postId: post.id,
          stage: index % 2 === 0 ? 'container' : 'status',
          attempt: 1,
          succeeded: index !== 24,
          error: index === 24 ? 'Instagram API: Invalid parameter' : null,
          createdAt: new Date(NOW.getTime() + index * 60_000),
        });
    }
    await getDb()
      .insert(publishLogs)
      .values({ postId: deletedPost.id, stage: 'publish', createdAt: at(1) });
    await getDb()
      .insert(publishLogs)
      .values({ postId: foreign.id, stage: 'publish', createdAt: at(1) });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const result = await loadPublishLogsAction(account.ulid);
    expect(result.ok).toBe(true);
    const logs = result.ok ? (result.data?.logs ?? []) : [];
    expect(logs).toHaveLength(20);
    expect(logs[0]).toMatchObject({
      succeeded: false,
      stageLabel: 'Criação do container',
      attempt: 1,
      error: 'Instagram API: Invalid parameter',
      postHref: `/painel/posts/${post.ulid}`,
      createdAt: '10/12/2026 09:24',
    });
    expect(new Set(logs.map((log) => log.postHref))).toEqual(
      new Set([`/painel/posts/${post.ulid}`]),
    );
  });

  it('gestor não abre o histórico de conta alheia (403); inexistente ou malformada, 404', async () => {
    const mine = await createClient();
    const theirs = await createClient();
    const foreign = await createSocialAccount({ clientId: theirs.id });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [{ id: mine.id }] });
    await signIn(gestor.id);
    expect(await loadPublishLogsAction(foreign.ulid)).toMatchObject({ ok: false, status: 403 });
    expect(await loadPublishLogsAction('01J00000000000000000000000')).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(await loadPublishLogsAction('x\u0000')).toMatchObject({ ok: false, status: 404 });
    const creator = await createUser({ role: RoleName.Criador, clients: [{ id: mine.id }] });
    const own = await createSocialAccount({ clientId: mine.id });
    await signIn(creator.id);
    expect(await loadPublishLogsAction(own.ulid)).toMatchObject({ ok: false, status: 403 });
  });
});

describe('página do cliente', () => {
  it('gestor vê "Conectar Instagram", "Reconectar" com ?conta= e "Desconectar"; criador não vê nenhum', async () => {
    const client = await createClient();
    const expired = await createSocialAccount({
      clientId: client.id,
      username: 'expirada_aqui',
      state: 'expired',
      lastError: 'Motivo do erro da conta',
    });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [{ id: client.id }] });
    await signIn(gestor.id);
    const params = {
      params: Promise.resolve({ ulid: client.ulid }),
      searchParams: Promise.resolve({}),
    };
    const page = await html(ClientPage(params));
    expect(page).toContain('Conectar Instagram');
    expect(page).toContain(
      `/painel/integracoes/instagram/conectar/${client.ulid}?conta=${expired.ulid}`,
    );
    expect(page).toContain('Reconectar');
    expect(page).toContain('Desconectar');
    expect(page).toContain('Motivo do erro da conta');
    expect(page).toContain('Token expirado');

    const creator = await createUser({ role: RoleName.Criador, clients: [{ id: client.id }] });
    await signIn(creator.id);
    const creatorPage = await html(ClientPage(params));
    expect(creatorPage).not.toContain('Conectar Instagram');
    expect(creatorPage).not.toContain('Reconectar');
    expect(creatorPage).not.toContain('Desconectar');
    expect(creatorPage).toContain('@expirada_aqui');
  });

  it('conta conectada sem a permissão de métricas: o aviso aparece com "Reconectar" neutro, e a conta continua "Conectada"; o criador vê o aviso sem o botão', async () => {
    const client = await createClient();
    const account = await createSocialAccount({
      clientId: client.id,
      username: 'sem_metricas_aqui',
      scopes: [
        'instagram_business_basic',
        'instagram_business_content_publish',
        'instagram_business_manage_comments',
      ],
    });
    const complete = await createSocialAccount({ clientId: client.id, username: 'completa_aqui' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [{ id: client.id }] });
    await signIn(gestor.id);
    const params = {
      params: Promise.resolve({ ulid: client.ulid }),
      searchParams: Promise.resolve({}),
    };
    const page = await html(ClientPage(params));
    expect(page).toContain('Métricas indisponíveis: reconecte e aceite a permissão de métricas.');
    expect(page).not.toContain('Primeiro comentário dos posts não será publicado');
    expect(page).toContain('Conectada');
    expect(page).not.toContain('Token expirado');
    expect(page).toContain(
      `/painel/integracoes/instagram/conectar/${client.ulid}?conta=${account.ulid}`,
    );
    // A conta completa não ganha "Reconectar".
    expect(page).not.toContain(`?conta=${complete.ulid}`);
    expect(page).toMatch(/border-slate-300[^"]*">Reconectar<\/a>/);

    const creator = await createUser({ role: RoleName.Criador, clients: [{ id: client.id }] });
    await signIn(creator.id);
    const creatorPage = await html(ClientPage(params));
    expect(creatorPage).toContain(
      'Métricas indisponíveis: reconecte e aceite a permissão de métricas.',
    );
    expect(creatorPage).not.toContain('Reconectar');
  });

  it('sem conta: o estado vazio diz o próximo passo conforme a permissão', async () => {
    const client = await createClient();
    const creator = await createUser({ role: RoleName.Criador, clients: [{ id: client.id }] });
    await signIn(creator.id);
    const params = {
      params: Promise.resolve({ ulid: client.ulid }),
      searchParams: Promise.resolve({}),
    };
    expect(await html(ClientPage(params))).toContain(
      'Peça a um gestor de contas para conectar o Instagram deste cliente.',
    );
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    expect(await html(ClientPage(params))).toContain(
      'Clique em &quot;Conectar Instagram&quot; e autorize com um perfil que administre a conta profissional do cliente.',
    );
  });

  it('o retorno do OAuth aparece no alerta do topo uma vez (aviso de leitura única do próprio usuário)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const id = await putFlash(owner.id, { tone: 'error', message: 'Mensagem de erro do retorno' });
    const params = {
      params: Promise.resolve({ ulid: client.ulid }),
      searchParams: Promise.resolve({ retorno: id as string }),
    };
    expect(await html(ClientPage(params))).toContain('Mensagem de erro do retorno');
    const again = {
      params: Promise.resolve({ ulid: client.ulid }),
      searchParams: Promise.resolve({ retorno: id as string }),
    };
    expect(await html(ClientPage(again))).not.toContain('Mensagem de erro do retorno');
  });
});

describe('rota de início da conexão', () => {
  function connect(clientUlid: string, query = '') {
    return connectRoute(
      new Request(
        `http://localhost:3000/painel/integracoes/instagram/conectar/${clientUlid}${query}`,
      ),
      { params: Promise.resolve({ ulid: clientUlid }) },
    );
  }

  it('redireciona (302) para o Instagram; criador recebe a página 403; portal vai para /portal; sem sessão, login', async () => {
    const client = await createClient();
    resetFakeRequest();
    const anonymous = await connect(client.ulid, '?conta=');
    expect(anonymous.status).toBe(302);
    expect(anonymous.headers.get('location')).toBe(
      `/entrar?voltar=${encodeURIComponent(`/painel/integracoes/instagram/conectar/${client.ulid}?conta=`)}`,
    );

    const gestor = await createUser({ role: RoleName.Gestor, clients: [{ id: client.id }] });
    await signIn(gestor.id);
    const ok = await connect(client.ulid);
    expect(ok.status).toBe(302);
    expect(
      ok.headers
        .get('location')
        ?.startsWith('https://www.instagram.com/oauth/authorize?client_id=app-id-paginas'),
    ).toBe(true);

    const creator = await createUser({ role: RoleName.Criador, clients: [{ id: client.id }] });
    await signIn(creator.id);
    const denied = await connect(client.ulid);
    expect(denied.status).toBe(403);
    expect(await denied.text()).toContain('Você não tem acesso a isto');

    const missing = await connect('01J00000000000000000000000');
    expect(missing.status).toBe(404);

    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [{ id: client.id }] });
    await signIn(viewer.id);
    expect((await connect(client.ulid)).headers.get('location')).toBe('/portal');
  });

  it('sem as credenciais: volta ao cliente com o erro que diz o que preencher', async () => {
    vi.stubEnv('IG_APP_ID', '');
    resetEnvCache();
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const target = (await connect(client.ulid)).headers.get('location') ?? '';
    expect(target.startsWith(`/painel/clientes/${client.ulid}?retorno=`)).toBe(true);
    const id = new URL(target, 'http://x').searchParams.get('retorno') as string;
    const page = await html(
      ClientPage({
        params: Promise.resolve({ ulid: client.ulid }),
        searchParams: Promise.resolve({ retorno: id }),
      }),
    );
    expect(page).toContain(
      'Preencha IG_APP_ID, IG_APP_SECRET e IG_REDIRECT_URI no .env e tente de novo.',
    );
  });
});
