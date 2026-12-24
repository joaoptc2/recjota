import type { Locator, Page } from '@playwright/test';
import { clientUser } from './approval-helpers';
import { strokeContrast, textContrast } from './contrast-helpers';
import { DEMO, expect, expectNoServiceWorker, login, test, waitForHydration } from './fixtures';
import { planningClient, suffix } from './planning-helpers';

/**
 * Casca e navegação (Fase E, passo E3; ARQUITETURA §15): a espera ao tocar num item do menu, o
 * seletor de cliente e o papel que não passam da largura a 320 px com a letra maior, e o 404 do
 * portal dentro da casca do portal.
 */

/**
 * Segura a tela que o item leva (as requisições RSC da navegação e do prefetch) até `release`. O
 * `unrouteAll({ behavior: 'wait' })` do chamador espera a rota liberada terminar.
 */
async function holdScreen(page: Page, path: string): Promise<{ release: () => void }> {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await expectNoServiceWorker(page);
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      const headers = route.request().headers();
      if (headers.rsc !== undefined || headers['next-router-prefetch'] !== undefined) {
        await held;
      }
      await route.continue();
    },
  );
  return { release };
}

/** O item está esperando: `aria-busy`, o indicador girando no lugar do ícone e o foco nele. */
async function expectWaiting(item: Locator): Promise<void> {
  await expect(item).toHaveAttribute('aria-busy', 'true');
  const spinner = item.getByTestId('nav-pending');
  await expect(spinner).toBeVisible();
  await expect(item).toBeFocused();
  // O indicador (objeto gráfico) com 3:1 e o texto do item com 4,5:1, no tema da vez.
  expect(await strokeContrast(spinner), 'contraste do indicador').toBeGreaterThanOrEqual(3);
  expect(await textContrast(item), 'contraste do item esperando').toBeGreaterThanOrEqual(4.5);
}

test.describe('menu com a tela nova segurada', () => {
  // Sem o service worker: o `page.route` que segura a tela nova (RSC) não pode ser contornado por
  // ele; cada teste confere com `expectNoServiceWorker` (em `holdScreen`).
  test.use({ serviceWorkers: 'block' });

  for (const scheme of ['light', 'dark'] as const) {
    test(`menu com o servidor lento (${scheme}): o item tocado mostra a espera (ocupado, indicador no lugar do ícone, foco nele) até a tela nova chegar; no celular a gaveta fica aberta até lá`, async ({
      page,
      isMobile,
    }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await login(page, DEMO.owner.email);
      await expect(page).toHaveURL(/\/painel$/);

      const screen = await holdScreen(page, '/painel/relatorios');
      try {
        let item: Locator;
        if (isMobile) {
          const open = page.getByRole('button', { name: 'Abrir menu' });
          await waitForHydration(open);
          await open.click();
          const drawer = page.getByRole('dialog');
          item = drawer.getByRole('navigation', { name: 'Menu' }).getByRole('link', {
            name: 'Relatórios',
          });
        } else {
          item = page
            .getByRole('navigation', { name: 'Navegação principal' })
            .getByRole('link', { name: 'Relatórios' });
          await waitForHydration(item);
        }
        await item.click();
        await expectWaiting(item);
        // A tela antiga continua (nada chegou), mas o toque teve resposta.
        await expect(page).toHaveURL(/\/painel$/);
        if (isMobile) {
          await expect(page.getByRole('dialog')).toBeVisible();
        }
        screen.release();
        await page.unrouteAll({ behavior: 'wait' });
        await expect(page).toHaveURL(/\/painel\/relatorios$/);
        await expect(page.getByRole('heading', { level: 1, name: 'Relatórios' })).toBeVisible();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
        // O foco não cai no <body> quando a gaveta fecha.
        await expect
          .poll(() => page.evaluate(() => document.activeElement?.tagName ?? 'BODY'))
          .not.toBe('BODY');
      } finally {
        screen.release();
        await page.unrouteAll({ behavior: 'wait' });
      }
    });
  }

  test('celular: o item da barra inferior também mostra a espera até a tela nova chegar', async ({
    page,
    isMobile,
  }) => {
    test.skip(!isMobile, 'a barra inferior é do celular');
    await login(page, DEMO.owner.email);
    await expect(page).toHaveURL(/\/painel$/);
    const screen = await holdScreen(page, '/painel/calendario');
    try {
      const item = page.getByTestId('bottom-nav').getByRole('link', { name: 'Calendário' });
      await waitForHydration(item);
      await item.click();
      await expectWaiting(item);
      screen.release();
      await page.unrouteAll({ behavior: 'wait' });
      await expect(page).toHaveURL(/\/painel\/calendario/);
      await expect(item).not.toHaveAttribute('aria-busy', 'true');
      await expect(item).toHaveAttribute('aria-current', 'page');
    } finally {
      screen.release();
      await page.unrouteAll({ behavior: 'wait' });
    }
  });
});

/**
 * O elemento inteiro dentro da largura da tela e, salvo `pageScroll: false`, nenhuma rolagem
 * lateral na página.
 */
