import type { Page } from '@playwright/test';
import { clientUser, connectedAccount, pendingApproval, readyPost } from './approval-helpers';
import { DEMO, expect, isMobile, login, test, waitForHydration } from './fixtures';
import { insertTask, planningClient, suffix } from './planning-helpers';

test('celular mostra a barra inferior; desktop mostra a barra lateral', async ({ page }) => {
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  const bottom = page.getByTestId('bottom-nav');
  const sidebar = page.getByRole('navigation', { name: 'Navegação principal' });
  if (isMobile(page)) {
    await expect(bottom).toBeVisible();
    await expect(bottom.getByRole('link')).toHaveCount(4);
    await expect(sidebar).toBeHidden();
    await bottom.getByRole('link', { name: 'Calendário' }).click();
    await expect(page).toHaveURL(/\/painel\/calendario$/);
    await expect(bottom.getByRole('link', { name: 'Calendário' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    // O conteúdo não fica escondido atrás da barra.
    const box = await bottom.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThan(40);
  } else {
    await expect(bottom).toBeHidden();
    await expect(sidebar).toBeVisible();
  }
});

test('tema alterna, fica gravado e vale após recarregar', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  const html = page.locator('html');
  await expect(html).not.toHaveClass(/\bdark\b/);

  const toggle = page
    .getByRole('button', { name: 'Alternar tema claro e escuro' })
    .filter({ visible: true });
  // O botão alterna pelo React: clicar antes de hidratar não faz nada.
  await waitForHydration(toggle);
  await toggle.click();
  await expect(html).toHaveClass(/\bdark\b/);
  expect(await page.evaluate(() => localStorage.getItem('recjota:theme'))).toBe('dark');

  await page.reload();
  await expect(html).toHaveClass(/\bdark\b/);

  await waitForHydration(toggle);
  await toggle.click();
  await expect(html).not.toHaveClass(/\bdark\b/);
  expect(await page.evaluate(() => localStorage.getItem('recjota:theme'))).toBe('light');
});

test('sem preferência gravada, segue o tema escuro do sistema sem piscar', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/entrar');
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
});

test('página inexistente mostra o 404 em pt-BR', async ({ page }) => {
  const response = await page.goto('/pagina-que-nao-existe');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Página não encontrada' })).toBeVisible();
  await expect(page.getByText('O que fazer')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Voltar ao início' })).toHaveAttribute('href', '/');
});

test('cabeçalhos de segurança e manifesto do PWA', async ({ page, request }) => {
  const response = await page.goto('/entrar');
  const headers = response?.headers() ?? {};
  expect(headers['content-security-policy']).toMatch(
    /script-src 'self' 'nonce-[^']+' 'strict-dynamic'/,
  );
  expect(headers['x-frame-options']).toBe('SAMEORIGIN');
  expect(headers['x-content-type-options']).toBe('nosniff');

  const manifest = await request.get('/manifest.webmanifest');
  expect(manifest.ok()).toBe(true);
  expect(await manifest.json()).toMatchObject({
    name: 'Agência Demo',
    display: 'standalone',
    start_url: '/',
  });
  expect((await request.get('/icons/icon-512.png')).ok()).toBe(true);

  // O service worker registra sob o CSP (só em produção, que é como o e2e roda).
  const scope = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return registration.scope;
  });
  expect(scope).toMatch(/\/$/);
});

/** Uma parada do Tab que ficou (total ou parcialmente) atrás de uma barra fixa. */
interface CoveredStop {
  stop: number;
  label: string;
  top: number;
  bottom: number;
  limitTop: number;
  limitBottom: number;
}

/**
 * Dá Tab a partir do topo da página e, em cada parada dentro do conteúdo
 * (`main`), confere que o elemento focado está inteiro entre o cabeçalho
 * fixo (sticky) e a barra inferior fixa. Devolve as paradas encobertas e o
 * total de paradas; para quando o foco chega ao elemento `untilLabel` (se
 * dado) ou depois de `maxTabs`.
 */
async function coveredFocusStops(
  page: Page,
  maxTabs: number,
  untilLabel?: string,
): Promise<{ covered: CoveredStop[]; stops: number; reached: boolean }> {
  const covered: CoveredStop[] = [];
  let stops = 0;
  let reached = false;
  for (let stop = 1; stop <= maxTabs; stop += 1) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const element = document.activeElement;
      if (!(element instanceof HTMLElement) || element.closest('main') === null) {
        return null;
      }
      const rect = element.getBoundingClientRect();
      const nav = document.querySelector('[data-testid="bottom-nav"]');
      const navRect = nav?.getBoundingClientRect();
      const navVisible = navRect !== undefined && navRect.height > 0;
      // O cabeçalho da casca é o primeiro <header> da página (antes do <main>); só o do
      // painel é sticky (o do portal rola com a página).
      const header = document.querySelector('header');
      const headerRect = header?.getBoundingClientRect();
      const sticky = header !== null && getComputedStyle(header).position === 'sticky';
      const labels = 'labels' in element ? (element as HTMLInputElement).labels : null;
      const label =
        element.getAttribute('aria-label') ||
        labels?.[0]?.textContent ||
        element.textContent ||
        `${element.tagName}#${element.id}`;
      return {
        label: label.trim().replace(/\s+/g, ' ').slice(0, 60),
        top: rect.top,
        bottom: rect.bottom,
        limitTop: sticky && headerRect !== undefined ? headerRect.bottom : 0,
        limitBottom: navVisible && navRect !== undefined ? navRect.top : window.innerHeight,
      };
    });
    if (info === null) {
      continue;
    }
    stops += 1;
    const fits = info.bottom - info.top <= info.limitBottom - info.limitTop;
    if (fits && (info.bottom > info.limitBottom + 0.5 || info.top < info.limitTop - 0.5)) {
      covered.push({ stop, ...info });
    }
    if (untilLabel !== undefined && info.label.startsWith(untilLabel)) {
      reached = true;
      break;
    }
  }
  return { covered, stops, reached };
}

