import { createHash, randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { ulid as newUlid } from 'ulid';
import { magicLink } from './approval-helpers';
import { DEMO, expect, isMobile, login, test, waitForHydration } from './fixtures';
import { planningClient, suffix, withDatabase } from './planning-helpers';

/**
 * Cascas, `<head>` e tema (docs/paridade/telas.md, TELAS-017 a TELAS-044 e revisão):
 * o que o layout raiz põe em toda tela, as medidas da barra lateral, do cabeçalho do
 * celular e da área principal do painel, o item ativo do menu, o "Pular para o
 * conteúdo" e o tema pela classe `dark` (com a preferência gravada vencendo o sistema e
 * com o armazenamento do navegador bloqueado). No celular (390 px) e no desktop.
 */

const THEME_BUTTON = 'Alternar tema claro e escuro';

/** `<html lang>`, viewport e um só `robots` com `noindex, nofollow`. */
async function expectHead(page: Page): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    'content',
    'width=device-width, initial-scale=1, viewport-fit=cover',
  );
  const robots = page.locator('meta[name="robots"]');
  await expect(robots).toHaveCount(1);
  await expect(robots).toHaveAttribute('content', 'noindex, nofollow');
}

/**
 * Luminosidade (0 a 100) de uma cor computada: o Chromium devolve as cores slate do
 * Tailwind 4 (oklch) como `lab(L a b)` e as hex como `rgb(r, g, b)`.
 */
function lightness(color: string): number {
  const lab = /^lab\(([\d.]+)/.exec(color);
  if (lab) {
    return Number(lab[1]);
  }
  const rgb = /^rgba?\((\d+), (\d+), (\d+)/.exec(color);
  if (rgb) {
    const [r, g, b] = rgb.slice(1).map(Number) as [number, number, number];
    return ((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255) * 100;
  }
  throw new Error(`Cor não reconhecida: ${color}`);
}

async function computed(page: Page, selector: string, property: string): Promise<string> {
  return page
    .locator(selector)
    .first()
    .evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);
}

test('raiz e <head>: quem está logado vai da raiz à sua área; lang pt-BR, viewport e noindex no acesso, no painel e no portal; /robots.txt libera tudo (TELAS-001, TELAS-017, TELAS-215, TELAS-390)', async ({
  page,
}) => {
  await page.goto('/entrar');
  await expect(page).toHaveTitle('Entrar — Agência Demo');
  await expectHead(page);

  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/painel$/);
  await expect(page).toHaveTitle('Painel — Agência Demo');
  await expectHead(page);

  await page.context().clearCookies();
  await login(page, DEMO.acmeAdmin.email);
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/portal$/);
  await expectHead(page);

  // As telas públicas com token também (antes só "noindex"; agora o do layout raiz).
  await page.context().clearCookies();
  await page.goto(`/redefinir-senha/${'r'.repeat(64)}?email=ana%40agencia.test`);
  await expect(page).toHaveTitle('Nova senha — Agência Demo');
  await expectHead(page);

  const robotsTxt = await page.request.get('/robots.txt');
  expect(robotsTxt.status()).toBe(200);
  const text = await robotsTxt.text();
  expect(text).toMatch(/^User-Agent: \*\nAllow: \/\n/);
  expect(text).not.toContain('Disallow');
});

test('telas de visitante com a sessão aberta: entrar, esqueci a senha, nova senha e convite (válido ou não) levam à área de quem está logado; o convite continua pendente (TELAS-002)', async ({
  page,
}) => {
  const token = randomBytes(24).toString('hex');
  const email = `convite-${suffix()}@exemplo.test`;
  await withDatabase((db) =>
    db.query(
      `insert into invitations (ulid, token, email, name, type, role, expires_at)
       values ($1, $2, $3, 'Convidada', 'agency', 'criador', now() + interval '7 days')`,
      [newUlid(), createHash('sha256').update(token).digest('hex'), email],
    ),
  );
  for (const [user, home] of [
    [DEMO.gestor, /\/painel$/],
    [DEMO.acmeAdmin, /\/portal$/],
  ] as const) {
    await page.context().clearCookies();
    await login(page, user.email);
    await expect(page).toHaveURL(home);
    for (const path of [
      '/entrar',
      '/esqueci-a-senha',
      `/redefinir-senha/${'x'.repeat(64)}?email=ana%40agencia.test`,
      `/convite/${token}`,
      // Convite que não existe: a sessão vem antes, como o `guest` do Laravel (sem 404).
      `/convite/${'y'.repeat(64)}`,
    ]) {
      const response = await page.goto(path);
      await expect(page, path).toHaveURL(home);
      expect(response?.status(), path).toBe(200);
    }
  }
  const pending = await withDatabase(async (db) => {
    const { rows } = await db.query<{ accepted_at: Date | null; revoked_at: Date | null }>(
      'select accepted_at, revoked_at from invitations where email = $1',
      [email],
    );
    return rows;
  });
  expect(pending).toEqual([{ accepted_at: null, revoked_at: null }]);
});