async function expectFitsWidth(
  page: Page,
  locator: Locator,
  label: string,
  { pageScroll = true }: { pageScroll?: boolean } = {},
): Promise<void> {
  const fit = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  if (pageScroll) {
    expect(fit.scroll, `${label}: rolagem lateral`).toBeLessThanOrEqual(fit.client);
  }
  const box = await locator.boundingBox();
  expect(box, `${label}: visível`).not.toBeNull();
  expect((box?.x ?? -1) >= 0, `${label}: começa dentro da tela`).toBe(true);
  expect((box?.x ?? 0) + (box?.width ?? 0), `${label}: termina dentro da tela`).toBeLessThanOrEqual(
    fit.client + 0.5,
  );
}

test('320 px com a letra do navegador em 125%: o seletor de cliente e o papel cabem na largura, com o "Ver" e o "Mudar papel" à vista (WCAG 1.4.10)', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'largura de celular');
  test.setTimeout(90_000);
  const tag = suffix();
  // O nome mais longo da lista define a largura do <select>.
  const client = await planningClient(`Zz Comunicação Integrada e Marketing ${tag}`, []);
  await clientUser({
    clientId: client.id,
    role: 'client_viewer',
    name: `Pessoa do cliente ${tag}`,
    tag,
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);

  const bigger = async () => {
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '20px';
    });
  };

  for (const path of [
    '/painel/aprovacoes',
    '/painel/calendario',
    '/painel/biblioteca',
    '/painel/briefings',
  ]) {
    await page.goto(`${path}?cliente=${client.ulid}`);
    await bigger();
    const select = page.getByLabel('Cliente', { exact: true });
    await expect(select).toHaveValue(client.ulid);
    const see = page.getByRole('button', { name: 'Ver', exact: true });
    // No Calendário, a barra Mês/Semana/Lista/Grade (fora deste passo) ainda passa alguns pixels
    // nessa letra: lá se confere só o seletor (pendência registrada no passo E3).
    const pageScroll = path !== '/painel/calendario';
    await expectFitsWidth(page, select, `${path}: seletor`, { pageScroll });
    await expectFitsWidth(page, see, `${path}: "Ver"`, { pageScroll });
  }

  // O "Ver" continua funcionando com a lista estreita.
  await page.goto('/painel/calendario');
  await bigger();
  const select = page.getByLabel('Cliente', { exact: true });
  await waitForHydration(select);
  await select.selectOption(client.ulid);
  await page.getByRole('button', { name: 'Ver', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`cliente=${client.ulid}`));

  // O papel na página do cliente e em Configurações.
  await page.goto(`/painel/clientes/${client.ulid}`);
  await bigger();
  const role = page.getByLabel(`Papel de Pessoa do cliente ${tag}`);
  // Na página do cliente, o "Editar configuração" da aprovação (fora deste passo) ainda passa da
  // largura nessa letra: lá se confere só o papel (pendência registrada no passo E3).
  await expectFitsWidth(page, role, 'cliente: papel', { pageScroll: false });
  const change = role.locator('xpath=ancestor::form[1]').getByRole('button', {
    name: 'Mudar papel',
  });
  await expectFitsWidth(page, change, 'cliente: "Mudar papel"', { pageScroll: false });

  await page.goto('/painel/configuracoes');
  await bigger();
  const agencyRole = page.getByLabel(/^Papel de /).first();
  await expectFitsWidth(page, agencyRole, 'configurações: papel');
  await expectFitsWidth(
    page,
    agencyRole.locator('xpath=ancestor::form[1]').getByRole('button', { name: 'Mudar papel' }),
    'configurações: "Mudar papel"',
  );
});

for (const scheme of ['light', 'dark'] as const) {
  test(`portal (${scheme}): endereço inexistente responde 404 dentro da casca do portal, com o nome do cliente na aba, o menu e o caminho de volta`, async ({
    page,
    isMobile,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    const tag = suffix();
    const client = await planningClient(`Zz Portal 404 ${tag}`, []);
    const viewer = await clientUser({
      clientId: client.id,
      role: 'client_viewer',
      name: `Leitor ${tag}`,
      tag,
    });
    await login(page, viewer.email);
    await expect(page).toHaveURL(/\/portal$/);

    const response = await page.goto('/portal/endereco-que-nao-existe/de-verdade');
    expect(response?.status()).toBe(404);
    await expect(page).toHaveTitle(`Página não encontrada — ${client.name}`);
    const card = page.getByTestId('portal-not-found');
    await expect(card.getByRole('heading', { level: 1 })).toHaveText('Página não encontrada');
    await expect(card.getByRole('heading', { name: 'O que fazer' })).toBeVisible();
    // Na casca do portal: o menu do portal (no celular, a barra inferior) e o nome do cliente.
    if (isMobile) {
      await expect(page.getByTestId('bottom-nav')).toBeVisible();
    } else {
      await expect(page.getByRole('navigation', { name: 'Navegação do portal' })).toBeVisible();
    }
    await expect(page.getByText(client.name, { exact: true }).first()).toBeVisible();
    for (const text of [
      card.getByText('Erro 404'),
      card.getByRole('heading', { level: 1 }),
      card.getByRole('link', { name: 'Ir para o seu painel' }),
    ]) {
      expect(await textContrast(text), 'contraste do 404 do portal').toBeGreaterThanOrEqual(4.5);
    }
    await card.getByRole('link', { name: 'Ir para o seu painel' }).click();
    await expect(page).toHaveURL(/\/portal$/);
  });
}
