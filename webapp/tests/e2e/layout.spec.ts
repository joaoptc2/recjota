import type { Page } from '@playwright/test';
import { clientUser, connectedAccount, pendingApproval, readyPost } from './approval-helpers';
import { DEMO, expect, isMobile, login, test, waitForHydration } from './fixtures';
import { insertTask, planningClient, suffix, withDatabase } from './planning-helpers';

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
  // `color-scheme` do <html> junto da classe: os controles nativos (rolagem, listas, data,
  // cor, caixas) seguem o tema (TELAS-417).
  const colorScheme = () => html.evaluate((element) => getComputedStyle(element).colorScheme);
  expect(await colorScheme()).toBe('light');
  await toggle.click();
  await expect(html).toHaveClass(/\bdark\b/);
  expect(await colorScheme()).toBe('dark');
  expect(await page.evaluate(() => localStorage.getItem('recjota:theme'))).toBe('dark');

  await page.reload();
  await expect(html).toHaveClass(/\bdark\b/);
  expect(await colorScheme()).toBe('dark');

  await waitForHydration(toggle);
  await toggle.click();
  await expect(html).not.toHaveClass(/\bdark\b/);
  expect(await colorScheme()).toBe('light');
  expect(await page.evaluate(() => localStorage.getItem('recjota:theme'))).toBe('light');
});

test('sem preferência gravada, segue o tema escuro do sistema sem piscar', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/entrar');
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
});

test('página inexistente mostra o 404 em pt-BR, no molde comum ("Erro 404", sem Detalhe) e com a aba "{título} — {agência}" (CLIENTES-108, CLIENTES-110, CLIENTES-166)', async ({
  page,
}) => {
  const response = await page.goto('/pagina-que-nao-existe');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Página não encontrada' })).toBeVisible();
  await expect(page.getByText('O que fazer')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Voltar ao início' })).toHaveAttribute('href', '/');
  // Casca das páginas de erro (TELAS-031): pt-BR, fora dos buscadores, coluna de 720 px.
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  await expect(page.locator('meta[name="robots"][content="noindex, nofollow"]')).toHaveCount(1);
  // O Next acrescenta por conta própria um `noindex` às páginas de erro; nenhuma meta libera
  // indexar nem seguir (o buscador soma as restrições).
  for (const content of await page
    .locator('meta[name="robots"]')
    .evaluateAll((metas) => metas.map((meta) => meta.getAttribute('content') ?? ''))) {
    expect(content).toMatch(/^noindex(, nofollow)?$/);
  }
  // Molde das páginas de erro (CLIENTES-108): cartão role=alert com "Erro 404", sem "Detalhe";
  // a aba "{erro} — {agência}" (CLIENTES-166).
  await expect(page.getByRole('alert').filter({ hasText: 'Erro 404' })).toBeVisible();
  await expect(page.getByText(/Detalhe:/)).toHaveCount(0);
  await expect(page).toHaveTitle('Página não encontrada — Agência Demo');
  const main = page.locator('main#conteudo');
  expect(await main.evaluate((element) => getComputedStyle(element).maxWidth)).toBe('720px');
  expect((await main.boundingBox())?.width ?? 0).toBeLessThanOrEqual(720);
});

test('cabeçalhos de segurança em toda resposta: 404 inexistente, redirecionamento para o login e página avulsa de route handler (CLIENTES-081, CLIENTES-285)', async ({
  page,
  request,
}) => {
  function expectSecurityHeaders(headers: Record<string, string>, what: string) {
    // A CSP do proxy (com nonce novo), não uma própria da rota: o Next não deixa o route
    // handler trocar um cabeçalho que o proxy já gravou (ARQUITETURA §10).
    expect(headers['content-security-policy'], what).toMatch(
      /^default-src 'self';.*script-src 'self' 'nonce-[^']+' 'strict-dynamic'/,
    );
    expect(headers['x-frame-options'], what).toBe('SAMEORIGIN');
    expect(headers['x-content-type-options'], what).toBe('nosniff');
    expect(headers['referrer-policy'], what).toBe('strict-origin-when-cross-origin');
    expect(headers['permissions-policy'], what).toContain('camera=()');
  }

  // URL inexistente (no Laravel, sem rota o grupo web não rodava e o 404 saía sem eles).
  const missing = await request.get(`/rota-que-nao-existe-${Date.now()}`);
  expect(missing.status()).toBe(404);
  expectSecurityHeaders(missing.headers(), '404 de URL inexistente');

  // Redirecionamento de página sem sessão.
  const redirect = await request.get('/painel', { maxRedirects: 0 });
  expect(redirect.status()).toBe(307);
  expect(redirect.headers().location).toContain('/entrar');
  expectSecurityHeaders(redirect.headers(), 'redirecionamento para o login');

  // Página avulsa de route handler: backup que não existe, aberto pelo proprietário.
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  const avulsa = await page.goto('/painel/configuracoes/backups/recjota-20000101-000000.sql.gz');
  expect(avulsa?.status()).toBe(404);
  const headers = avulsa?.headers() ?? {};
  expectSecurityHeaders(headers, 'página avulsa');
  expect(headers['content-security-policy']).not.toContain("default-src 'none'");
  expect(headers['x-robots-tag']).toBe('noindex, nofollow');
  expect(headers['cache-control']).toBe('no-store');
  // A CSP do proxy cobre a página: o estilo embutido vale (sem script nenhum).
  await expect(page.getByRole('heading', { name: 'Backup não encontrado' })).toBeVisible();
  expect(await page.locator('main').evaluate((element) => getComputedStyle(element).maxWidth)).toBe(
    '512px',
  );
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
  // Fonte única (`--spacing-topbar`): o cabeçalho sticky tem a altura do `scroll-padding-top`
  // menos a folga de 0,25rem, também com a letra maior escolhida no navegador (20 px).
  for (const rootFontSize of ['', '20px']) {
    const topbar = await page.evaluate((fontSize) => {
      document.documentElement.style.fontSize = fontSize;
      const root = getComputedStyle(document.documentElement);
      const rem = Number.parseFloat(root.fontSize);
      const header = document.querySelector('header');
      return {
        header: header?.getBoundingClientRect().height ?? 0,
        expected: Number.parseFloat(root.scrollPaddingTop) - 0.25 * rem,
      };
    }, rootFontSize);
    expect
      .soft(topbar.header, `cabeçalho com letra ${rootFontSize || 'padrão'}`)
      .toBeCloseTo(topbar.expected, 1);
  }
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });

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

