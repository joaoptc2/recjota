import type { Route } from '@playwright/test';
import { agencyUser } from './dashboard-helpers';
import { DEMO, expect, isMobile, login, test, waitForHydration } from './fixtures';
import { withDatabase } from './planning-helpers';

const AGENCY_AREAS = [
  'Painel',
  'Clientes',
  'Calendário',
  'Aprovações',
  'Biblioteca',
  'Tarefas',
  'Campanhas',
  'Briefings',
  'Relatórios',
  'Integrações',
  'Configurações',
];

test('visitante que abre o painel vai para /entrar guardando o destino', async ({ page }) => {
  await page.goto('/painel/clientes');
  await expect(page).toHaveURL(/\/entrar\?voltar=%2Fpainel%2Fclientes$/);
  await expect(page).toHaveTitle('Entrar — Agência Demo');
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
  await expect(page.getByText('O acesso é somente por convite.')).toBeVisible();

  await page.goto('/');
  await expect(page).toHaveURL(/\/entrar$/);
});

test('owner demo entra, cai no painel e vê toda a navegação', async ({ page }) => {
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await expect(page).toHaveTitle('Painel — Agência Demo');

  if (isMobile(page)) {
    const bottom = page.getByRole('navigation', { name: 'Navegação inferior' });
    await expect(bottom.getByRole('link')).toHaveText([
      'Painel',
      'Clientes',
      'Calendário',
      'Aprovações',
    ]);
    // O menu é um diálogo do React: clicar antes de hidratar não abre nada.
    await waitForHydration(page.getByRole('button', { name: 'Abrir menu' }));
    await page.getByRole('button', { name: 'Abrir menu' }).click();
    const menu = page.getByRole('dialog').getByRole('navigation', { name: 'Menu' });
    await expect(menu.getByRole('link')).toHaveText(AGENCY_AREAS);
    await menu.getByRole('link', { name: 'Configurações' }).click();
    await expect(page).toHaveURL(/\/painel\/configuracoes$/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } else {
    const nav = page.getByRole('navigation', { name: 'Navegação principal' });
    await expect(nav.getByRole('link')).toHaveText(AGENCY_AREAS);
    await expect(nav.getByRole('link', { name: 'Painel' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('user-name')).toHaveText(DEMO.owner.name);
    await expect(page.getByText('Proprietário', { exact: true })).toBeVisible();
    await nav.getByRole('link', { name: 'Clientes' }).click();
    await expect(page).toHaveURL(/\/painel\/clientes$/);
    await expect(nav.getByRole('link', { name: 'Clientes' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByRole('heading', { level: 1, name: 'Clientes' })).toBeVisible();
    // A lista real (Fase B) com os clientes do seed.
    await expect(page.getByRole('link', { name: 'Acme Café' }).first()).toBeVisible();
  }
  if (isMobile(page)) {
    // Configurações: a saúde do sistema de verdade (Fase D, passo D3), sem o aviso "em breve".
    await expect(page.getByRole('heading', { level: 2, name: 'Saúde do sistema' })).toBeVisible();
    await expect(page.getByText(/chega na Fase [BCD] da nova versão/)).toHaveCount(0);
  }
});

test('login com senha errada mostra a mensagem do Laravel e continua em /entrar', async ({
  page,
}) => {
  await login(page, DEMO.owner.email, 'senha-errada');
  await expect(page.getByText('E-mail ou senha incorretos.')).toBeVisible();
  await expect(page).toHaveURL(/\/entrar$/);
  await expect(page.getByLabel('E-mail')).toHaveValue(DEMO.owner.email);
  await expect(page.getByLabel('Senha')).toHaveValue('');
});

test('client_admin demo entra no portal com a marca do cliente e nada técnico', async ({
  page,
}) => {
  await login(page, DEMO.acmeAdmin.email);
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page).toHaveTitle('Seu painel — Acme Café');
  await expect(page.getByRole('heading', { level: 1, name: 'Seu painel' })).toBeVisible();
  await expect(page.getByText('Acme Café', { exact: true })).toBeVisible();
  await expect(page.getByTestId('portal-initial')).toHaveText('A');
  await expect(page.getByTestId('portal-initial')).toHaveCSS('background-color', 'rgb(180, 83, 9)');

  const nav = isMobile(page)
    ? page.getByRole('navigation', { name: 'Navegação inferior' })
    : page.getByRole('navigation', { name: 'Navegação do portal' });
  await expect(nav.getByRole('link')).toHaveText(['Seu painel', 'Aprovações', 'Relatórios']);
  for (const technical of ['Integrações', 'Configurações', 'Clientes']) {
    await expect(page.getByText(technical, { exact: true })).toHaveCount(0);
  }

  // Usuário do cliente que tenta abrir o painel volta para o portal.
  await page.goto('/painel');
  await expect(page).toHaveURL(/\/portal$/);
});

test('o portal não tem configurações nem integrações: as duas rotas respondem 404 ao usuário do cliente (AUTH-264, AUTH-093)', async ({
  page,
}) => {
  await login(page, DEMO.acmeAdmin.email);
  await expect(page).toHaveURL(/\/portal$/);
  for (const path of ['/portal/configuracoes', '/portal/integracoes']) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
    await expect(page, path).toHaveURL(new RegExp(`${path}$`));
    await expect(
      page.getByRole('heading', { level: 1, name: 'Página não encontrada' }),
    ).toBeVisible();
  }
});

test('rotas que no Laravel davam o 405 em inglês, abertas pela barra de endereços: /sair e /redefinir-senha sem token dão o 404 em pt-BR, no molde das outras páginas de erro (TELAS-403)', async ({
  page,
}) => {
  for (const path of ['/sair', '/redefinir-senha']) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Página não encontrada' }),
    ).toBeVisible();
    await expect(page.getByText('O endereço não existe ou o registro foi removido.')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  }
});

test('criador não vê Integrações nem Configurações e recebe 403 ao abrir pela URL', async ({
  page,
}) => {
  await login(page, DEMO.criador.email);
  await expect(page).toHaveURL(/\/painel$/);
  if (!isMobile(page)) {
    const nav = page.getByRole('navigation', { name: 'Navegação principal' });
    await expect(nav.getByRole('link', { name: 'Integrações' })).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Configurações' })).toHaveCount(0);
  }
  const response = await page.goto('/painel/configuracoes');
  expect(response?.status()).toBe(403);
  await expect(page.getByRole('heading', { name: 'Você não tem acesso a isto' })).toBeVisible();
  await expect(page.getByText('O que fazer')).toBeVisible();
});

test('sair encerra a sessão e volta para /entrar', async ({ page }) => {
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.getByRole('button', { name: 'Sair' }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/entrar$/);
  await page.goto('/painel');
  await expect(page).toHaveURL(/\/entrar\?voltar=%2Fpainel$/);
});

test('navegar pelas páginas renova o cookie junto com a sessão do banco: o navegador não perde a sessão antes do servidor (PUSH-SESSAO-COOKIE)', async ({
  page,
  context,
  playwright,
  baseURL,
}) => {
  const user = await agencyUser('gestor', []);
  await login(page, user.email);
  await expect(page).toHaveURL(/\/painel$/);
  const sessionCookie = async () =>
    (await context.cookies()).find((cookie) => cookie.name.endsWith('rj_session'));
  const original = await sessionCookie();
  if (original === undefined) throw new Error('sem o cookie de sessão depois do login');
  const ageSession = () =>
    withDatabase((db) =>
      db.query(
        `update sessions set last_seen_at = now() - interval '20 minutes',
           expires_at = now() + interval '1 day' where user_id = $1`,
        [user.id],
      ),
    );
  const dbExpires = () =>
    withDatabase(async (db) => {
      const { rows } = await db.query<{ expires: string }>(
        'select floor(extract(epoch from expires_at))::bigint as expires from sessions where user_id = $1',
        [user.id],
      );
      return Number(rows[0]?.expires);
    });

  // A sessão envelhece: último uso há 20 minutos (a renovação de 15 min venceu). Um GET de
  // página (Server Component, que não pode gravar cookie) com o cookie desta sessão: a
  // resposta traz o `Set-Cookie` com a validade nova, a mesma que ficou no banco.
  await ageSession();
  const api = await playwright.request.newContext({
    baseURL,
    extraHTTPHeaders: { cookie: `${original.name}=${original.value}` },
  });
  try {
    const response = await api.get('/painel', { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    const setCookie = response
      .headersArray()
      .filter((header) => header.name.toLowerCase() === 'set-cookie')
      .map((header) => header.value)
      .find((value) => value.startsWith(`${original.name}=`));
    expect(setCookie, 'a página regrava o cookie de sessão').toBeDefined();
    expect(setCookie).toContain(`${original.name}=${original.value};`);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    const expires = /Expires=([^;]+)/i.exec(setCookie ?? '')?.[1] ?? '';
    const renewed = await dbExpires();
    expect(renewed).toBeGreaterThan(Date.now() / 1000 + 29 * 24 * 60 * 60);
    expect(Math.floor(new Date(expires).getTime() / 1000)).toBe(renewed);
  } finally {
    await api.dispose();
  }

  // No navegador: de novo vencida a renovação, uma navegação comum regrava o cookie com a
  // validade do banco.
  await ageSession();
  await page.goto('/painel');
  await expect(page).toHaveURL(/\/painel$/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const browserRenewed = await dbExpires();
  expect(browserRenewed).toBeGreaterThan(Date.now() / 1000 + 29 * 24 * 60 * 60);
  await expect
    .poll(async () => Math.floor((await sessionCookie())?.expires ?? 0))
    .toBe(browserRenewed);
});

test('sem conexão: "Entrar" volta com o e-mail (a senha nunca), e "Sair" avisa que não saiu, com o foco no botão, sem o "Erro 500" (B-19)', async ({
  page,
}) => {
  const offline = (route: Route) =>
    route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue();
  await page.goto('/entrar');
  const email = page.getByLabel('E-mail');
  await waitForHydration(email);
  await email.fill(DEMO.owner.email);
  await page.getByLabel('Senha').fill('senha-que-nao-chegou');
  await page.route((url) => url.pathname === '/entrar', offline);
  await page.getByRole('button', { name: 'Entrar' }).click();
  const lost = page.getByTestId('action-connection-lost');
  await expect(lost).toContainText(
    'Sem conexão com o servidor: não deu para confirmar se o envio chegou. Confira a conexão, digite a senha de novo (por segurança, ela não fica guardada) e envie.',
  );
  await expect(lost).toBeFocused();
  await expect(page.getByLabel('E-mail')).toHaveValue(DEMO.owner.email);
  await expect(page.getByLabel('Senha')).toHaveValue('');
  await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });

  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  const logout = page.getByRole('button', { name: 'Sair' }).filter({ visible: true }).first();
  await waitForHydration(logout);
  await page.route((url) => url.pathname === '/painel', offline);
  await logout.click();
  await expect(page.getByText('Sem conexão com o servidor: não deu para sair.')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Sair' }).filter({ visible: true }).first(),
  ).toBeFocused();
  await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
  await expect(page).toHaveURL(/\/painel$/);
  await page.unrouteAll({ behavior: 'wait' });
});