test('convite inválido aberto com a sessão aberta por um robô que só lê HTML (o Next espera o metadata antes da página): vai para a área de quem está logado, não para o 404 (TELAS-002)', async ({
  page,
}) => {
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  // Para estes User-Agents (`htmlLimitedBots` do Next) o metadata é resolvido antes da página, e
  // o do convite inválido seria 404: o redirecionamento de quem está logado vence assim mesmo.
  for (const userAgent of [
    'Twitterbot/1.0',
    'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
  ]) {
    const response = await page.context().request.get(`/convite/${'y'.repeat(64)}`, {
      headers: { 'user-agent': userAgent },
      maxRedirects: 0,
    });
    expect(response.status(), userAgent).not.toBe(404);
    expect([303, 307, 308], userAgent).toContain(response.status());
    expect(new URL(response.headers().location ?? '', 'http://x').pathname, userAgent).toBe(
      '/painel',
    );
  }
  // Sem sessão, o mesmo robô recebe o 404 do convite inválido.
  await page.context().clearCookies();
  const anonymous = await page.context().request.get(`/convite/${'y'.repeat(64)}`, {
    headers: { 'user-agent': 'Twitterbot/1.0' },
    maxRedirects: 0,
  });
  expect(anonymous.status()).toBe(404);
});

test('casca do painel: barra lateral de 256 px fixa na altura da tela no desktop; no celular, cabeçalho fixo translúcido com a agência, o título, o tema, o "Sair" só com ícone e o "Abrir menu" (TELAS-019, TELAS-020)', async ({
  page,
}) => {
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  const sidebar = page.locator('aside');
  const header = page.locator('[data-shell="agency"] header').first();
  if (isMobile(page)) {
    await expect(sidebar).toBeHidden();
    await expect(header).toBeVisible();
    expect(await computed(page, '[data-shell="agency"] header', 'position')).toBe('sticky');
    expect(await computed(page, '[data-shell="agency"] header', 'top')).toBe('0px');
    expect(await computed(page, '[data-shell="agency"] header', 'backdrop-filter')).toMatch(/blur/);
    // Fundo translúcido (branco a 90%).
    expect(await computed(page, '[data-shell="agency"] header', 'background-color')).toMatch(
      /^(?:rgba\(255, 255, 255, 0\.9\)|color\(srgb 1 1 1 \/ 0\.9\)|oklab\(.* \/ 0\.9\))$/,
    );
    await expect(header.getByText('Agência Demo', { exact: true })).toBeVisible();
    await expect(header.getByText('Painel', { exact: true })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Abrir menu' })).toBeVisible();
    await expect(header.getByRole('button', { name: THEME_BUTTON })).toBeVisible();
    const logout = header.getByRole('button', { name: 'Sair' });
    await expect(logout).toBeVisible();
    // Só o ícone: o nome vem do aria-label, sem texto visível.
    expect((await logout.textContent())?.trim()).toBe('');
    return;
  }
  await expect(header).toBeHidden();
  await expect(sidebar).toBeVisible();
  const box = await sidebar.evaluate((element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return { width: rect.width, height: rect.height, position: style.position, top: style.top };
  });
  expect(box).toEqual({
    width: 256,
    height: page.viewportSize()?.height,
    position: 'sticky',
    top: '0px',
  });
  await expect(sidebar.getByText('Agência Demo', { exact: true })).toBeVisible();
  await expect(sidebar.getByText('Painel da agência', { exact: true })).toBeVisible();
  await expect(sidebar.getByRole('navigation', { name: 'Navegação principal' })).toBeVisible();
  await expect(sidebar.getByTestId('user-name')).toHaveText(DEMO.owner.name);
  await expect(sidebar.getByText('Proprietário', { exact: true })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: THEME_BUTTON })).toBeVisible();
  const logout = sidebar.getByRole('button', { name: 'Sair' });
  await expect(logout).toBeVisible();
  await expect(logout).toHaveText('Sair');
  // Rolar a página não leva a barra junto.
  await page.mouse.wheel(0, 2000);
  expect(await sidebar.evaluate((element) => element.getBoundingClientRect().top)).toBe(0);
});

