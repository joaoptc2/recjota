import type { Page, Route } from '@playwright/test';
import { agencyUser } from './dashboard-helpers';
import {
  DEMO,
  DEMO_PASSWORD,
  expect,
  expectNoServiceWorker,
  isMobile,
  login,
  test,
  waitForHydration,
} from './fixtures';
import { ownerOfTest, withDatabase } from './planning-helpers';

const AGENCY_AREAS = [
  'Painel',
  'Clientes',
  'Calendário',
  'Aprovações',
  'Biblioteca',
  // Pedidos de material (Fase 5, trilha A2): depois da Biblioteca (ESPEC-FASE-5, FA.5).
  'Pedidos',
  'Galerias',
  'Tarefas',
  'Campanhas',
  'Briefings',
  'Comercial',
  'Financeiro',
  'Relatórios',
  'Integrações',
  'Configurações',
];

test('visitante que abre o painel vai para /entrar guardando o destino', async ({ page }) => {
  await page.goto('/painel/clientes');
  await expect(page).toHaveURL(/\/entrar\?voltar=%2Fpainel%2Fclientes$/);
  await expect(page).toHaveTitle('Entrar — Agência Demo');
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
  await expect(
    page.getByText(
      'O acesso é somente por convite. Se você é cliente e recebeu um link de aprovação por e-mail, pode aprovar direto por ele, sem senha.',
    ),
  ).toBeVisible();

  await page.goto('/');
  await expect(page).toHaveURL(/\/entrar$/);
});

test('a URL pretendida sobrevive à tentativa de login com erro: o segundo envio, certo, vai ao destino (AUTH-325)', async ({
  page,
}) => {
  await page.goto('/painel/clientes');
  await expect(page).toHaveURL(/\/entrar\?voltar=%2Fpainel%2Fclientes$/);
  const enter = page.getByRole('button', { name: 'Entrar' });
  await waitForHydration(enter);
  await page.getByLabel('E-mail').fill(DEMO.gestor.email);
  await page.getByLabel('Senha').fill('senha-errada-de-proposito');
  await enter.click();
  await expect(page.getByText('E-mail ou senha incorretos.')).toBeVisible();
  // O destino continua no campo oculto do formulário (no Laravel ficava na sessão).
  await expect(page.locator('input[type="hidden"][name="returnTo"]')).toHaveValue(
    '/painel/clientes',
  );
  await page.getByLabel('Senha').fill(DEMO_PASSWORD);
  await enter.click();
  await expect(page).toHaveURL(/\/painel\/clientes$/);
});

test('registro público não existe: GET e POST /register respondem 404 em pt-BR (AUTH-001, AUTH-233)', async ({
  page,
}) => {
  const response = await page.goto('/register');
  expect(response?.status()).toBe(404);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Página não encontrada' }),
  ).toBeVisible();
  const posted = await page.request.post('/register', {
    form: {
      name: 'Intruso',
      email: `intruso-${Date.now()}@exemplo.test`,
      password: 'senha-longa-123',
      password_confirmation: 'senha-longa-123',
    },
    maxRedirects: 0,
  });
  expect(posted.status()).toBe(404);
});