/**
 * B-25 (WCAG 2.2 2.4.11, foco não encoberto): a 390 px o navegador rolava o
 * controle focado até a borda da janela, e perto do fim da página ele ficava
 * atrás da barra inferior fixa ("Enviar convite", "Mover a tarefa…", os
 * cartões do portal). O `scroll-padding` do `html` (só na faixa em que cada
 * barra existe) deixa o foco acima da barra e abaixo do cabeçalho do painel.
 */
test('celular: o foco pelo Tab nunca fica atrás da barra inferior nem do cabeçalho (painel e portal; B-25)', async ({
  page,
}) => {
  test.skip(!isMobile(page), 'a barra inferior só existe no celular');
  test.setTimeout(150_000);
  const tag = suffix();

  // Página do cliente: o convite fica no fim, logo acima da barra.
  const client = await planningClient(`Foco B25 ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/clientes/${client.ulid}`);
  await waitForHydration(page.getByRole('button', { name: 'Enviar convite' }));
  const clientPage = await coveredFocusStops(page, 150, 'Enviar convite');
  expect(clientPage.reached, 'o Tab chegou a "Enviar convite"').toBe(true);
  expect.soft(clientPage.covered, 'paradas encobertas na página do cliente').toEqual([]);
  // O foco está mesmo no botão, inteiro acima da barra.
  // (Suave: a falha lista as paradas encobertas das três telas de uma vez.)
  const invite = page.getByRole('button', { name: 'Enviar convite' });
  await expect(invite).toBeFocused();
  const [inviteBox, navBox] = await Promise.all([
    invite.boundingBox(),
    page.getByTestId('bottom-nav').boundingBox(),
  ]);
  expect.soft((inviteBox?.y ?? 0) + (inviteBox?.height ?? 0)).toBeLessThanOrEqual(navBox?.y ?? 0);
  // O motivo: o `scroll-padding` do painel no celular (cabeçalho e barra inferior).
  const scrollPadding = await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return { top: style.scrollPaddingTop, bottom: style.scrollPaddingBottom };
  });
  expect.soft(scrollPadding.top).not.toBe('auto');
  expect.soft(scrollPadding.bottom).not.toBe('auto');

  // Quadro de tarefas com muitas tarefas: os botões "Mover a tarefa…" de cada cartão.
  for (let index = 1; index <= 30; index += 1) {
    await insertTask({ clientId: client.id, title: `Tarefa ${index} ${tag}` });
  }
  await page.goto(`/painel/tarefas?cliente=${client.ulid}`);
  await waitForHydration(page.getByRole('button', { name: 'Nova tarefa' }));
  const board = await coveredFocusStops(page, 120);
  expect(board.stops, 'paradas no quadro').toBeGreaterThan(40);
  expect.soft(board.covered, 'paradas encobertas no quadro de tarefas').toEqual([]);
  // Subindo com Shift+Tab, o foco também não fica sob o cabeçalho sticky.
  const coveredUp: string[] = [];
  for (let step = 0; step < 30; step += 1) {
    await page.keyboard.press('Shift+Tab');
    const hidden = await page.evaluate(() => {
      const element = document.activeElement;
      const header = document.querySelector('header');
      if (!(element instanceof HTMLElement) || element.closest('main') === null || !header) {
        return null;
      }
      const top = element.getBoundingClientRect().top;
      const limit = header.getBoundingClientRect().bottom;
      return top < limit - 0.5
        ? `${element.textContent?.trim().slice(0, 40)} (${top} < ${limit})`
        : null;
    });
    if (hidden !== null) {
      coveredUp.push(hidden);
    }
  }
  expect.soft(coveredUp, 'paradas sob o cabeçalho ao subir').toEqual([]);

  // Portal: a lista "Aguardando você" com vários posts, e a barra inferior do portal.
  const portalClient = await planningClient(`Portal B25 ${tag}`, []);
  const account = await connectedAccount(portalClient.id, `foco_b25_${tag}`);
  for (let index = 1; index <= 8; index += 1) {
    const post = await readyPost({
      clientId: portalClient.id,
      accountId: account,
      caption: `Post do portal ${index} ${tag}`,
      status: 'awaiting_client',
    });
    await pendingApproval(portalClient.id, post.id);
  }
  const approver = await clientUser({
    clientId: portalClient.id,
    role: 'client_admin',
    name: `Aprovadora ${tag}`,
    tag,
  });
  await page.context().clearCookies();
  await login(page, approver.email);
  await expect(page).toHaveURL(/\/portal$/);
  for (const path of ['/portal', '/portal/aprovacoes']) {
    await page.goto(path);
    await expect(page.getByText(`Post do portal 1 ${tag}`).first()).toBeVisible();
    const portal = await coveredFocusStops(page, 80);
    expect(portal.stops, `paradas em ${path}`).toBeGreaterThan(5);
    expect.soft(portal.covered, `paradas encobertas em ${path}`).toEqual([]);
  }
  // Entre 640 e 1024 px o portal não tem barra inferior: nada de espaço sobrando ao rolar.
  await page.setViewportSize({ width: 800, height: 844 });
  await expect(page.getByTestId('bottom-nav')).toBeHidden();
  expect(
    await page.evaluate(() => getComputedStyle(document.documentElement).scrollPaddingBottom),
  ).toBe('auto');
});
