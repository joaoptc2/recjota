import { DEMO, DEMO_PASSWORD, expect, test, waitForHydration } from './fixtures';
import { E2E_PORT } from './run-env';

/**
 * Domínio do site (ARQUITETURA §33, passo S0): o servidor do e2e sobe com SITE_HOSTS=127.0.0.1
 * (playwright.config.ts) e o APP_URL é http://localhost:<porta>. O mesmo servidor aberto pelo
 * 127.0.0.1 faz o papel de recjota.com.br: só a página inicial e os arquivos dela respondem ali;
 * todo o resto vai (308) para o mesmo caminho no APP_URL, e nenhum cookie é gravado no domínio do
 * site (o cookie de sessão não tem `domain` e ficaria preso a ele).
 */
const SITE = `http://127.0.0.1:${E2E_PORT}`;
const APP = `http://localhost:${E2E_PORT}`;

test.describe('domínio do site (SITE_HOSTS)', () => {
  test('a raiz do domínio do site mostra a página inicial, e "Área do cliente" leva ao login no APP_URL', async ({
    page,
  }) => {
    const response = await page.goto(`${SITE}/`);
    expect(response?.status()).toBe(200);
    await expect(page).toHaveURL(`${SITE}/`);
    await expect(page).toHaveTitle('RecJota | Marketing médico em Recife');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    const clientArea = page.getByRole('link', { name: 'Área do cliente', exact: true });
    await expect(clientArea).toHaveAttribute('href', `${APP}/entrar`);
    await clientArea.click();
    await expect(page).toHaveURL(`${APP}/entrar`);
    await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
  });

  test('qualquer outro endereço no domínio do site termina no mesmo caminho no APP_URL; depois do login, nenhum cookie fica no domínio do site', async ({
    page,
    context,
  }) => {
    await page.goto(`${SITE}/entrar?voltar=%2Fpainel%2Fclientes`);
    await expect(page).toHaveURL(`${APP}/entrar?voltar=%2Fpainel%2Fclientes`);

    const enter = page.getByRole('button', { name: 'Entrar' });
    await waitForHydration(enter);
    await page.getByLabel('E-mail').fill(DEMO.owner.email);
    await page.getByLabel('Senha').fill(DEMO_PASSWORD);
    await enter.click();
    await expect(page).toHaveURL(`${APP}/painel/clientes`);

    // A sessão é do APP_URL; o domínio do site não tem cookie nenhum.
    const appCookies = (await context.cookies(APP)).map((cookie) => cookie.name);
    expect(appCookies.some((name) => name.endsWith('rj_session'))).toBe(true);
    expect(await context.cookies(SITE)).toEqual([]);

    // Logado, quem abre o painel pelo domínio do site chega ao painel no APP_URL.
    await page.goto(`${SITE}/painel`);
    await expect(page).toHaveURL(`${APP}/painel`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await context.cookies(SITE)).toEqual([]);
  });

  test('no domínio do site: 308 sem cache e sem cookie para o APP_URL, /site volta para a raiz, ícone, manifesto e service worker respondem ali', async ({
    page,
  }) => {
    const login = await page.request.get(`${SITE}/entrar?voltar=%2Fpainel`, { maxRedirects: 0 });
    expect(login.status()).toBe(308);
    expect(login.headers().location).toBe(`${APP}/entrar?voltar=%2Fpainel`);
    expect(login.headers()['cache-control']).toBe('no-store');
    expect(login.headers()['set-cookie']).toBeUndefined();
    expect(login.headers()['content-security-policy']).toContain("default-src 'self'");

    // POST (envio de formulário) também vai, com 308 (o navegador repete o envio no APP_URL).
    const post = await page.request.post(`${SITE}/entrar`, {
      maxRedirects: 0,
      form: { email: 'x@exemplo.test' },
    });
    expect(post.status()).toBe(308);
    expect(post.headers().location).toBe(`${APP}/entrar`);

    const canonical = await page.request.get(`${SITE}/site`, { maxRedirects: 0 });
    expect(canonical.status()).toBe(308);
    // Relativo: o navegador fica no domínio em que estava.
    expect(canonical.headers().location).toBe('/');
    expect(canonical.headers()['cache-control']).toBe('no-store');

    for (const path of ['/icons/icon-192.png', '/manifest.webmanifest', '/sw.js', '/robots.txt']) {
      const asset = await page.request.get(`${SITE}${path}`, { maxRedirects: 0 });
      expect(asset.status(), path).toBe(200);
      expect(asset.headers()['set-cookie'], path).toBeUndefined();
    }
  });

  test('envio de mídia (fora do matcher do proxy): no domínio do site o GET também vai com 308 para o APP_URL, como o POST; no domínio do painel, GET responde 405 com Allow: POST (polimento da Fase 2, resto do G13-08)', async ({
    page,
  }) => {
    const query = '?cliente=01K00000000000000000000000';
    const get = await page.request.get(`${SITE}/api/midia/enviar${query}`, { maxRedirects: 0 });
    expect(get.status()).toBe(308);
    expect(get.headers().location).toBe(`${APP}/api/midia/enviar${query}`);
    expect(get.headers()['cache-control']).toBe('no-store');
    expect(get.headers()['set-cookie']).toBeUndefined();

    const panel = await page.request.get(`${APP}/api/midia/enviar${query}`, { maxRedirects: 0 });
    expect(panel.status()).toBe(405);
    expect(panel.headers().allow).toBe('POST');
    expect(panel.headers().location).toBeUndefined();
  });
});