test('área principal do painel: até 1280 px, margens de 16, 24 e 32 px; o título só visualmente oculto abaixo de 1024 px e o subtítulo (o cliente) também no celular (TELAS-021, TELAS-208)', async ({
  page,
}) => {
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/calendario');
  const main = page.locator('main#conteudo');
  const title = main.getByRole('heading', { level: 1, name: 'Calendário' });
  const subtitle = title.locator('xpath=following-sibling::p[1]');
  for (const [width, padding] of [
    [390, '16px'],
    [640, '24px'],
    [1024, '32px'],
    [1366, '32px'],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() => computed(page, 'main#conteudo', 'padding-left'), { message: `${width}` })
      .toBe(padding);
    expect(await computed(page, 'main#conteudo', 'max-width'), `${width}`).toBe('1280px');
    // O título continua no HTML (leitor de tela); some da vista abaixo de 1024 px, onde o
    // cabeçalho do celular mostra a área.
    const titleWidth = await title.evaluate((element) => element.getBoundingClientRect().width);
    if (width < 1024) {
      expect(titleWidth, `${width}`).toBeLessThanOrEqual(1);
    } else {
      expect(titleWidth, `${width}`).toBeGreaterThan(50);
    }
    // O subtítulo (o cliente escolhido) aparece em todas as larguras (no Laravel, só ≥ 1024).
    await expect(subtitle, `${width}`).toHaveText('Todos os clientes');
    await expect(subtitle, `${width}`).toBeVisible();
  }
  // Com folga ao lado da barra lateral, o conteúdo para nos 1280 px.
  await page.setViewportSize({ width: 1700, height: 900 });
  await expect.poll(async () => (await main.boundingBox())?.width).toBe(1280);
});

test('item ativo do menu: aria-current e destaque em tinta (fundo slate-950 e texto slate-50 no claro, invertido no escuro; identidade RecJota, ARQUITETURA §33); os outros sem destaque (TELAS-034)', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  let nav = page.getByRole('navigation', { name: 'Navegação principal' });
  if (isMobile(page)) {
    // No celular o menu completo (o mesmo componente) abre pelo cabeçalho.
    const open = page.getByRole('button', { name: 'Abrir menu' });
    await waitForHydration(open);
    await open.click();
    nav = page.getByRole('dialog').getByRole('navigation', { name: 'Menu' });
  }
  const active = nav.getByRole('link', { name: 'Painel', exact: true });
  const idle = nav.getByRole('link', { name: 'Clientes', exact: true });
  await expect(active).toHaveAttribute('aria-current', 'page');
  await expect(active).toHaveClass(/(?:^|\s)bg-slate-950(?:\s|$)/);
  await expect(active).toHaveClass(/(?:^|\s)text-slate-50(?:\s|$)/);
  await expect(active).toHaveClass(/dark:bg-slate-50(?:\s|$)/);
  await expect(active).toHaveClass(/dark:text-slate-950(?:\s|$)/);
  await expect(idle).not.toHaveAttribute('aria-current', 'page');
  await expect(idle).not.toHaveClass(/(?:^|\s)bg-slate-950(?:\s|$)/);
  const colors = (link: typeof active) =>
    link.evaluate((element) => {
      const style = getComputedStyle(element);
      return { background: style.backgroundColor, color: style.color };
    });
  // Identidade RecJota (ARQUITETURA §33): INK #0a0a0a (slate-950) de fundo e PAPER #f4efe6
  // (slate-50) no texto. No Laravel era brand-50/brand-700 (TELAS-034).
  expect(await colors(active)).toEqual({
    background: 'rgb(10, 10, 10)',
    color: 'rgb(244, 239, 230)',
  });
  expect((await colors(idle)).background).toBe('rgba(0, 0, 0, 0)');

  // Sem preferência gravada, o tema segue o sistema: no escuro, o destaque se inverte
  // (PAPER de fundo, INK no texto).
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  await expect.poll(async () => (await colors(active)).color).toBe('rgb(10, 10, 10)');
  expect((await colors(active)).background).toBe('rgb(244, 239, 230)');
});

