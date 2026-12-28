import { randomInt } from 'node:crypto';
import type { Locator, Page, Route } from '@playwright/test';
import { ulid as newUlid } from 'ulid';
import { expectFocusInside } from './approval-helpers';
import { textContrast } from './contrast-helpers';
import { agencyUser } from './dashboard-helpers';
import { expect, login, test, waitForHydration } from './fixtures';
import {
  expectNoHorizontalOverflow,
  planningClient,
  suffix,
  withDatabase,
} from './planning-helpers';

/**
 * Conexão do Instagram, retorno do OAuth, desconectar/reconectar e "Saúde das integrações"
 * (Fase C, passo C1; ARQUITETURA, seção 24), no celular e no desktop, com o servidor falso das
 * APIs (scripts/e2e-fake-apis.mjs). O redirecionamento para a tela de autorização do
 * Instagram é interceptado com `page.route`: o teste pede a página "Conectar" ao servidor sem
 * seguir o redirecionamento, lê o `state` da URL do Instagram e devolve ao navegador o
 * callback com o `code` do cenário (nenhuma chamada sai para a internet).
 */

type Scenario = { id: string; u: string; fail?: '190'; perms?: string };

function codeFor(scenario: Scenario): string {
  return `e2e.${Buffer.from(JSON.stringify(scenario)).toString('base64url')}`;
}

function externalId(): string {
  return `1784${randomInt(100_000_000, 999_999_999)}${randomInt(10, 99)}`;
}

async function insertAccount(seed: {
  clientId: number;
  username: string;
  externalId?: string;
  status?: 'connected' | 'expired';
  expiresInDays?: number | null;
  lastError?: string | null;
  /** Permissões gravadas na conexão (`null`, o padrão: desconhecidas). */
  scopes?: string[] | null;
}): Promise<string> {
  const ulid = newUlid();
  await withDatabase((db) =>
    db.query(
      `insert into social_accounts (ulid, client_id, platform, external_id, username, display_name,
         account_type, connection_status, token_expires_at, token_refreshed_at, last_error, scopes)
       values ($1, $2, 'instagram', $3, $4, $4, 'business', $5,
         case when $6::int is null then null else now() + make_interval(days => $6::int) end,
         now() - interval '2 days', $7, $8::jsonb)`,
      [
        ulid,
        seed.clientId,
        seed.externalId ?? externalId(),
        seed.username,
        seed.status ?? 'connected',
        seed.expiresInDays === undefined ? 40 : seed.expiresInDays,
        seed.lastError ?? null,
        seed.scopes === undefined || seed.scopes === null ? null : JSON.stringify(seed.scopes),
      ],
    ),
  );
  return ulid;
}

/** As três permissões que o Laravel pedia: sem a de métricas (ARQUITETURA §24). */
const WITHOUT_INSIGHTS = [
  'instagram_business_basic',
  'instagram_business_content_publish',
  'instagram_business_manage_comments',
];
const INSIGHTS_NOTICE = 'Métricas indisponíveis: reconecte e aceite a permissão de métricas.';

/**
 * Nenhum texto da região vaza do próprio elemento nem passa da largura da janela: cada linha,
 * parágrafo e célula com `scrollWidth == clientWidth`, e a borda direita dentro da tela. Um
 * contêiner com `overflow-hidden` esconderia o vazamento da conferência da página inteira. O
 * texto só para leitor de tela (`sr-only`, 1 px de largura de propósito) fica de fora.
 */
async function expectEveryTextFits(
  region: Locator,
  selector = 'li, p, dt, dd, h3, a',
): Promise<void> {
  await expect
    .poll(() =>
      region.evaluate((root, query) => {
        const width = document.documentElement.clientWidth;
        const elements = [root, ...Array.from(root.querySelectorAll(query))];
        return elements
          .filter((element) => !element.classList.contains('sr-only'))
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            return element.scrollWidth - element.clientWidth > 0 || Math.round(rect.right) > width;
          })
          .map((element) => (element.textContent ?? '').slice(0, 40));
      }, selector),
    )
    .toEqual([]);
}

