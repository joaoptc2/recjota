import { DEMO, expect, isMobile, login, test, waitForHydration } from './fixtures';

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