/** Caixa do elemento e os limites da área livre (abaixo do cabeçalho sticky, acima da barra). */
async function boxAndLimits(
  page: Page,
  selector: string,
): Promise<{ top: number; bottom: number; limitTop: number; limitBottom: number }> {
  return page.evaluate((target) => {
    const element = document.querySelector(target);
    const rect = element?.getBoundingClientRect();
    const nav = document.querySelector('[data-testid="bottom-nav"]')?.getBoundingClientRect();
    const header = document.querySelector('header');
    const sticky = header !== null && getComputedStyle(header).position === 'sticky';
    return {
      top: rect?.top ?? Number.NaN,
      bottom: rect?.bottom ?? Number.NaN,
      limitTop: sticky ? (header?.getBoundingClientRect().bottom ?? 0) : 0,
      limitBottom: nav !== undefined && nav.height > 0 ? nav.top : window.innerHeight,
    };
  }, selector);
}

/**
 * T-02: o navegador rola o `<textarea>` focado só até a linha do cursor aparecer (respeitando
 * o `scroll-padding`), não até a caixa inteira; perto do fim da página o campo "Novo
 * comentário" ficava 55% atrás da barra inferior. As cascas trazem a caixa inteira para a
 * área livre quando o foco não veio de um clique ou toque no próprio campo.
 */