/**
 * Intercepta a página "Conectar"/"Reconectar": busca no servidor sem seguir o redirecionamento
 * (a resposta aponta para www.instagram.com com o `state`) e devolve ao navegador o callback.
 */
async function interceptAuthorization(page: Page, query: (state: string) => string): Promise<void> {
  await page.route('**/painel/integracoes/instagram/conectar/**', async (route: Route) => {
    const response = await route.fetch({ maxRedirects: 0 });
    const location = response.headers().location ?? '';
    const authorize = new URL(location);
    expect(`${authorize.origin}${authorize.pathname}`).toBe(
      'https://www.instagram.com/oauth/authorize',
    );
    const state = authorize.searchParams.get('state') ?? '';
    expect(state).toMatch(/^[A-Za-z0-9]{40}$/);
    await route.fulfill({
      status: 302,
      headers: {
        location: new URL(
          `/api/oauth/instagram/callback?${query(state)}`,
          route.request().url(),
        ).toString(),
      },
    });
  });
}

test.describe('Instagram: conexão pelo detalhe do cliente', () => {
  // Sem o service worker: o `page.route` que troca a ida ao Instagram pelo callback não pode ser
  // contornado por ele (a navegação atendida pelo SW não passa pelo roteamento do Playwright).
  test.use({ serviceWorkers: 'block' });

  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'wait' });
  });

  test('conectar até a conta aparecer conectada, com o aviso no topo e o foco fora do <body>', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente IG ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const username = `ig_${suffix()}`;
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await page.goto(`/painel/clientes/${client.ulid}`);
    const connect = page.getByRole('link', { name: 'Conectar Instagram' });
    await waitForHydration(connect);
    await expect(page.getByText('Nenhuma conta conectada')).toBeVisible();
    await interceptAuthorization(
      page,
      (state) => `code=${codeFor({ id: externalId(), u: username })}&state=${state}`,
    );
    await connect.click();
    await page.waitForURL(new RegExp(`/painel/clientes/${client.ulid}\\?retorno=`));
    const alert = page.getByText(`Conta @${username} conectada ao cliente ${client.name}.`);
    await expect(alert).toBeVisible();
    await expect(
      page.getByText('O acesso é renovado automaticamente; validade atual até'),
    ).toBeVisible();
    const accounts = page.getByTestId('contas-instagram');
    await expect(accounts.getByText(`@${username}`)).toBeVisible();
    await expect(accounts.getByText('Conectada')).toBeVisible();
    await expect(accounts.getByText(/acesso válido até \d{2}\/\d{2}\/\d{4}/)).toBeVisible();
    await expectFocusInside(page);
    expect(await textContrast(alert)).toBeGreaterThanOrEqual(4.5);
  });

  test('conectar sem aceitar a permissão de métricas: conecta, o retorno avisa e a conta fica "Conectada" com o aviso e "Reconectar" neutro', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente IG sem métricas ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const username = `sem_metricas_${suffix()}`;
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await page.goto(`/painel/clientes/${client.ulid}`);
    const connect = page.getByRole('link', { name: 'Conectar Instagram' });
    await waitForHydration(connect);
    await interceptAuthorization(
      page,
      (state) =>
        `code=${codeFor({ id: externalId(), u: username, perms: WITHOUT_INSIGHTS.join(',') })}&state=${state}`,
    );
    await connect.click();
    await page.waitForURL(new RegExp(`/painel/clientes/${client.ulid}\\?retorno=`));
    const alert = page.getByText(
      'Sem a permissão de métricas, os relatórios desta conta ficam indisponíveis (a publicação não é afetada); reconecte e aceite todas as permissões para ativá-los.',
      { exact: false },
    );
    await expect(alert).toBeVisible();
    expect(await textContrast(alert)).toBeGreaterThanOrEqual(4.5);
    const accounts = page.getByTestId('contas-instagram');
    await expect(accounts.getByText(`@${username}`)).toBeVisible();
    await expect(accounts.getByText('Conectada')).toBeVisible();
    const notice = accounts.getByText(INSIGHTS_NOTICE);
    await expect(notice).toBeVisible();
    expect(await textContrast(notice)).toBeGreaterThanOrEqual(4.5);
    const reconnect = accounts.getByRole('link', { name: 'Reconectar' });
    await expect(reconnect).toBeVisible();
    expect(await textContrast(reconnect)).toBeGreaterThanOrEqual(4.5);
    await expectEveryTextFits(accounts);
    await expectNoHorizontalOverflow(page);
    await expectFocusInside(page);
  });

  test('autorização cancelada no Instagram volta com a mensagem que diz o que fazer', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente IG cancelado ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await page.goto(`/painel/clientes/${client.ulid}`);
    const connect = page.getByRole('link', { name: 'Conectar Instagram' });
    await waitForHydration(connect);
    await interceptAuthorization(
      page,
      (state) =>
        `error=access_denied&error_description=${encodeURIComponent('The user denied your request.')}&state=${state}`,
    );
    await connect.click();
    const message = page.getByText(
      'A autorização não foi concluída no Instagram (The user denied your request.). Clique em "Conectar Instagram" e aceite todas as permissões.',
    );
    await expect(message).toBeVisible();
    await expectFocusInside(page);
    expect(await textContrast(message)).toBeGreaterThanOrEqual(4.5);
    await expect(page.getByText('Nenhuma conta conectada')).toBeVisible();
  });

  test('código recusado pelo Instagram (190) vira a mensagem acionável, sem conta nova', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente IG 190 ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await page.goto(`/painel/clientes/${client.ulid}`);
    const connect = page.getByRole('link', { name: 'Conectar Instagram' });
    await waitForHydration(connect);
    await interceptAuthorization(
      page,
      (state) => `code=${codeFor({ id: externalId(), u: 'x', fail: '190' })}&state=${state}`,
    );
    await connect.click();
    const message = page.getByText(
      'O Instagram não reconhece mais o acesso desta conta. Clique em "Reconectar" e autorize novamente.',
    );
    await expect(message).toBeVisible();
    await expect(page.getByText('Nenhuma conta conectada')).toBeVisible();
    await expectFocusInside(page);
    expect(await textContrast(message)).toBeGreaterThanOrEqual(4.5);
  });

  test('motivo longo sem espaço vindo do Instagram quebra no alerta sem alargar a tela', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente IG motivo longo ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const reason = `motivo_${'z'.repeat(250)}`;
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await page.goto(`/painel/clientes/${client.ulid}`);
    const connect = page.getByRole('link', { name: 'Conectar Instagram' });
    await waitForHydration(connect);
    await interceptAuthorization(
      page,
      (state) =>
        `error=access_denied&error_description=${encodeURIComponent(reason)}&state=${state}`,
    );
    await connect.click();
    await expect(page.getByText(reason, { exact: false })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectFocusInside(page);
  });

  test('reconectar a conta expirada e depois desconectar, com o foco sempre fora do <body>', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente IG reconecta ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const id = externalId();
    const username = `expirada_${suffix()}`;
    await insertAccount({
      clientId: client.id,
      username,
      externalId: id,
      status: 'expired',
      expiresInDays: -2,
      lastError:
        'O Instagram não reconhece mais o acesso desta conta. Clique em "Reconectar" e autorize novamente.',
    });
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await page.goto(`/painel/clientes/${client.ulid}`);
    const accounts = page.getByTestId('contas-instagram');
    const expiredBadge = accounts.getByText('Token expirado');
    await expect(expiredBadge).toBeVisible();
    expect(await textContrast(expiredBadge)).toBeGreaterThanOrEqual(4.5);
    const reconnect = accounts.getByRole('link', { name: 'Reconectar' });
    await waitForHydration(reconnect);
    expect(await textContrast(reconnect)).toBeGreaterThanOrEqual(4.5);
    await interceptAuthorization(
      page,
      (state) => `code=${codeFor({ id, u: username })}&state=${state}`,
    );
    await reconnect.click();
    await expect(
      page.getByText(`Conta @${username} conectada ao cliente ${client.name}.`),
    ).toBeVisible();
    const connectedBadge = accounts.getByText('Conectada');
    await expect(connectedBadge).toBeVisible();
    expect(await textContrast(connectedBadge)).toBeGreaterThanOrEqual(4.5);
    await expect(accounts.getByRole('link', { name: 'Reconectar' })).toHaveCount(0);
    await page.unrouteAll({ behavior: 'wait' });

    const disconnect = accounts.getByRole('button', { name: 'Desconectar' });
    await waitForHydration(disconnect);
    await disconnect.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(`Desconectar @${username} de ${client.name}?`);
    await dialog.getByRole('button', { name: 'Desconectar' }).click();
    await expect(
      page.getByText(`Conta @${username} desconectada de ${client.name}.`),
    ).toBeVisible();
    await expect(page.getByText('Nenhuma conta conectada')).toBeVisible();
    await expectFocusInside(page);
  });

  test('callback com state inválido mostra a página 403 com a orientação', async ({ page }) => {
    const client = await planningClient(`Cliente IG 403 ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    const response = await page.goto(
      `/api/oauth/instagram/callback?code=codigo-qualquer&state=${'Z'.repeat(40)}`,
    );
    expect(response?.status()).toBe(403);
    const message = page.getByText(
      'A autorização do Instagram não corresponde a um pedido iniciado aqui ou expirou.',
      { exact: false },
    );
    await expect(message).toBeVisible();
    expect(await textContrast(message)).toBeGreaterThanOrEqual(4.5);
    await expect(page.getByRole('link', { name: 'Ir para Clientes' })).toBeVisible();
    await expect(page.locator('body')).not.toContainText('codigo-qualquer');
    await expectNoHorizontalOverflow(page);
  });
});

test.describe('Instagram: conexão com o service worker ativo', () => {
  // Sem `serviceWorkers: 'block'`: em produção a volta do Instagram (navegação vinda de outro
  // site) passa pelo service worker. Só a tela de autorização (www.instagram.com) é trocada.
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'wait' });
  });

  test('conectar com o service worker controlando a página: só www.instagram.com é interceptado, a volta passa pelo service worker e a conta aparece conectada', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente IG SW ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const username = `sw_${suffix()}`;
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await page.goto(`/painel/clientes/${client.ulid}`);
    // O service worker (registrado só no build de produção, como o do e2e) instala, ativa e
    // passa a controlar a página.
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.reload();
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
      .toBe(true);
    const origin = new URL(page.url()).origin;
    const authorizations: string[] = [];
    await page.route('https://www.instagram.com/**', async (route: Route) => {
      const authorize = new URL(route.request().url());
      authorizations.push(`${authorize.origin}${authorize.pathname}`);
      const state = authorize.searchParams.get('state') ?? '';
      expect(state).toMatch(/^[A-Za-z0-9]{40}$/);
      await route.fulfill({
        status: 302,
        headers: {
          location: `${origin}/api/oauth/instagram/callback?code=${codeFor({ id: externalId(), u: username })}&state=${state}`,
        },
      });
    });
    const connect = page.getByRole('link', { name: 'Conectar Instagram' });
    await waitForHydration(connect);
    await connect.click();
    await page.waitForURL(new RegExp(`/painel/clientes/${client.ulid}\\?retorno=`));
    expect(authorizations).toEqual(['https://www.instagram.com/oauth/authorize']);
    // A navegação de volta passou pelo service worker: o `workerStart` da página é zero quando
    // nenhum service worker atende a navegação.
    expect(
      await page.evaluate(() => {
        const [navigation] = performance.getEntriesByType(
          'navigation',
        ) as PerformanceNavigationTiming[];
        return (navigation?.workerStart ?? 0) > 0;
      }),
    ).toBe(true);
    await expect(
      page.getByText(`Conta @${username} conectada ao cliente ${client.name}.`),
    ).toBeVisible();
    const accounts = page.getByTestId('contas-instagram');
    await expect(accounts.getByText(`@${username}`)).toBeVisible();
    await expect(accounts.getByText('Conectada')).toBeVisible();
    expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
    await expectFocusInside(page);
  });
});

test.describe('Instagram: Saúde das integrações', () => {
  test('conta saudável, expirando e expirada; histórico abre e fecha com o foco no botão', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente Saúde ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const tag = suffix();
    const healthy = await insertAccount({
      clientId: client.id,
      username: `saudavel_${tag}`,
      expiresInDays: 40,
    });
    await insertAccount({ clientId: client.id, username: `expirando_${tag}`, expiresInDays: 3 });
    // Espelho local da cota esgotado na janela corrente (o motor do passo C2 é quem grava).
    await withDatabase((db) =>
      db.query(
        `insert into publishing_quotas (social_account_id, window_start, used_count, quota_total)
         select id, now() - interval '1 hour', 50, 50 from social_accounts where ulid = $1`,
        [healthy],
      ),
    );
    await insertAccount({
      clientId: client.id,
      username: `expirada_${tag}`,
      status: 'expired',
      expiresInDays: -2,
      lastError: 'O Instagram não reconhece mais o acesso desta conta.',
    });
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await page.goto('/painel/integracoes');
    await expect(page.getByRole('heading', { name: 'Integrações' })).toBeVisible();
    const list = page.getByTestId('saude-contas');
    await expect(list.getByText(`@saudavel_${tag}`)).toBeVisible();
    await expect(list.getByText('40 dia(s)')).toBeVisible();
    const warn = list.getByText('3 dia(s)');
    await expect(warn).toBeVisible();
    expect(await textContrast(warn)).toBeGreaterThanOrEqual(4.5);
    const expired = list.getByText('vencido há 2 dia(s)');
    await expect(expired).toBeVisible();
    expect(await textContrast(expired)).toBeGreaterThanOrEqual(4.5);
    const lastError = list.getByText(
      'Último erro: O Instagram não reconhece mais o acesso desta conta.',
    );
    expect(await textContrast(lastError)).toBeGreaterThanOrEqual(4.5);
    const unavailable = list.getByText('indisponível').first();
    await expect(unavailable).toBeVisible();
    expect(await textContrast(unavailable)).toBeGreaterThanOrEqual(4.5);
    const quota = list.getByText('50/50');
    await expect(quota).toBeVisible();
    expect(await textContrast(quota)).toBeGreaterThanOrEqual(4.5);
    const since = list.getByText(/^desde \d{2}:\d{2}$/);
    expect(await textContrast(since)).toBeGreaterThanOrEqual(4.5);
    await expect(page.getByText('Precisam reconectar')).toBeVisible();

    const history = list.getByRole('button', { name: 'Histórico de publicação' }).first();
    await waitForHydration(history);
    await history.click();
    await expect(
      list.getByText(
        'Nenhuma chamada registrada para esta conta ainda. O histórico começa no primeiro post agendado.',
      ),
    ).toBeVisible();
    const close = list.getByRole('button', { name: 'Fechar histórico' });
    await expect(close).toBeFocused();
    await expect(close).toHaveAttribute('aria-expanded', 'true');
    await close.click();
    await expect(list.getByRole('button', { name: 'Fechar histórico' })).toHaveCount(0);
    await expectFocusInside(page);
  });

  test('conta sem a permissão de métricas (e de comentários): saudável, com os avisos em âmbar legíveis, sem vazar na tela', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente Avisos ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const tag = suffix();
    const username = `aviso_${'k'.repeat(60)}_${tag}`;
    await insertAccount({
      clientId: client.id,
      username,
      scopes: ['instagram_business_basic', 'instagram_business_content_publish'],
    });
    await insertAccount({ clientId: client.id, username: `sem_registro_${tag}`, scopes: null });
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await page.goto('/painel/integracoes');
    const list = page.getByTestId('saude-contas');
    const row = list.locator('li').filter({ hasText: `@${username}` });
    await expect(row.getByText('Conectada', { exact: false }).first()).toBeVisible();
    const notice = row.getByText(INSIGHTS_NOTICE);
    await expect(notice).toBeVisible();
    expect(await textContrast(notice)).toBeGreaterThanOrEqual(4.5);
    const comments = row.getByText(
      'Primeiro comentário dos posts não será publicado: reconecte e aceite a permissão de comentários.',
    );
    await expect(comments).toBeVisible();
    expect(await textContrast(comments)).toBeGreaterThanOrEqual(4.5);
    // A conta de permissões desconhecidas (scopes nulo) não ganha aviso.
    await expect(
      list
        .locator('li')
        .filter({ hasText: `@sem_registro_${tag}` })
        .getByTestId('aviso-permissao'),
    ).toHaveCount(0);
    await expectEveryTextFits(list);
    await expectNoHorizontalOverflow(page);

    await page.goto(`/painel/clientes/${client.ulid}`);
    const accounts = page.getByTestId('contas-instagram');
    await expect(accounts.getByText(INSIGHTS_NOTICE)).toBeVisible();
    await expectEveryTextFits(accounts);
    await expectNoHorizontalOverflow(page);
  });

  test('@usuário e erro longos sem espaço não alargam a tela (saúde, histórico e página do cliente)', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente Longo ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const username = `conta_${'x'.repeat(110)}_${suffix()}`;
    const accountUlid = await insertAccount({
      clientId: client.id,
      username,
      status: 'expired',
      expiresInDays: -1,
      lastError: `Erro_${'y'.repeat(300)}`,
    });
    // Uma chamada do motor com o texto técnico longo da API (quem grava é o PublishLogger, C2).
    const technical = `Instagram API: Invalid_OAuth_access_token_${'w'.repeat(260)}`;
    await withDatabase(async (db) => {
      const { rows } = await db.query<{ id: string }>(
        `insert into posts (ulid, client_id, social_account_id, type, caption, status,
           approval_status, current_version)
         select $1, $2, id, 'feed_image', 'Post do histórico', 'failed', 'approved', 1
           from social_accounts where ulid = $3
         returning id`,
        [newUlid(), client.id, accountUlid],
      );
      await db.query(
        `insert into publish_logs (post_id, attempt, stage, request, succeeded, error, created_at)
         values ($1, 2, 'container', '{}'::jsonb, false, $2, now())`,
        [rows[0]?.id, technical],
      );
    });
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await page.goto('/painel/integracoes');
    const list = page.getByTestId('saude-contas');
    await expect(list.getByText(`@${username}`)).toBeVisible();
    await expectNoHorizontalOverflow(page);
    // O cartão da lista corta o que vaza (overflow-hidden): a página sozinha não acusaria.
    await expectEveryTextFits(list);

    const history = list.getByRole('button', { name: 'Histórico de publicação' });
    await waitForHydration(history);
    await history.click();
    const heading = list.locator('h3');
    // Texto em caixa normal no HTML e maiúsculas só pelo CSS (TELAS-379).
    await expect(heading).toHaveText('Últimas 20 chamadas do motor de publicação');
    expect(await heading.evaluate((element) => getComputedStyle(element).textTransform)).toBe(
      'uppercase',
    );
    const error = list.getByText(technical);
    await expect(error).toBeVisible();
    await expect(list.getByText('tentativa 2')).toBeVisible();
    expect(await textContrast(error)).toBeGreaterThanOrEqual(4.5);
    await expectEveryTextFits(list);
    await expectNoHorizontalOverflow(page);
    await expect(list.getByRole('button', { name: 'Fechar histórico' })).toBeFocused();

    await page.goto(`/painel/clientes/${client.ulid}`);
    const accounts = page.getByTestId('contas-instagram');
    await expect(accounts.getByText(`@${username}`)).toBeVisible();
    await expectEveryTextFits(accounts);
    await expectNoHorizontalOverflow(page);
  });

  test('desconectar pela Saúde: diálogo com @ longo sem vazar, aviso de sucesso e foco fora do <body>; conta já desconectada em outra aba dá o aviso com o foco de volta no botão', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente_${'q'.repeat(60)}_${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const username = `d_${'m'.repeat(110)}_${suffix()}`;
    const other = `outra_aba_${suffix()}`;
    await insertAccount({ clientId: client.id, username, expiresInDays: 40 });
    const otherUlid = await insertAccount({ clientId: client.id, username: other });
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await page.goto('/painel/integracoes');
    const list = page.getByTestId('saude-contas');
    const row = list.locator('li').filter({ hasText: `@${username}` });
    const disconnect = row.getByRole('button', { name: 'Desconectar' });
    await waitForHydration(disconnect);
    await disconnect.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(`Desconectar @${username} de ${client.name}?`);
    // Título com o @ e o cliente longos quebra dentro do diálogo, sem rolagem lateral.
    await expectEveryTextFits(dialog, 'h2, p, button');
    await expectNoHorizontalOverflow(page);
    await dialog.getByRole('button', { name: 'Desconectar' }).click();
    const success = page.getByTestId('page-success');
    const done = success.getByText(`Conta @${username} desconectada de ${client.name}.`, {
      exact: false,
    });
    await expect(done).toBeVisible();
    expect(await textContrast(done)).toBeGreaterThanOrEqual(4.5);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(list.getByText(`@${username}`)).toHaveCount(0);
    await expect(list.getByText(`@${other}`)).toBeVisible();
    await expectFocusInside(page);
    await expectEveryTextFits(success, 'p, div');
    await expectNoHorizontalOverflow(page);

    // Outra aba desconectou a segunda conta: esta tela ainda mostra o botão, e a ação diz que a
    // conta não existe mais, com o foco de volta no botão que abriu o diálogo.
    await withDatabase((db) =>
      db.query(
        `update social_accounts set deleted_at = now(), access_token = null where ulid = $1`,
        [otherUlid],
      ),
    );
    const otherDisconnect = list
      .locator('li')
      .filter({ hasText: `@${other}` })
      .getByRole('button', { name: 'Desconectar' });
    await otherDisconnect.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Desconectar' }).click();
    const gone = page
      .getByTestId('page-error')
      .getByText(
        'Esta conta do Instagram não existe mais ou foi desconectada. Atualize a página para ver as contas atuais.',
      );
    await expect(gone).toBeVisible();
    expect(await textContrast(gone)).toBeGreaterThanOrEqual(4.5);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(otherDisconnect).toBeFocused();
    await expectNoHorizontalOverflow(page);
  });

  test('o portal do cliente não mostra nada disso: /painel/integracoes leva ao portal', async ({
    page,
  }) => {
    await login(page, 'aprovador@acme.test');
    await page.waitForURL('**/portal');
    await page.goto('/painel/integracoes');
    await page.waitForURL('**/portal');
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    // O conteúdo da página (os scripts do Next ficam fora do <main>).
    const text = (await page.getByRole('main').textContent()) ?? '';
    expect(text).not.toContain('Integrações');
    expect(text).not.toContain('Conectar Instagram');
    expect(text.toLowerCase()).not.toContain('token');
  });
});