test('telas de acesso: o foco começa no primeiro campo a preencher, com o autocomplete do navegador, e o rodapé de ajuda sem e-mail de suporte; nada de Manter conectado (AUTH-178, AUTH-179, AUTH-182, AUTH-183)', async ({
  page,
}) => {
  await page.goto('/entrar');
  const email = page.getByLabel('E-mail');
  await waitForHydration(email);
  await expect(email).toBeFocused();
  await expect(email).toHaveAttribute('type', 'email');
  await expect(email).toHaveAttribute('autocomplete', 'username');
  await expect(page.getByLabel('Senha')).toHaveAttribute('autocomplete', 'current-password');
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(page.getByText('Manter conectado')).toHaveCount(0);
  await expect(page.getByText('Gestão de conteúdo e aprovações')).toBeVisible();
  await expect(
    page.getByText('Precisa de ajuda? Fale com a agência que convidou você.'),
  ).toBeVisible();

  await page.goto('/esqueci-a-senha');
  const forgotEmail = page.getByLabel('E-mail');
  await waitForHydration(forgotEmail);
  await expect(forgotEmail).toBeFocused();

  // Na nova senha, o e-mail já vem do link: o foco vai para "Nova senha".
  await page.goto(`/redefinir-senha/${'x'.repeat(64)}?email=owner%40agencia.test`);
  const password = page.getByLabel('Nova senha', { exact: true });
  await waitForHydration(password);
  await expect(password).toBeFocused();
  await expect(password).toHaveAttribute('autocomplete', 'new-password');
  await expect(page.getByLabel('Confirme a nova senha')).toHaveAttribute(
    'autocomplete',
    'new-password',
  );
  await expect(page.getByText('Gestão de conteúdo e aprovações')).toBeVisible();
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

/** Entra pela tela (o "Entrar" só depois de o React ligar o formulário: navegação suave). */
async function enterHydrated(page: Page, email: string): Promise<void> {
  const submit = page.getByRole('button', { name: 'Entrar' });
  await waitForHydration(submit);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Senha').fill(DEMO_PASSWORD);
  await submit.click();
}

function focusIsOnBody(page: Page): Promise<boolean> {
  return page.evaluate(() => document.activeElement === document.body);
}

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
  // Barra inferior do celular: Seu painel, Calendário, Aprovações e Fotos
  // (ESPEC-FASES-2-4 E.1 I2); Pagamentos (só client_admin, Fase 4), Contratos (só
  // client_admin, Fase 3) e Relatórios ficam no menu. No desktop a lateral mostra
  // todos os itens com link.
  await expect(nav.getByRole('link')).toHaveText(
    isMobile(page)
      ? ['Seu painel', 'Calendário', 'Aprovações', 'Fotos']
      : [
          'Seu painel',
          'Calendário',
          'Aprovações',
          'Fotos',
          'Pagamentos',
          'Contratos',
          'Relatórios',
          // Pedidos de material (Fase 5, trilha A2) no lugar do "Solicitações" em breve.
          'Pedidos',
        ],
  );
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

test('criador não vê Integrações nem Configurações e recebe 403 ao abrir pela URL, com os textos do Laravel, sem Detalhe e com a aba "{título} — {agência}" (CLIENTES-109, CLIENTES-166)', async ({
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
  // Os textos do 403 da equipe (ESPEC-FASE-5, P-D19: citam o módulo; o do portal não) e o botão
  // para o início; sem "Detalhe" (AUTH-128).
  const card = page.getByTestId('error-page');
  await expect(card.getByText('Erro 403')).toBeVisible();
  await expect(
    card.getByText(
      'A sua conta não tem permissão para esta ação, este módulo não está liberado para você ou o registro pertence a outro cliente.',
    ),
  ).toBeVisible();
  await expect(
    card.getByText(
      'Se acha que deveria ter acesso, peça a quem cuida da equipe na agência para revisar o seu papel e os seus módulos. Nada foi alterado.',
    ),
  ).toBeVisible();
  await expect(card.getByRole('link', { name: 'Voltar ao início' })).toHaveAttribute('href', '/');
  await expect(page.getByText(/Detalhe:/)).toHaveCount(0);
  await expect(page.getByText(/This action is unauthorized|Forbidden/)).toHaveCount(0);
  // Casca das páginas de erro (CLIENTES-166): papel alert, fora dos buscadores com
  // "noindex, nofollow" (o 403 saía só com o `noindex` que o Next acrescenta), pt-BR e a aba
  // "{erro} — {agência}".
  await expect(page.getByRole('alert').filter({ hasText: 'Erro 403' })).toBeVisible();
  await expect(page.locator('meta[name="robots"][content="noindex, nofollow"]')).toHaveCount(1);
  for (const content of await page
    .locator('meta[name="robots"]')
    .evaluateAll((metas) => metas.map((meta) => meta.getAttribute('content') ?? ''))) {
    expect(content).toMatch(/^noindex(, nofollow)?$/);
  }
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  await expect(page).toHaveTitle('Você não tem acesso a isto — Agência Demo');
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
  // Banco e cookie lidos juntos a cada tentativa: a página dispara outras requisições depois da
  // navegação (RSC, prefetch), e uma leitura única do banco podia ficar para trás da última
  // resposta que regravou os dois (o teste falhava de vez em quando sem defeito nenhum).
  await expect
    .poll(async () => {
      const database = await dbExpires();
      const cookie = Math.floor((await sessionCookie())?.expires ?? 0);
      return {
        renovado: database > Date.now() / 1000 + 29 * 24 * 60 * 60,
        igual: cookie === database,
      };
    })
    .toEqual({ renovado: true, igual: true });
});

/**
 * Segura as Server Actions enviadas para `pathname` (POST com `Next-Action`) até `release()`;
 * conta quantas saíram. O resto passa direto.
 */
async function holdServerActions(
  page: Page,
  pathname: string,
): Promise<{ release: () => void; count: () => number }> {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let sent = 0;
  await expectNoServiceWorker(page);
  await page.route(
    (url) => url.pathname === pathname,
    async (route: Route) => {
      const request = route.request();
      if (request.method() !== 'POST' || request.headers()['next-action'] === undefined) {
        await route.fallback();
        return;
      }
      sent++;
      await held;
      await route.continue();
    },
  );
  return { release: () => release(), count: () => sent };
}

/** O botão de envio enquanto a ação não responde: texto de espera, ocupado, focado e sem 2º envio. */
async function expectPendingSubmit(
  page: Page,
  pending: ReturnType<Page['getByRole']>,
  label: string,
  held: { count: () => number },
): Promise<void> {
  await expect(pending).toHaveText(label);
  await expect(pending).toHaveAttribute('aria-busy', 'true');
  await expect(pending).toHaveAttribute('aria-disabled', 'true');
  await expect(pending).toBeFocused();
  // O clique de novo (duplo clique) não envia outra vez. `force`: o Playwright espera o botão
  // `aria-disabled` ficar disponível antes de clicar; aqui o clique é justamente o recusado.
  await pending.click({ force: true });
  await expect(pending).toBeFocused();
  expect(held.count(), 'um envio só').toBe(1);
  expect(await focusIsOnBody(page)).toBe(false);
}

test.describe('envio segurado ou sem conexão', () => {
  // Sem o service worker: o `page.route` que segura ou derruba a Server Action (ou derruba os
  // scripts da tela) não pode ser contornado por ele; cada teste confere com `expectNoServiceWorker`.
  test.use({ serviceWorkers: 'block' });

  test('depois de entrar, o foco vai ao título da página (painel, destino do ?voltar= e portal), na navegação suave e na página inteira, nunca fica no <body>; outra página aberta antes da do destino não rouba o foco (§15)', async ({
    page,
    context,
    baseURL,
  }) => {
    // Navegação suave para o painel: o "Entrar" some e o foco vai ao título.
    await page.goto('/entrar');
    await enterHydrated(page, DEMO.owner.email);
    await expect(page).toHaveURL(/\/painel$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Painel' })).toBeFocused();
    expect(await focusIsOnBody(page)).toBe(false);
    expect((await context.cookies()).map((cookie) => cookie.name)).not.toContain(
      'rj_focus_after_login',
    );

    // Destino guardado pelo ?voltar=.
    await context.clearCookies();
    await page.goto('/painel/clientes');
    await expect(page).toHaveURL(/\/entrar\?voltar=%2Fpainel%2Fclientes$/);
    await enterHydrated(page, DEMO.owner.email);
    await expect(page).toHaveURL(/\/painel\/clientes$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Clientes' })).toBeFocused();

    // Página inteira: o formulário enviado sem o JavaScript da tela (antes da hidratação), como
    // o envio nativo; a página do portal carrega do zero e o foco vai ao título mesmo assim.
    await context.clearCookies();
    await expectNoServiceWorker(page);
    await page.route('**/_next/static/chunks/**', (route) => route.abort());
    await page.goto('/entrar');
    await page.getByLabel('E-mail').fill(DEMO.acmeAdmin.email);
    await page.getByLabel('Senha').fill(DEMO_PASSWORD);
    await page.unrouteAll({ behavior: 'wait' });
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page).toHaveURL(/\/portal$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Seu painel' })).toBeFocused();

    // Aviso de outra página (o destino não chegou antes de a pessoa abrir outra): só é descartado.
    await context.addCookies([
      { name: 'rj_focus_after_login', value: encodeURIComponent('/portal'), url: baseURL },
    ]);
    await page.goto('/portal/aprovacoes');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect
      .poll(async () => (await context.cookies()).map((cookie) => cookie.name))
      .not.toContain('rj_focus_after_login');
    expect(await focusIsOnBody(page)).toBe(true);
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
    await expectNoServiceWorker(page);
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

  test('enquanto a ação não responde (envio segurado), "Entrar", "Salvar dados da agência" e "Enviar convite" mostram "Entrando…", "Salvando…" e "Enviando…", ocupados e com o foco, e o segundo clique não envia de novo (TELAS-400)', async ({
    page,
  }, testInfo) => {
    // "Entrar", com um owner só deste teste: o convite do fim gasta o limite de 30 convites por
    // hora, que é por pessoa (com o owner do seed, as repetições o esgotavam).
    const owner = await ownerOfTest('telas400');
    await page.goto('/entrar');
    const enter = page.getByRole('button', { name: 'Entrar' });
    await waitForHydration(enter);
    await page.getByLabel('E-mail').fill(owner);
    await page.getByLabel('Senha').fill(DEMO_PASSWORD);
    const login = await holdServerActions(page, '/entrar');
    try {
      await enter.click();
      await expectPendingSubmit(
        page,
        page.getByRole('button', { name: 'Entrando…' }),
        'Entrando…',
        login,
      );
      login.release();
      await expect(page).toHaveURL(/\/painel$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Painel' })).toBeFocused();
    } finally {
      login.release();
      await page.unrouteAll({ behavior: 'wait' });
    }

    // "Salvar dados da agência" (com a cor inválida: nada muda no banco compartilhado).
    await page.goto('/painel/configuracoes');
    const save = page.getByRole('button', { name: 'Salvar dados da agência' });
    await waitForHydration(save);
    // Um e-mail de suporte válido (o do .env do e2e vem vazio): só a cor é recusada.
    await page.getByLabel('E-mail de suporte').fill('suporte@agencia-demo.test');
    await page.getByRole('textbox', { name: 'Cor primária' }).fill('roxo');
    const branding = await holdServerActions(page, '/painel/configuracoes');
    try {
      await save.click();
      await expectPendingSubmit(
        page,
        page.getByRole('button', { name: 'Salvando…' }),
        'Salvando…',
        branding,
      );
      branding.release();
      await expect(
        page.getByText('A cor precisa estar no formato #RRGGBB, por exemplo #0A0A0A.'),
      ).toBeVisible();
      // Recusa com erro de campo: o foco sai do botão para o campo recusado
      // (TELAS-ERRO-DE-CAMPO-SEM-AVISO).
      await expect(page.getByRole('textbox', { name: 'Cor primária' })).toBeFocused();
    } finally {
      branding.release();
      await page.unrouteAll({ behavior: 'wait' });
    }

    // "Enviar convite" (equipe da agência), com um e-mail só deste teste.
    const email = `telas400-${testInfo.project.name}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@agencia.test`;
    const invite = page.getByTestId('invite-form');
    const send = invite.getByRole('button', { name: 'Enviar convite' });
    await waitForHydration(send);
    await invite.getByLabel('E-mail').fill(email);
    const invitation = await holdServerActions(page, '/painel/configuracoes');
    try {
      await send.click();
      await expectPendingSubmit(
        page,
        invite.getByRole('button', { name: 'Enviando…' }),
        'Enviando…',
        invitation,
      );
      invitation.release();
      await expect(
        page.getByText(`Convite enviado para ${email}. O link vale por 7 dias.`),
      ).toBeVisible();
      await expect(send).toBeFocused();
    } finally {
      invitation.release();
      await page.unrouteAll({ behavior: 'wait' });
    }
  });
});
