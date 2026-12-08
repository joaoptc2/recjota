import { DEMO, expect, isMobile, login, test, waitForHydration } from './fixtures';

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
    // Configurações: a saúde do sistema ainda é da Fase D.
    await expect(page.getByText(/chega na Fase [BCD] da nova versão/)).toBeVisible();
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