test('celular: o campo de várias linhas focado pelo Tab fica inteiro acima da barra inferior; o toque no campo não rola a página (página do post e portal; T-02)', async ({
  page,
}) => {
  test.skip(!isMobile(page), 'a barra inferior só existe no celular');
  test.setTimeout(120_000);
  const tag = suffix();
  const client = await planningClient(`Campo T02 ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  const account = await connectedAccount(client.id, `campo_t02_${tag}`);
  const post = await readyPost({
    clientId: client.id,
    accountId: account,
    caption: `Post do campo ${tag}`,
    status: 'awaiting_client',
  });
  await pendingApproval(client.id, post.id);

  // Página do post (agência): Tab do topo até "Novo comentário".
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/posts/${post.ulid}`);
  const comment = page.getByLabel('Novo comentário');
  await waitForHydration(comment);
  const toComment = await coveredFocusStops(page, 80, 'Novo comentário');
  expect(toComment.reached, 'o Tab chegou a "Novo comentário"').toBe(true);
  expect(toComment.covered, 'paradas encobertas na página do post').toEqual([]);
  await expect(comment).toBeFocused();
  const commentId = await comment.getAttribute('id');
  const selector = `[id="${commentId}"]`;
  const box = await boxAndLimits(page, selector);
  expect(box.bottom, 'a caixa inteira acima da barra').toBeLessThanOrEqual(box.limitBottom);
  expect(box.top, 'e abaixo do cabeçalho').toBeGreaterThanOrEqual(box.limitTop);

  // Já inteira na tela: o foco de novo não rola a página.
  const scrolled = await page.evaluate(() => window.scrollY);
  await comment.evaluate((field) => {
    (field as HTMLTextAreaElement).blur();
    (field as HTMLTextAreaElement).focus();
  });
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);

  // Clique ou toque na parte visível de um campo meio encoberto: a página fica onde está.
  // O foco chega no `mousedown`; rolar com o botão apertado levaria o cursor para onde o
  // ponteiro ficou ao soltar (outra linha), e a digitação entraria no lugar errado.
  const halfCovered = async (): Promise<{ x: number; y: number; scrollY: number }> => {
    await comment.evaluate((field) => (field as HTMLTextAreaElement).blur());
    await page.evaluate((target) => {
      const field = document.querySelector(target) as HTMLElement;
      const nav = document.querySelector('[data-testid="bottom-nav"]') as HTMLElement;
      const { top } = field.getBoundingClientRect();
      window.scrollBy(0, top - (nav.getBoundingClientRect().top - 40));
    }, selector);
    const partial = await boxAndLimits(page, selector);
    expect(partial.bottom, 'o campo começa meio encoberto').toBeGreaterThan(partial.limitBottom);
    const fieldBox = await comment.boundingBox();
    return {
      x: (fieldBox?.x ?? 0) + 40,
      y: partial.top + 18,
      scrollY: await page.evaluate(() => window.scrollY),
    };
  };
  await comment.fill(`primeira ${tag}\nsegunda ${tag}\nterceira ${tag}`);
  const forMouse = await halfCovered();
  await page.mouse.move(forMouse.x, forMouse.y);
  await page.mouse.down();
  // O botão fica apertado por dois quadros, como num clique de verdade.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await page.mouse.move(forMouse.x + 1, forMouse.y);
  await page.mouse.up();
  await expect(comment).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(forMouse.scrollY);
  await page.keyboard.type('X');
  expect((await comment.inputValue()).split('\n')[0], 'o texto entra na linha clicada').toContain(
    'X',
  );

  const forTouch = await halfCovered();
  await page.touchscreen.tap(forTouch.x, forTouch.y);
  await expect(comment).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(forTouch.scrollY);
  await page.keyboard.type('Y');
  expect((await comment.inputValue()).split('\n')[0], 'o texto entra na linha tocada').toContain(
    'Y',
  );

  // Portal: "Post para revisão" com legenda longa; o campo de comentário no fim.
  const approver = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Aprovadora T02 ${tag}`,
    tag,
  });
  await withDatabase((db) =>
    db.query('update posts set caption = $2 where id = $1', [
      post.id,
      Array.from({ length: 40 }, (_, index) => `Linha ${index + 1} da legenda ${tag}`).join('\n'),
    ]),
  );
  await page.context().clearCookies();
  await login(page, approver.email);
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto(`/portal/posts/${post.ulid}`);
  const portalComment = page.getByLabel('Novo comentário');
  await waitForHydration(portalComment);
  const portal = await coveredFocusStops(page, 40, 'Novo comentário');
  expect(portal.reached, 'o Tab chegou a "Novo comentário" no portal').toBe(true);
  expect(portal.covered, 'paradas encobertas no "Post para revisão"').toEqual([]);
  await expect(portalComment).toBeFocused();
  const portalBox = await boxAndLimits(page, `[id="${await portalComment.getAttribute('id')}"]`);
  expect(portalBox.bottom, 'a caixa inteira acima da barra do portal').toBeLessThanOrEqual(
    portalBox.limitBottom,
  );
});