test('"Pular para o conteúdo" no painel e no portal: primeira parada do Tab, aparece ao receber o foco e leva o Tab ao conteúdo (TELAS-018, TELAS-380)', async ({
  page,
}) => {
  for (const user of [DEMO.owner, DEMO.acmeAdmin]) {
    await page.context().clearCookies();
    await login(page, user.email);
    await expect(page).toHaveURL(user === DEMO.owner ? /\/painel$/ : /\/portal$/);
    // Página nova, sem o foco que o login leva ao título: o Tab começa do topo.
    await page.reload();
    const skip = page.getByRole('link', { name: 'Pular para o conteúdo' });
    await expect(skip).toHaveAttribute('href', '#conteudo');
    // O foco no <main> vem do onClick do SkipLink (componente cliente): sem a hidratação, o
    // Enter seguiria a âncora comum.
    await waitForHydration(skip);
    // Só visualmente oculto até receber o foco.
    expect((await skip.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
    await page.keyboard.press('Tab');
    await expect(skip).toBeFocused();
    expect((await skip.boundingBox())?.width ?? 0).toBeGreaterThan(50);
    await page.keyboard.press('Enter');
    // O foco nunca cai no <body>: vai para o próprio conteúdo, e o próximo Tab segue nele.
    const main = page.locator('main#conteudo');
    await expect(main).toBeFocused();
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() => document.activeElement?.closest('main#conteudo') !== null),
    ).toBe(true);
    // O tabindex do salto sai com o foco: um clique numa área vazia do conteúdo não foca o
    // <main> (as telas que devolvem o foco ao aviso quando ele se perdeu continuam valendo).
    await expect(main).not.toHaveAttribute('tabindex');
    await main.click({ position: { x: 2, y: 2 } });
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  }
});

test('tema pela classe, não pela mídia: a preferência gravada vence o sistema no acesso, no link de aprovação, nas páginas de erro e no painel; acesso e link sem o botão de tema (TELAS-043, TELAS-212, TELAS-387)', async ({
  page,
}) => {
  const html = page.locator('html');
  const body = 'body';

  // Sistema escuro, preferência "light": tudo claro (bg-slate-50 no <body>).
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/entrar');
  await page.evaluate(() => localStorage.setItem('recjota:theme', 'light'));
  await page.reload();
  await expect(html).not.toHaveClass(/\bdark\b/);
  // bg-slate-50, o PAPER #f4efe6 da identidade RecJota (L ≈ 94; ARQUITETURA §33).
  expect(lightness(await computed(page, body, 'background-color'))).toBeGreaterThan(90);
  await expect(page.getByRole('button', { name: THEME_BUTTON })).toHaveCount(0);

  // Sistema claro, preferência "dark": tudo escuro (bg-slate-950).
  await page.emulateMedia({ colorScheme: 'light' });
  await page.evaluate(() => localStorage.setItem('recjota:theme', 'dark'));
  await page.reload();
  await expect(html).toHaveClass(/\bdark\b/);
  // bg-slate-950, o INK #0a0a0a (L ≈ 4).
  expect(lightness(await computed(page, body, 'background-color'))).toBeLessThan(10);
  await expect(page.getByRole('button', { name: THEME_BUTTON })).toHaveCount(0);

  // O link mágico (casca da aprovação) também segue a preferência, sem botão.
  const client = await planningClient(`Tema ${suffix()}`, []);
  const token = await magicLink({ clientId: client.id, postId: null });
  await page.goto(`/aprovar/lote/${token}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(html).toHaveClass(/\bdark\b/);
  await expect(page.getByRole('button', { name: THEME_BUTTON })).toHaveCount(0);

  // As páginas de erro seguem a preferência salva (no Laravel, só o sistema).
  const response = await page.goto('/pagina-que-nao-existe');
  expect(response?.status()).toBe(404);
  await expect(html).toHaveClass(/\bdark\b/);
  expect(lightness(await computed(page, body, 'background-color'))).toBeLessThan(10);

  // E o painel.
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await expect(html).toHaveClass(/\bdark\b/);
  expect(await computed(page, 'html', 'color-scheme')).toBe('dark');
});

test('armazenamento do navegador bloqueado: o tema segue o sistema, o botão alterna sem gravar (vale até recarregar) e nada quebra (TELAS-386)', async ({
  page,
}) => {
  // "Bloquear dados do site": todo acesso a localStorage lança, como no Chrome.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('O acesso ao armazenamento foi bloqueado.', 'SecurityError');
      },
    });
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  const html = page.locator('html');
  await page.goto('/entrar');
  await expect(html).toHaveClass(/\bdark\b/);

  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await expect(html).toHaveClass(/\bdark\b/);
  const toggle = page.getByRole('button', { name: THEME_BUTTON }).filter({ visible: true });
  await waitForHydration(toggle);
  await toggle.click();
  await expect(html).not.toHaveClass(/\bdark\b/);
  expect(await computed(page, 'html', 'color-scheme')).toBe('light');
  await toggle.click();
  await expect(html).toHaveClass(/\bdark\b/);
  await toggle.click();
  await expect(html).not.toHaveClass(/\bdark\b/);

  // Nada foi gravado: ao recarregar, volta ao tema do sistema.
  await page.reload();
  await expect(html).toHaveClass(/\bdark\b/);
  // O fixture `browserProblems` falha o teste se houver erro de JavaScript na página.
});

/** Tamanho da letra (px) de cada campo de digitar ou escolher visível em `main`. */
async function fieldFontSizes(page: Page): Promise<Array<{ field: string; size: number }>> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('main input, main select, main textarea')]
      .filter((element) => {
        const type = element instanceof HTMLInputElement ? element.type : '';
        return (
          !['checkbox', 'radio', 'file', 'range', 'color', 'hidden'].includes(type) &&
          element.getClientRects().length > 0
        );
      })
      .map((element) => ({
        field:
          element.getAttribute('aria-label') ??
          (element.id
            ? document.querySelector(`label[for="${CSS.escape(element.id)}"]`)?.textContent
            : null) ??
          element.getAttribute('name') ??
          element.tagName,
        size: Number.parseFloat(getComputedStyle(element).fontSize),
      })),
  );
}

test('celular instalado como app: viewport-fit=cover, barra inferior com a área segura e todo campo com 16 px abaixo de 640 px (sem o zoom do Safari ao focar); a partir de 640 px vale o tamanho da classe (TELAS-389)', async ({
  page,
}) => {
  const client = await planningClient(`Campos ${suffix()}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    'content',
    /viewport-fit=cover/,
  );

  // A barra inferior soma a área segura do iPhone (env() vale 0 no Chromium; a regra é a prova).
  await page.setViewportSize({ width: 390, height: 844 });
  const bottomNav = page.locator('nav.pb-safe');
  await expect(bottomNav).toBeVisible();
  const safeArea = await page.evaluate(() =>
    [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .flatMap((rule) =>
        rule instanceof CSSMediaRule || rule instanceof CSSLayerBlockRule
          ? [...rule.cssRules]
          : [rule],
      )
      .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
      .filter((rule) => rule.selectorText === '.pb-safe')
      .map((rule) => rule.style.getPropertyValue('padding-bottom')),
  );
  expect(safeArea).toContain('env(safe-area-inset-bottom)');

  // Páginas com campos que no Laravel tinham 12 ou 14 px: filtros do calendário, "Mês do PDF"
  // e o papel na lista de usuários.
  const pages = [
    { path: '/painel/calendario', field: 'Filtrar por tipo', desktop: 14 },
    { path: `/painel/relatorios?cliente=${client.ulid}`, field: 'Mês do PDF', desktop: 12 },
    { path: '/painel/configuracoes', field: `Papel de ${DEMO.gestor.name}`, desktop: 12 },
  ];
  for (const { path, field, desktop } of pages) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(path);
    await expect(page.getByLabel(field, { exact: true }).first()).toBeVisible();
    const sizes = await fieldFontSizes(page);
    expect(sizes.length, path).toBeGreaterThan(0);
    expect(
      sizes.filter((entry) => entry.size < 16),
      `${path}: campos abaixo de 16 px no celular`,
    ).toEqual([]);

    await page.setViewportSize({ width: 1366, height: 900 });
    await expect
      .poll(() =>
        page
          .getByLabel(field, { exact: true })
          .first()
          .evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize)),
      )
      .toBe(desktop);
  }

  // A mesma regra vale para qualquer campo, com as classes do link de aprovação emitido.
  const probe = async () =>
    page.evaluate(() => {
      const input = document.createElement('input');
      input.className = 'input mt-1 w-full font-mono text-xs';
      document.querySelector('main')?.append(input);
      const size = Number.parseFloat(getComputedStyle(input).fontSize);
      input.remove();
      return size;
    });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(probe).toBe(16);
  await page.setViewportSize({ width: 1366, height: 900 });
  await expect.poll(probe).toBe(12);
});
