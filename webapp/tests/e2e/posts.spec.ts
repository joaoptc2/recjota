import { randomBytes, randomInt } from 'node:crypto';
import type { Locator, Page, Request, TestInfo } from '@playwright/test';
import pg from 'pg';
import sharp from 'sharp';
import { ulid as newUlid } from 'ulid';
import {
  captureAutosaveTimer,
  responseOf,
  runAutosaveTick,
  unrouteQuietly,
} from './composer-helpers';
import { textContrast } from './contrast-helpers';
import { agencyUser } from './dashboard-helpers';
import {
  DEMO,
  E2E_POSTS,
  E2E_USERS,
  expect,
  expectNoServiceWorker,
  isMobile,
  login,
  test,
  waitForHydration,
} from './fixtures';
import { planningClient, suffix } from './planning-helpers';
import { E2E_OWNER_DATABASE_URL } from './run-env';

/**
 * Posts e composer (Fase B, passo C1) no celular (390 px) e no desktop:
 * compor com mídia escolhida na biblioteca (enviada ali mesmo), conjunto de
 * hashtags, data no fuso do cliente, salvar rascunho, salvamento automático
 * com versão nova, página do post com o histórico; criador sem data e sem
 * envio; quem não tem cliente e o usuário do portal não entram. Os dois
 * projetos rodam ao mesmo tempo no mesmo cliente do seed: legenda e imagem
 * levam um sufixo aleatório (nada de unicidade só pela hora).
 */

const ULID = '[0-9A-HJKMNP-TV-Z]{26}';

/**
 * Datas relativas ao ano corrente (a lista de bloqueios compara a data do
 * post com o relógio do navegador): uma data fixa no futuro faria o teste
 * quebrar sozinho no dia em que ela passasse (lição 5). Congelar o `Date` do
 * navegador (`page.clock`) não serve aqui: o `Date` falso devolve um `Date`
 * nativo no construtor, e o `TZDate` (subclasse de `Date`) perde o fuso —
 * a conversão "local e UTC" do composer mostrava o horário local como UTC.
 * São Paulo não tem horário de verão desde 2019: 18:00 local = 21:00 UTC.
 */
const YEAR_NOW = new Date().getUTCFullYear();
const FUTURE_YEAR = YEAR_NOW + 5;
const FUTURE_LOCAL = `${FUTURE_YEAR}-03-15T18:00`;
const FUTURE_HINT = `15/03/${FUTURE_YEAR} 18:00 (horário de Brasília) — 15/03/${FUTURE_YEAR} 21:00 UTC`;
const PAST_LOCAL = `${YEAR_NOW - 1}-05-31T10:00`;

function stamp(testInfo: TestInfo): string {
  return [testInfo.project.name, Date.now().toString(36), randomBytes(3).toString('hex')].join('-');
}

/** PNG de conteúdo único (cor e largura sorteadas), {400–599}×500: proporção aceita no feed. */
async function uniquePng(): Promise<Buffer> {
  const seed = randomInt(0, 2 ** 31);
  return sharp({
    create: {
      width: 400 + (seed % 200),
      height: 500,
      channels: 3,
      background: { r: seed & 0xff, g: (seed >> 8) & 0xff, b: (seed >> 16) & 0xff },
    },
  })
    .png()
    .toBuffer();
}

/** A página não ganhou rolagem lateral (texto do usuário quebra em vez de alargar a tela). */
async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.documentElement;
        return root.scrollWidth - root.clientWidth;
      }),
    )
    .toBe(0);
}

/**
 * Abre o composer e espera a hidratação. A navegação tem prazo próprio (o `navigationTimeout`
 * do projeto é 0): uma página que não carrega falha nesta linha, e não no prazo do teste inteiro.
 */
async function openComposer(page: Page, path = '/painel/posts/novo'): Promise<void> {
  await page.goto(path, { timeout: 30_000 });
  await waitForHydration(page.getByLabel('Legenda'));
}

/**
 * Inteiro na tela, e não escondido atrás da barra inferior do celular: o
 * `toBeInViewport` sozinho não sabe da barra fixa.
 */
async function expectOnScreen(page: Page, locator: Locator): Promise<void> {
  await expect(locator).toBeInViewport({ ratio: 1 });
  const nav = page.getByTestId('bottom-nav');
  if (await nav.isVisible()) {
    const [box, navBox] = await Promise.all([locator.boundingBox(), nav.boundingBox()]);
    expect(box, 'caixa do elemento').not.toBeNull();
    expect(navBox, 'caixa da barra inferior').not.toBeNull();
    if (box !== null && navBox !== null) {
      expect(box.y + box.height, 'o elemento termina acima da barra inferior').toBeLessThanOrEqual(
        navBox.y + 1,
      );
    }
  }
}

/** Linhas que o texto do elemento ocupa (quebra no meio da palavra = mais de uma). */
async function lineCount(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
  });
}

/**
 * Prepara no banco do e2e um estado que a tela não produz sozinha (ex.: a
 * mídia excluída da biblioteca por outra pessoa com o composer aberto: pela
 * biblioteca, a exclusão de mídia em uso é recusada).
 */
async function withDatabase<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: E2E_OWNER_DATABASE_URL });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/**
 * Põe o foco no elemento e conta quantas vezes ele o perde nos 10 quadros
 * seguintes (um efeito que roda a cada renderização e move o foco o roubaria
 * em todo quadro).
 */
async function focusStolenFrom(locator: Locator): Promise<number> {
  return locator.evaluate(
    (element: HTMLElement) =>
      new Promise<number>((resolve) => {
        let lost = 0;
        const onBlur = () => {
          lost++;
          element.focus();
        };
        element.addEventListener('blur', onBlur);
        element.focus();
        let frames = 0;
        const tick = () => {
          frames++;
          if (frames >= 10) {
            element.removeEventListener('blur', onBlur);
            resolve(lost);
          } else {
            requestAnimationFrame(tick);
          }
        };
        requestAnimationFrame(tick);
      }),
  );
}

/**
 * Conta os envios de formulário da página (evento `submit`, na captura). O
 * "Salvar rascunho" do composer é um envio de formulário; o salvamento
 * automático, não. O envio implícito do Enter, ou o Espaço num botão que
 * recebeu o foco sem a pessoa saber, dispara o evento na própria tecla:
 * lido logo depois dela, sem espera e sem depender do salvamento automático.
 */
async function countFormSubmits(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const target = window as unknown as { __formSubmits: number };
    target.__formSubmits = 0;
    document.addEventListener(
      'submit',
      () => {
        target.__formSubmits++;
      },
      true,
    );
  });
  return () => page.evaluate(() => (window as unknown as { __formSubmits: number }).__formSubmits);
}

/** Espera `count` quadros de animação (o retorno do salvamento age num `requestAnimationFrame`). */
async function animationFrames(page: Page, count: number): Promise<void> {
  await page.evaluate(
    (total) =>
      new Promise<void>((resolve) => {
        let left = total;
        const tick = () => {
          left--;
          if (left <= 0) {
            resolve();
          } else {
            requestAnimationFrame(tick);
          }
        };
        requestAnimationFrame(tick);
      }),
    count,
  );
}

/** Server Actions enviadas pela página (POST com o cabeçalho `Next-Action`). */
function recordServerActions(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.headers()['next-action'] !== undefined) {
      calls.push(request.url());
    }
  });
  return calls;
}

/** Versão gravada e quantas versões o post tem no banco do e2e. */
async function storedVersions(editUrl: string): Promise<{ current: number; versions: number }> {
  const ulid = new URL(editUrl).pathname.split('/')[3];
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ current: number; versions: string }>(
      `select p.current_version as current,
              (select count(*) from post_versions v where v.post_id = p.id) as versions
       from posts p where p.ulid = $1`,
      [ulid],
    );
    return { current: Number(rows[0]?.current), versions: Number(rows[0]?.versions) };
  });
}

test('compor post com mídia da biblioteca, salvar, salvamento automático com versão nova e página do post', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const mark = stamp(testInfo);
  // Palavra longa sem espaço: a legenda e o preview não podem alargar a tela a 390 px.
  const longWord = `semespaco${'x'.repeat(160)}${mark.replaceAll('-', '')}`;
  const caption = `Novidade da semana ${mark} ${longWord} @acme`;
  const filename = `foto-do-post-com-um-nome-bem-comprido-para-quebrar-${mark}.png`;

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openComposer(page);
  await expect(page.getByRole('heading', { name: 'Novo post' })).toBeVisible();
  // Gestor com dois clientes: o seletor com o rótulo e a nota; o primeiro por nome.
  await expect(page.getByLabel('Cliente')).toHaveValue(/.+/);
  await expect(page.getByText('Trocar o cliente recomeça o rascunho')).toBeVisible();
  await expect(page.getByText(E2E_POSTS.client).first()).toBeVisible();
  // Sem mídia: a lista diz o que falta, e o envio fica indisponível (focável) até ela esvaziar.
  const blockers = page.getByTestId('blocking-issues');
  await expect(blockers).toContainText('Resolva antes de enviar para aprovação');
  await expect(blockers).toContainText(
    'Adicione ao menos uma mídia: o Instagram não publica post só com texto.',
  );
  await expect(page.getByTestId('send-for-approval')).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('send-note')).toContainText(
    'O envio para aprovação fica liberado quando a lista',
  );
  // A primeira conta conectada vem marcada; o preview usa o usuário sem "@".
  await expect(page.getByLabel('Conta', { exact: true })).toHaveValue(new RegExp(`^${ULID}$`));
  await expect(page.getByTestId('instagram-preview')).toContainText(E2E_POSTS.account);

  // Biblioteca em modo seleção: o arquivo enviado ali entra já escolhido.
  await page.getByRole('button', { name: 'Escolher da biblioteca' }).click();
  const picker = page.getByTestId('media-picker');
  await expect(picker).toBeVisible();
  await picker
    .locator('input[type="file"]')
    .setInputFiles({ name: filename, mimeType: 'image/png', buffer: await uniquePng() });
  await expect(page.getByTestId('selected-media')).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByTestId('media-count')).toHaveText('1/1');
  await expect(picker.getByRole('button', { name: new RegExp(filename) })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // Imagem no feed aceita 1: a segunda mídia (enviada aqui também) é recusada no campo.
  await picker.locator('input[type="file"]').setInputFiles({
    name: `segunda-${mark}.png`,
    mimeType: 'image/png',
    buffer: await uniquePng(),
  });
  await expect(page.getByTestId('media-error')).toHaveText(
    'Imagem no feed aceita no máximo 1 itens. Remova um antes de adicionar outro.',
    { timeout: 20_000 },
  );
  await expect(page.getByTestId('selected-media')).toHaveCount(1);
  await page.getByRole('button', { name: 'Fechar biblioteca' }).click();

  // Legenda, contadores, conjunto de hashtags e o corte do feed.
  await page.getByLabel('Legenda').fill(caption);
  await page.getByRole('button', { name: `+ ${E2E_POSTS.hashtagSet.name}` }).click();
  await expect(page.getByLabel('Legenda')).toHaveValue(
    `${caption}\n\n${E2E_POSTS.hashtagSet.hashtags}`,
  );
  const counters = page.getByTestId('caption-counters');
  await expect(counters).toContainText('3/30 hashtags');
  await expect(counters).toContainText('1/50 menções');
  await expect(counters).toContainText('corta em 125 caracteres no feed');
  await expect(page.getByTestId('instagram-preview')).toContainText('… mais');

  // Data no fuso do cliente, com o texto local e UTC lado a lado (datas relativas ao ano corrente).
  await page.getByLabel('Agendar para').fill(PAST_LOCAL);
  await expect(blockers).toContainText('A data de agendamento já passou.');
  await page.getByLabel('Agendar para').fill(FUTURE_LOCAL);
  await expect(page.getByTestId('schedule-hint')).toHaveText(FUTURE_HINT);
  await expect(page.getByTestId('best-hours')).toContainText('Melhores horários: indisponível');
  await expect(blockers).toBeHidden();

  // Publicar também na outra conta: o irmão nasce no "Salvar rascunho".
  await page.getByRole('checkbox', { name: `@${E2E_POSTS.extraAccount}` }).check();
  await expectNoHorizontalOverflow(page);

  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  // O aviso chega pela URL (?aviso=rascunho-salvo-irmaos) e sai dela depois de mostrado
  // (conferido no teste "salvar na edição").
  await expect(page).toHaveURL(new RegExp(`/painel/posts/${ULID}/editar`));
  await expect(page.getByTestId('page-success')).toContainText('Rascunho salvo.');
  await expect(page.getByTestId('page-success')).toContainText('Publicar também em');
  const status = page.getByTestId('composer-status');
  await expect(status).toContainText('Rascunho');
  await expect(status).toContainText('versão 1');
  await waitForHydration(page.getByLabel('Legenda'));
  await expect(page.getByLabel('Legenda')).toHaveValue(
    `${caption}\n\n${E2E_POSTS.hashtagSet.hashtags}`,
  );
  await expect(page.getByLabel('Agendar para')).toHaveValue(FUTURE_LOCAL);
  await expect(page.getByTestId('selected-media')).toHaveCount(1);
  // Post já existe: "Publicar também em" não aparece mais.
  await expect(page.getByRole('group', { name: 'Publicar também em' })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  const postUrl = page.url().replace(/\/editar(\?.*)?$/, '');

  // Salvamento automático: mudou a legenda, em até 20 s grava a versão 2.
  await page.getByLabel('Legenda').fill(`${caption} (revisada)`);
  await expect(page.getByTestId('autosave-status')).toContainText('salvo automaticamente às', {
    timeout: 35_000,
  });
  await expect(status).toContainText('versão 2');

  // Página do post: o conteúdo, a data no fuso com UTC e o histórico de versões.
  await page.getByRole('link', { name: 'Post', exact: true }).click();
  await expect(page).toHaveURL(postUrl);
  await expect(page.getByRole('heading', { name: 'Post', exact: true })).toBeVisible();
  await expect(page.getByTestId('post-status')).toContainText('versão 2');
  await expect(page.getByTestId('post-caption')).toContainText('(revisada)');
  await expect(page.getByTestId('post-schedule')).toHaveText(FUTURE_HINT);
  const versions = page.getByTestId('post-versions');
  await expect(versions).toContainText('versão 2');
  await expect(versions).toContainText('Conteúdo alterado');
  await expect(versions).toContainText('Rascunho criado');
  // O resumo não quebra no meio da palavra ("Rascunh|o criado" a 390 px): autor e data
  // vão na linha de baixo.
  for (const summary of ['Rascunho criado', 'Conteúdo alterado']) {
    await expect
      .poll(() => lineCount(versions.getByText(summary, { exact: true })), { message: summary })
      .toBe(1);
  }
  await expect(page.getByText(`@${E2E_POSTS.account}`)).toBeVisible();
  await expectNoHorizontalOverflow(page);

  // O post e o irmão aparecem nos últimos posts do cliente.
  await page.getByRole('link', { name: E2E_POSTS.client }).first().click();
  await expect(page.getByTestId('recent-posts').getByText(mark).first()).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test('criador: rascunho sem data e sem envio, salvamento automático do post novo troca o endereço', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const mark = stamp(testInfo);
  await login(page, DEMO.criador.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openComposer(page);
  // Sem posts.schedule: a data é só leitura e a tela diz por quê.
  await expect(page.getByLabel('Agendar para')).toHaveAttribute('readonly', '');
  await expect(page.getByText('Seu papel não define a data de publicação')).toBeVisible();
  await expect(page.getByText('Seu papel não envia posts para aprovação')).toBeVisible();

  // Composer vazio não salva; com legenda, o salvamento automático cria o rascunho.
  await page.getByLabel('Legenda').fill(`Rascunho da criadora ${mark}`);
  await expect(page.getByTestId('autosave-status')).toContainText('salvo automaticamente às', {
    timeout: 35_000,
  });
  await expect(page).toHaveURL(new RegExp(`/painel/posts/${ULID}/editar$`));
  await expect(page.getByTestId('composer-status')).toContainText('versão 1');
  // Recarregar abre a edição do mesmo post, não um composer novo.
  await page.reload();
  await waitForHydration(page.getByLabel('Legenda'));
  await expect(page.getByLabel('Legenda')).toHaveValue(`Rascunho da criadora ${mark}`);
  await expect(page.getByRole('heading', { name: 'Editar post' })).toBeVisible();
  const editUrl = page.url();

  // Corpo acima de 1 MB (maxLength removido): o envio não sai e o formulário explica.
  await page.getByLabel('Legenda').evaluate((element: HTMLTextAreaElement) => {
    element.removeAttribute('maxlength');
    element.value = 'b'.repeat(1_100_000);
  });
  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(page.getByTestId('form-error')).toContainText('O formulário ficou grande demais');
  await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
  await expect(page).toHaveURL(editUrl);

  // Quem não alcança o cliente recebe 403; sem cliente, "Novo post" volta para Clientes.
  await page.context().clearCookies();
  await login(page, E2E_USERS.noClient.email);
  await expect(page).toHaveURL(/\/painel$/);
  const response = await page.goto(editUrl);
  expect(response?.status()).toBe(403);
  await page.goto('/painel/posts/novo');
  await expect(page).toHaveURL(/\/painel\/clientes\?erro=sem-cliente-posts$/);
  await expect(
    page.getByText('Você precisa de ao menos um cliente atribuído para criar posts.'),
  ).toBeVisible();
});

test('cliente sem conta do Instagram: o composer diz o próximo passo real — o gestor tem o link para a página do cliente, o criador sabe a quem pedir —, sem alargar a tela', async ({
  page,
}) => {
  const client = await planningClient(`Cliente sem conta ${suffix()}`);
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openComposer(page, `/painel/posts/novo?cliente=${client.ulid}`);
  const hint = page.getByTestId('composer-no-account');
  await expect(hint).toHaveText(
    'Este cliente ainda não tem conta do Instagram conectada. Salve o rascunho agora e conecte uma na página do cliente antes de agendar.',
  );
  await expect(hint).not.toContainText('sistema atual');
  const link = hint.getByRole('link', { name: 'página do cliente' });
  await expect(link).toHaveAttribute('href', `/painel/clientes/${client.ulid}`);
  expect(await textContrast(hint)).toBeGreaterThanOrEqual(4.5);
  expect(await textContrast(link)).toBeGreaterThanOrEqual(4.5);
  await expectNoHorizontalOverflow(page);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/painel/clientes/${client.ulid}$`));
  await expect(page.getByRole('region', { name: 'Contas conectadas' })).toBeVisible();

  await page.context().clearCookies();
  await login(page, DEMO.criador.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openComposer(page, `/painel/posts/novo?cliente=${client.ulid}`);
  await expect(page.getByTestId('composer-no-account')).toHaveText(
    'Este cliente ainda não tem conta do Instagram conectada. Salve o rascunho agora e peça a quem gerencia as integrações da agência para conectar uma na página do cliente antes de agendar.',
  );
  await expect(page.getByTestId('composer-no-account').getByRole('link')).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

test('usuário do portal não entra no composer nem na página do post do painel', async ({
  page,
}) => {
  await login(page, DEMO.acmeAdmin.email);
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto('/painel/posts/novo');
  await expect(page).toHaveURL(/\/portal$/);
  if (isMobile(page)) {
    await expectNoHorizontalOverflow(page);
  }
});

/** Gestor cria um rascunho pelo "Salvar rascunho" e fica na edição; devolve o endereço da edição. */
async function createDraft(page: Page, caption: string): Promise<string> {
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openComposer(page);
  // Prazos explícitos: o `actionTimeout` do projeto é 0, e uma ação presa só cairia no prazo do
  // teste inteiro, sem apontar a linha.
  await page.getByLabel('Legenda').fill(caption, { timeout: 15_000 });
  const save = page.getByRole('button', { name: 'Salvar rascunho' });
  await save.scrollIntoViewIfNeeded({ timeout: 15_000 });
  await save.click({ timeout: 15_000 });
  await expect(page).toHaveURL(new RegExp(`/painel/posts/${ULID}/editar`));
  // Post novo: a edição abre no topo, com o aviso à vista. O botão que tinha o foco ficou na
  // página anterior: o aviso que chega pela URL recebe o foco, em vez do <body> (B-22).
  await expect(page.getByTestId('page-success')).toHaveText('Rascunho salvo.');
  await expectOnScreen(page, page.getByTestId('page-success'));
  await expect(page.getByTestId('page-feedback')).toBeFocused();
  return page.url().replace(/\?.*$/, '');
}

test('salvar na edição: "Rascunho salvo." aparece junto do botão, com o foco de volta nele, uma vez só e sem voltar ao recarregar', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const mark = stamp(testInfo);
  await createDraft(page, `Salvar na edição ${mark}`);

  await waitForHydration(page.getByLabel('Legenda'));
  await page.getByLabel('Legenda').fill(`Salvar na edição ${mark} (revisada)`);
  const save = page.getByRole('button', { name: 'Salvar rascunho' });
  await save.scrollIntoViewIfNeeded();
  await save.click();
  await expect(page.getByTestId('composer-status')).toContainText('versão 2');
  // À vista de quem clicou (lá no fim do composer), no celular e no desktop.
  const saved = page.getByText('Rascunho salvo.', { exact: true });
  await expectOnScreen(page, saved.last());
  await expect(save).toBeFocused();
  // Um aviso só: o que veio pela URL do primeiro salvamento saiu do topo...
  await expect(saved).toHaveCount(1);
  await expectNoHorizontalOverflow(page);
  // ...e do endereço: recarregar não repete o aviso.
  await expect(page).toHaveURL(new RegExp(`/painel/posts/${ULID}/editar$`));
  await page.reload();
  await waitForHydration(page.getByLabel('Legenda'));
  await expect(page.getByLabel('Legenda')).toHaveValue(`Salvar na edição ${mark} (revisada)`);
  await expect(page.getByText('Rascunho salvo.', { exact: true })).toHaveCount(0);
});

test('edição simultânea: o "Salvar rascunho" da aba desatualizada é recusado (409) com a explicação à vista, e o salvamento automático para', async ({
  page,
  context,
}, testInfo) => {
  test.setTimeout(90_000);
  const mark = stamp(testInfo);
  const editUrl = await createDraft(page, `Edição simultânea ${mark}`);

  // A mesma edição aberta numa segunda aba (versão 1 na tela).
  const other = await context.newPage();
  await openComposer(other, editUrl);
  await expect(other.getByTestId('composer-status')).toContainText('versão 1');

  // Aba 1 grava a versão 2.
  await waitForHydration(page.getByLabel('Legenda'));
  await page.getByLabel('Legenda').fill(`Edição simultânea ${mark} (aba 1)`);
  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(page.getByTestId('composer-status')).toContainText('versão 2');

  // Aba 2, ainda na versão 1, salva sem mexer em nada (o salvamento automático não
  // corre: nada mudou) → 409 com a explicação junto do botão, à vista de quem clicou.
  const otherSave = other.getByRole('button', { name: 'Salvar rascunho' });
  await otherSave.scrollIntoViewIfNeeded();
  await otherSave.click();
  const conflict = other.getByText(/Este post mudou depois que esta tela abriu/);
  await expect(conflict).toContainText('agora está na versão 2');
  await expectOnScreen(other, conflict.last());
  await expect(conflict).toHaveCount(1);
  // Nada sobrescrito; o salvamento automático para, e o botão desabilitado diz por quê.
  await expect(otherSave).toBeDisabled();
  await expect(other.getByTestId('autosave-status')).toContainText('Salvamento automático parado');
  await expect(other.getByTestId('save-feedback')).toBeFocused();
  await expect(otherSave).toHaveAttribute('aria-describedby', 'post-save-feedback');
  await expectNoHorizontalOverflow(other);
  await other.close();
  await page.reload();
  await waitForHydration(page.getByLabel('Legenda'));
  await expect(page.getByLabel('Legenda')).toHaveValue(`Edição simultânea ${mark} (aba 1)`);
});

test('troca só de campanha em outra aba (sem versão nova): a aba antiga recebe 409 em vez de devolver a campanha anterior, e a aba que trocou segue salvando com o token da resposta (B-06)', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Campanhas do composer ${tag}`);
  const { ulid, first, second } = await withDatabase(async (db) => {
    const campaign = async (name: string) => {
      const { rows } = await db.query<{ id: string; ulid: string }>(
        'insert into campaigns (ulid, client_id, name) values ($1, $2, $3) returning id, ulid',
        [newUlid(), client.id, name],
      );
      return { id: Number(rows[0]?.id), ulid: String(rows[0]?.ulid), name };
    };
    const c1 = await campaign(`Campanha de março ${tag}`);
    const c2 = await campaign(`Campanha de abril ${tag}`);
    const postUlid = newUlid();
    await db.query(
      `insert into posts (ulid, client_id, type, caption, status, approval_status, campaign_id)
       values ($1, $2, 'feed_image', $3, 'draft', 'pending', $4)`,
      [postUlid, client.id, `Post com campanha ${tag}`, c1.id],
    );
    return { ulid: postUlid, first: c1, second: c2 };
  });
  const editUrl = `/painel/posts/${ulid}/editar`;

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openComposer(page, editUrl);
  const other = await context.newPage();
  await openComposer(other, editUrl);
  await expect(other.getByTestId('composer-status')).toContainText('versão 1');
  await expect(other.getByLabel('Campanha', { exact: true })).toHaveValue(first.ulid);

  // Aba 1 troca só a campanha: grava sem criar versão (continua "versão 1").
  await waitForHydration(page.getByLabel('Campanha', { exact: true }));
  await page.getByLabel('Campanha', { exact: true }).selectOption(second.ulid);
  const save = page.getByRole('button', { name: 'Salvar rascunho' });
  await save.scrollIntoViewIfNeeded();
  await save.click();
  await expect(page.getByTestId('save-feedback')).toHaveText('Rascunho salvo.');
  await expect(page.getByTestId('composer-status')).toContainText('versão 1');

  // Aba 2, com a mesma versão na tela, corrige a legenda: 409, a campanha nova fica.
  await waitForHydration(other.getByLabel('Legenda'));
  await other.getByLabel('Legenda').fill(`Post com campanha ${tag} (aba 2)`);
  const otherSave = other.getByRole('button', { name: 'Salvar rascunho' });
  await otherSave.scrollIntoViewIfNeeded();
  await otherSave.click();
  const conflict = other.getByTestId('save-feedback');
  await expect(conflict).toContainText('Este post mudou depois que esta tela abriu');
  await expect(conflict).toContainText('agora está na versão 1, com a situação "Rascunho"');
  await expectOnScreen(other, conflict);
  await expect(other.getByTestId('autosave-status')).toContainText('Salvamento automático parado');
  await expectNoHorizontalOverflow(other);
  await other.close();

  // Aba 1 continua: o salvamento seguinte sai com o token que a resposta devolveu.
  await page.getByLabel('Legenda').fill(`Post com campanha ${tag} (aba 1)`);
  await save.scrollIntoViewIfNeeded();
  await save.click();
  await expect(page.getByTestId('composer-status')).toContainText('versão 2');
  await expect(page.getByTestId('save-feedback')).toHaveText('Rascunho salvo.');
  const stored = await withDatabase(async (db) => {
    const { rows } = await db.query<{ campaign_id: string; caption: string }>(
      'select campaign_id, caption from posts where ulid = $1',
      [ulid],
    );
    return rows[0];
  });
  expect(Number(stored?.campaign_id)).toBe(second.id);
  expect(stored?.caption).toBe(`Post com campanha ${tag} (aba 1)`);
});

test('"Salvar rascunho" no mesmo instante em que o salvamento automático dispara: espera a resposta dele e grava sem o falso 409', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const mark = stamp(testInfo);
  const caption = `Corrida ${mark}`;
  await captureAutosaveTimer(page);
  const editUrl = await createDraft(page, caption);
  await openComposer(page, editUrl);
  const status = page.getByTestId('composer-status');
  await expect(status).toContainText('versão 1');
  const actions = recordServerActions(page);

  // O temporizador dispara e, na mesma tarefa do navegador (antes de a tela mudar), a pessoa
  // clica em "Salvar rascunho": os dois levavam a versão 1, e o segundo recebia 409.
  await page.getByLabel('Legenda').fill(`${caption} (mudou)`);
  await page.evaluate(() => {
    const ticks = (window as unknown as { __autosaveTicks: Array<() => void> }).__autosaveTicks;
    ticks[ticks.length - 1]?.();
    const save = Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Salvar rascunho',
    );
    save?.click();
  });

  await expect(page.getByTestId('save-success')).toHaveText('Rascunho salvo.');
  await expect(page.getByTestId('form-error')).toHaveCount(0);
  await expect(page.getByTestId('autosave-blocked')).toHaveCount(0);
  await expect(page.getByTestId('autosave-status')).not.toContainText('parado');
  await expect(status).toContainText('versão 2');
  // Uma gravação de conteúdo (a versão 2, do salvamento automático); o "Salvar rascunho" saiu
  // depois dele, com a versão 2, e não tinha o que mudar.
  expect(await storedVersions(editUrl)).toEqual({ current: 2, versions: 2 });
  expect(actions, 'o salvamento automático e, depois dele, o "Salvar rascunho"').toHaveLength(2);
  await expect(page.getByRole('button', { name: 'Salvar rascunho' })).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );
});

test('Enter em "Publicar também em" e em "Agendar para" não envia o composer: o "Salvar rascunho" sai só do botão', async ({
  page,
}) => {
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openComposer(page);
  const formSubmits = await countFormSubmits(page);

  // Caixa de "Publicar também em": o Espaço marca, o Enter não faz nada (antes criava o
  // post e o irmão na hora, embora a nota diga que eles nascem no "Salvar rascunho").
  const extra = page.getByRole('checkbox', { name: `@${E2E_POSTS.extraAccount}` });
  await waitForHydration(extra);
  await extra.focus();
  await extra.press('Space');
  await expect(extra).toBeChecked();
  await extra.press('Enter');
  expect(await formSubmits(), 'Enter na caixa de "Publicar também em"').toBe(0);
  await expect(extra).toBeFocused();

  // "Agendar para": o Enter depois de digitar a data não salva (no Laravel nenhum Enter
  // salvava: o composer não era um formulário).
  const date = page.getByLabel('Agendar para');
  await date.fill(FUTURE_LOCAL);
  await date.press('Enter');
  expect(await formSubmits(), 'Enter em "Agendar para"').toBe(0);
  await expect(date).toBeFocused();
  await expect(date).toHaveValue(FUTURE_LOCAL);
  await expect(page.getByTestId('schedule-hint')).toHaveText(FUTURE_HINT);

  // O "Salvar rascunho" continua saindo do botão (e o contador vê o envio). Com a data, o
  // salvamento automático pode correr a qualquer momento: o botão não fica indisponível por
  // causa dele (o clique espera a resposta dele e sai em seguida, com um segundo `submit`).
  const save = page.getByRole('button', { name: 'Salvar rascunho' });
  await save.click({ timeout: 5_000 });
  await expect.poll(formSubmits, { message: 'clique no "Salvar rascunho"' }).toBeGreaterThan(0);
  await expect(page).toHaveURL(new RegExp(`/painel/posts/${ULID}/editar`));
  await expect(page.getByLabel('Agendar para')).toHaveValue(FUTURE_LOCAL);
});

test('Enter na busca da biblioteca do composer só busca: não salva nem cria o post', async ({
  page,
}, testInfo) => {
  const mark = stamp(testInfo);
  const query = `nada-${mark}`;
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openComposer(page);
  const actions = recordServerActions(page);
  await page.getByRole('button', { name: 'Escolher da biblioteca' }).click();
  const picker = page.getByTestId('media-picker');
  const search = picker.getByLabel('Buscar na biblioteca');
  await waitForHydration(search);

  // Composer vazio (o salvamento automático nunca roda nele): o Enter busca na hora e não
  // envia o formulário — antes, criava um rascunho vazio e fechava a biblioteca.
  await search.fill(query);
  const searched = page.waitForResponse(
    (response) =>
      response.url().includes('/api/midia/selecao') &&
      new URL(response.url()).searchParams.get('busca') === query,
  );
  await search.press('Enter');
  await searched;
  // O envio do formulário sairia no próprio Enter, antes da resposta da busca.
  expect(actions, 'nenhum salvamento disparado pelo Enter').toEqual([]);
  await expect(picker).toContainText(`Nenhum arquivo encontrado com "${query}" no nome.`);
  await expect(search).toBeFocused();
  await expect(page).toHaveURL(/\/painel\/posts\/novo$/);
  await expect(page.getByTestId('composer-status')).toHaveCount(0);
});

test('mídia excluída da biblioteca com o composer aberto: o erro com o nome longo do arquivo quebra sem alargar a tela nem cobrir os botões', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const mark = stamp(testInfo);
  // Nome de câmera/exportação: longo e sem espaço.
  const filename = `arquivo-${'x'.repeat(110)}-${mark}.png`;
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openComposer(page);
  await page.getByLabel('Legenda').fill(`Mídia excluída ${mark}`);
  await page.getByRole('button', { name: 'Escolher da biblioteca' }).click();
  const picker = page.getByTestId('media-picker');
  await picker
    .locator('input[type="file"]')
    .setInputFiles({ name: filename, mimeType: 'image/png', buffer: await uniquePng() });
  await expect(page.getByTestId('selected-media')).toHaveCount(1, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Fechar biblioteca' }).click();
  const mediaUlid = await page.locator('input[type="hidden"][name="media"]').getAttribute('value');
  expect(mediaUlid).toMatch(new RegExp(`^${ULID}$`));
  // Outra pessoa exclui a mídia da biblioteca enquanto o composer está aberto.
  await withDatabase((db) =>
    db.query('update media_assets set deleted_at = now() where ulid = $1', [mediaUlid]),
  );

  // "Salvar rascunho": o erro do campo Mídia (com o nome) e o resumo junto do botão.
  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  const fieldError = page.getByTestId('media-error');
  await expect(fieldError).toContainText(filename);
  await expect(fieldError).toContainText('foi excluída');
  await expectNoHorizontalOverflow(page);
  const feedback = page.getByTestId('form-error');
  await expect(feedback).toContainText('O rascunho não foi salvo');
  await expect(feedback).toContainText(filename);
  await expectOnScreen(page, feedback);
  // O foco volta ao botão uma vez, na resposta, e não fica sendo roubado depois: quem
  // volta para a legenda continua nela (o retorno não pode re-renderizar sem parar).
  await expect(page.getByRole('button', { name: 'Salvar rascunho' })).toBeFocused();
  expect(await focusStolenFrom(page.getByLabel('Legenda'))).toBe(0);

  // Salvamento automático com a mesma mídia: o indicador ao lado dos botões quebra.
  await page.getByLabel('Legenda').fill(`Mídia excluída ${mark} (de novo)`);
  const status = page.getByTestId('autosave-status');
  await expect(status).toContainText('Não foi possível salvar automaticamente', {
    timeout: 35_000,
  });
  await expect(status).toContainText(filename);
  await expectNoHorizontalOverflow(page);
  // Os botões continuam clicáveis (o indicador alargado os cobria).
  await page.getByRole('button', { name: 'Salvar rascunho' }).click({ timeout: 5_000 });
  await expect(page.getByTestId('form-error')).toContainText(filename);
  await expectNoHorizontalOverflow(page);
});

test('novo post: o cliente troca pelo botão "Trocar", não ao mudar a lista (a seta do teclado não navega)', async ({
  page,
}) => {
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openComposer(page);
  const navigations: string[] = [];
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      navigations.push(request.url());
    }
  });
  const client = page.getByLabel('Cliente');
  const before = await client.inputValue();
  if (isMobile(page)) {
    // No celular a lista abre o seletor do sistema; o que importa é a troca não navegar.
    const values = await client
      .locator('option')
      .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
    await client.selectOption(values.find((value) => value !== before) ?? before);
    await client.focus();
  } else {
    await client.focus();
    await client.press('ArrowDown');
  }
  await expect(client).not.toHaveValue(before);
  await expect(client).toBeFocused();
  await page.keyboard.press('Tab');
  const change = page.getByRole('button', { name: 'Trocar', exact: true });
  await expect(change).toBeFocused();
  expect(navigations, 'mudar a lista não navega').toEqual([]);
  const chosen = await client.inputValue();
  await change.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/painel/posts/novo\\?cliente=${chosen}$`));
  await waitForHydration(page.getByLabel('Legenda'));
  await expect(page.getByLabel('Cliente')).toHaveValue(chosen);
});

test('teclado: remover mídia pelo ✕ não perde o foco (vai para a próxima, ou para "Escolher da biblioteca")', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const mark = stamp(testInfo);
  const first = `primeira-${mark}.png`;
  const second = `segunda-${mark}.png`;
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openComposer(page);

  // Carrossel com duas mídias enviadas pela biblioteca do composer.
  await page.getByLabel('Tipo', { exact: true }).selectOption('carousel');
  await page.getByRole('button', { name: 'Escolher da biblioteca' }).click();
  const input = page.getByTestId('media-picker').locator('input[type="file"]');
  await input.setInputFiles([
    { name: first, mimeType: 'image/png', buffer: await uniquePng() },
    { name: second, mimeType: 'image/png', buffer: await uniquePng() },
  ]);
  await expect(page.getByTestId('selected-media')).toHaveCount(2, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Fechar biblioteca' }).click();

  // Remover a primeira pelo ✕ com o teclado: o foco vai para o ✕ da que sobrou.
  const removeFirst = page
    .getByTestId('selected-media')
    .first()
    .getByRole('button', {
      name: /^Remover /,
    });
  const removedName = (await removeFirst.getAttribute('aria-label'))?.replace('Remover ', '');
  const remaining = removedName === first ? second : first;
  await removeFirst.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('selected-media')).toHaveCount(1);
  await expect(page.getByRole('button', { name: `Remover ${remaining}` })).toBeFocused();
  // Removida a última, o foco vai para "Escolher da biblioteca".
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('selected-media')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Escolher da biblioteca' })).toBeFocused();
});

test('teclado: as setas na ponta (mídias do post, preview do carrossel e páginas da biblioteca) ficam indisponíveis sem largar o foco', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Posts teclado ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  // 25 mídias: a biblioteca do composer mostra 24 por página (duas páginas).
  await withDatabase(async (db) => {
    for (let index = 0; index < 25; index++) {
      await db.query(
        `insert into media_assets (ulid, client_id, source, filename, mime_type, size_bytes,
           width, height, checksum, processing_status)
         values ($1, $2, 'upload', $3, 'image/png', 1000, 1080, 1080, $4, 'failed')`,
        [
          newUlid(),
          client.id,
          `teclado-${tag}-${String(index).padStart(2, '0')}.png`,
          randomBytes(32).toString('hex'),
        ],
      );
    }
  });
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openComposer(page, `/painel/posts/novo?cliente=${client.ulid}`);
  await page.getByLabel('Tipo', { exact: true }).selectOption('carousel');
  await page.getByRole('button', { name: 'Escolher da biblioteca' }).click();
  const picker = page.getByTestId('media-picker');
  await expect(picker.getByTestId('picker-page')).toHaveText('Página 1 de 2');
  // Duas mídias da primeira página entram no post.
  await picker.getByTestId('picker-item').nth(0).click();
  await picker.getByTestId('picker-item').nth(1).click();
  await expect(page.getByTestId('selected-media')).toHaveCount(2);

  // Páginas da biblioteca: "Próxima" leva à última página e continua com o foco, indisponível.
  const next = picker.getByRole('button', { name: 'Próxima' });
  await next.focus();
  await page.keyboard.press('Enter');
  await expect(picker.getByTestId('picker-page')).toHaveText('Página 2 de 2');
  await expect(next).toBeFocused();
  await expect(next).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  await expect(picker.getByTestId('picker-page')).toHaveText('Página 2 de 2');
  await expect(next).toBeFocused();
  await page.getByRole('button', { name: 'Fechar biblioteca' }).click();

  // Mídias do post: mover a primeira para a direita a leva à ponta; a seta continua focada,
  // agora indisponível, e o Enter seguinte não muda a ordem.
  const items = page.getByTestId('selected-media');
  const firstName = (
    await items
      .nth(0)
      .getByRole('button', { name: /^Remover / })
      .getAttribute('aria-label')
  )?.replace('Remover ', '');
  const right = page.getByRole('button', { name: `Mover ${firstName} para a direita` });
  await right.focus();
  await page.keyboard.press('Enter');
  await expect(items.nth(1)).toContainText(firstName ?? '');
  await expect(right).toBeFocused();
  await expect(right).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  await expect(items.nth(1)).toContainText(firstName ?? '');
  await expect(right).toBeFocused();

  // Preview do carrossel: "Próximo item" chega ao último e continua com o foco.
  const preview = page.getByTestId('instagram-preview');
  const forward = preview.getByRole('button', { name: 'Próximo item do carrossel' });
  await forward.focus();
  await page.keyboard.press('Enter');
  await expect(preview).toContainText('2/2');
  await expect(forward).toBeFocused();
  await expect(forward).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  await expect(preview).toContainText('2/2');
  await expect(forward).toBeFocused();
  // A seta do outro lado continua funcionando.
  await page.keyboard.press('Shift+Tab');
  const back = preview.getByRole('button', { name: 'Item anterior do carrossel' });
  await expect(back).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(preview).toContainText('1/2');
  await expect(back).toBeFocused();
  expect(
    await page.evaluate(() => document.activeElement === document.body),
    'o foco não caiu no <body>',
  ).toBe(false);
});

/**
 * B-27: textos secundários com pelo menos 4,5:1 nos dois temas (WCAG 1.4.3).
 * Antes: o selo "Cancelado" e o chip do post cancelado no calendário (4,35:1
 * no claro), "sem mídia" (4,35:1) e "… mais" (2,63:1) do preview, o
 * placeholder dos campos (2,63:1) e, no escuro, o contador acima do limite
 * (3,94:1). As cores medidas são as computadas, com os fundos
 * semitransparentes compostos (`textContrast`).
 */
test('textos secundários legíveis (4,5:1) no claro e no escuro: selo e chip "Cancelado", preview, placeholder e contador acima do limite (B-27)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Contraste B27 ${tag}`);
  const anchor = `${FUTURE_YEAR}-03-10`;
  const [draft, canceled] = await withDatabase(async (db) => {
    const ulids: string[] = [];
    for (const [status, caption] of [
      ['draft', `Legenda longa ${tag} ${'a'.repeat(2300)}`],
      ['canceled', `Cancelado ${tag}`],
    ] as const) {
      const ulid = newUlid();
      await db.query(
        `insert into posts (ulid, client_id, type, caption, scheduled_at, status, approval_status,
           current_version)
         values ($1, $2, 'feed_image', $3, $4, $5, 'pending', 1)`,
        [ulid, client.id, caption, `${anchor}T21:00:00Z`, status],
      );
      ulids.push(ulid);
    }
    return ulids;
  });

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  // Suave: a falha lista todos os textos abaixo de 4,5:1 de uma vez.
  const expectReadable = async (label: string, ratio: number) => {
    expect.soft(ratio, `${label}: ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
  };
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });

    await page.goto(`/painel/posts/${draft}/editar`);
    const html = page.locator('html');
    if (scheme === 'dark') {
      await expect(html).toHaveClass(/\bdark\b/);
    } else {
      await expect(html).not.toHaveClass(/\bdark\b/);
    }
    const firstComment = page.getByLabel('Primeiro comentário');
    await expect(firstComment).toHaveValue('');
    await expectReadable(
      `placeholder do primeiro comentário (${scheme})`,
      await textContrast(firstComment, '::placeholder'),
    );
    const counter = page.getByTestId('caption-counters').getByText(/\/2200 caracteres$/);
    await expect(counter).toHaveClass(/text-rose-600/);
    await expectReadable(`contador acima do limite (${scheme})`, await textContrast(counter));
    const preview = page.getByTestId('instagram-preview');
    await expectReadable(
      `"… mais" do preview (${scheme})`,
      await textContrast(preview.getByText('… mais')),
    );
    await expectReadable(
      `"sem mídia" do preview (${scheme})`,
      await textContrast(preview.getByText('sem mídia', { exact: true })),
    );

    await page.goto(`/painel/clientes/${client.ulid}`);
    await expectReadable(
      `selo "Cancelado" da página do cliente (${scheme})`,
      await textContrast(page.getByText('Cancelado', { exact: true }).first()),
    );

    // Calendário: o chip do Mês no desktop; a Lista (selo) no celular, que mostra só pontos no Mês.
    if (isMobile(page)) {
      await page.goto(`/painel/calendario?cliente=${client.ulid}&view=lista&anchor=${anchor}`);
      const item = page.locator(`[data-post="${canceled}"]`);
      await expectReadable(
        `selo do post cancelado na Lista (${scheme})`,
        await textContrast(item.getByText('Cancelado', { exact: true })),
      );
    } else {
      await page.goto(`/painel/calendario?cliente=${client.ulid}&anchor=${anchor}`);
      const chip = page.getByTestId('calendar-wide').locator(`li[data-post="${canceled}"] > a`);
      await expect(chip).toContainText(`Cancelado ${tag}`);
      await expectReadable(`chip do post cancelado no Mês (${scheme})`, await textContrast(chip));
    }
  }
});

test.describe('composer com a requisição segurada ou derrubada pela rota', () => {
  // Sem o service worker: o `page.route` que segura a Server Action (ou o envio e a busca da
  // biblioteca) não pode ser contornado por ele; cada teste confere com `expectNoServiceWorker`.
  test.use({ serviceWorkers: 'block' });

  test('voltar a escrever na legenda com o "Salvar rascunho" em andamento: a resposta não tira o foco nem rola a tela, e o que se digita depois entra na legenda', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const mark = stamp(testInfo);
    const caption = `Salvar e continuar ${mark}`;
    const editUrl = await createDraft(page, caption);
    // A edição aberta de novo, sem o aviso da URL no topo (ele sai na resposta do salvamento
    // e deslocaria a legenda por si só). Nada mudou desde a abertura: o salvamento automático
    // não tem o que gravar, e a primeira Server Action da página é a do "Salvar rascunho".
    await openComposer(page, editUrl);
    await expectNoServiceWorker(page);
    const status = page.getByTestId('composer-status');
    await expect(status).toContainText('versão 1');
    const legend = page.getByLabel('Legenda');
    const save = page.getByRole('button', { name: /^(Salvar rascunho|Salvando…)$/ });
    const formSubmits = await countFormSubmits(page);

    // O "Salvar rascunho" fica segurado até a pessoa voltar à legenda e digitar; as Server
    // Actions seguintes (o salvamento automático do que ela digitou, ou um salvamento que
    // ninguém pediu) ficam segurados até o fim, para a versão na tela não mudar sozinha.
    const path = new URL(editUrl).pathname;
    let releaseSave = () => {};
    const saveHeld = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    let releaseRest = () => {};
    const restHeld = new Promise<void>((resolve) => {
      releaseRest = resolve;
    });
    let serverActions = 0;
    let saveRequest: Request | undefined;
    await page.route(
      (url) => url.pathname === path,
      async (route) => {
        const request = route.request();
        if (request.method() !== 'POST' || request.headers()['next-action'] === undefined) {
          await route.fallback();
          return;
        }
        serverActions++;
        if (serverActions === 1) {
          saveRequest = request;
        }
        await (serverActions === 1 ? saveHeld : restHeld);
        await route.continue();
      },
    );
    try {
      await save.scrollIntoViewIfNeeded();
      await save.click();
      await expect(save).toHaveText('Salvando…');
      // Rede lenta: a pessoa volta à legenda e continua escrevendo antes da resposta.
      await legend.click();
      await legend.press('ControlOrMeta+End');
      await page.keyboard.type(' abc');
      await expect(legend).toHaveValue(`${caption} abc`);
      const before = await legend.boundingBox();
      await legend.evaluate((element) => {
        const target = window as unknown as { __legendBlurs: number };
        target.__legendBlurs = 0;
        element.addEventListener('blur', () => {
          target.__legendBlurs++;
        });
      });
      await expect
        .poll(() => serverActions, {
          message: 'o "Salvar rascunho" chegou à rota e ficou segurado',
          timeout: 15_000,
        })
        .toBeGreaterThanOrEqual(1);
      releaseSave();
      expect((await responseOf(saveRequest, '"Salvar rascunho" segurado')).status()).toBe(200);
      await expect(page.getByTestId('save-success')).toHaveText('Rascunho salvo.');
      // O retorno move o foco (quando move) num quadro de animação depois da resposta.
      await animationFrames(page, 5);

      // A legenda continua com o foco, no mesmo lugar da tela (no celular, rolar a levava
      // para baixo do cabeçalho e fechava o teclado)...
      await expect(legend).toBeFocused();
      const after = await legend.boundingBox();
      expect(before).not.toBeNull();
      expect(after).not.toBeNull();
      if (before !== null && after !== null) {
        expect(Math.abs(after.y - before.y), 'a legenda não saiu do lugar').toBeLessThanOrEqual(1);
      }
      // ...e o que se digita depois da resposta entra nela: o Espaço não aciona o
      // "Salvar rascunho" (que gravaria uma versão sem a pessoa pedir).
      await page.keyboard.type(' def');
      await expect(legend).toHaveValue(`${caption} abc def`);
      await expect(legend).toBeFocused();
      expect(await formSubmits(), 'um envio só: o do clique').toBe(1);
      expect(
        await page.evaluate(() => (window as unknown as { __legendBlurs: number }).__legendBlurs),
        'a legenda não perdeu o foco',
      ).toBe(0);
      await expect(save).toHaveText('Salvar rascunho');
      await expect(status).toContainText('versão 1');
      await expectNoHorizontalOverflow(page);
    } finally {
      releaseSave();
      releaseRest();
      await unrouteQuietly(page);
    }
  });

  test('teclado: o salvamento automático não tira o foco do "Salvar rascunho", e o Enter seguinte salva', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const mark = stamp(testInfo);
    const caption = `Foco no botão ${mark}`;
    await captureAutosaveTimer(page);
    const editUrl = await createDraft(page, caption);
    await openComposer(page, editUrl);
    await expectNoServiceWorker(page);
    const status = page.getByTestId('composer-status');
    await expect(status).toContainText('versão 1');
    const save = page.getByRole('button', { name: /^(Salvar rascunho|Salvando…)$/ });

    // O salvamento automático fica segurado até o foco ser conferido com ele em andamento. A
    // requisição segurada fica guardada: a resposta conferida adiante é a dela (o temporizador de
    // verdade não está armado, e nada mais envia Server Action antes do Enter).
    const path = new URL(editUrl).pathname;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let serverActions = 0;
    let autosaveRequest: Request | undefined;
    await page.route(
      (url) => url.pathname === path,
      async (route) => {
        const request = route.request();
        if (request.method() !== 'POST' || request.headers()['next-action'] === undefined) {
          await route.fallback();
          return;
        }
        serverActions++;
        if (serverActions === 1) {
          autosaveRequest = request;
          await held;
        }
        await route.continue();
      },
    );
    try {
      // Prazos explícitos: o `actionTimeout` do projeto é 0 (uma ação presa só cairia no prazo do
      // teste inteiro, sem apontar a linha).
      await page.getByLabel('Legenda').fill(`${caption} (mudou)`, { timeout: 15_000 });
      await save.focus({ timeout: 15_000 });
      await runAutosaveTick(page);
      await expect(page.getByTestId('autosave-status')).toHaveText('salvando…');
      await expect
        .poll(() => serverActions, {
          message: 'o salvamento automático chegou à rota e ficou segurado',
          timeout: 15_000,
        })
        .toBe(1);
      expect(
        autosaveRequest?.postData() ?? '',
        'a requisição segurada é o salvamento automático da legenda mudada',
      ).toContain(`${caption} (mudou)`);
      // Durante o salvamento automático o botão continua disponível e com o foco (antes ficava
      // desabilitado e o foco caía no <body>).
      await expect(save).toBeFocused();
      await expect(save).toHaveText('Salvar rascunho');
      await expect(save).not.toHaveAttribute('aria-disabled', 'true');
      release();
      const response = await responseOf(autosaveRequest, 'salvamento automático segurado');
      expect(response.status()).toBe(200);
      await expect(page.getByTestId('autosave-status')).toContainText('salvo automaticamente às');
      await expect(status).toContainText('versão 2');
      await expect(save).toBeFocused();
      expect(
        await page.evaluate(() => document.activeElement === document.body),
        'o foco não caiu no <body>',
      ).toBe(false);

      // O Enter seguinte, no botão, salva.
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('save-success')).toHaveText('Rascunho salvo.');
      await expect(save).toBeFocused();
      expect(serverActions).toBe(2);
    } finally {
      release();
      await unrouteQuietly(page);
    }
  });

  test('409 no "Salvar rascunho" com a pessoa de volta na legenda: o motivo do salvamento parado fica à vista, sem tirar o foco dela', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const mark = stamp(testInfo);
    const caption = `Parado e à vista ${mark}`;
    const editUrl = await createDraft(page, caption);
    await openComposer(page, editUrl);
    await expectNoServiceWorker(page);
    await expect(page.getByTestId('composer-status')).toContainText('versão 1');
    const legend = page.getByLabel('Legenda');
    const save = page.getByRole('button', { name: /^(Salvar rascunho|Salvando…)$/ });

    // O "Salvar rascunho" fica segurado; enquanto isso, outra janela grava a versão 2.
    const path = new URL(editUrl).pathname;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let saveRequest: Request | undefined;
    await page.route(
      (url) => url.pathname === path,
      async (route) => {
        const request = route.request();
        if (request.method() !== 'POST' || request.headers()['next-action'] === undefined) {
          await route.fallback();
          return;
        }
        saveRequest ??= request;
        await held;
        await route.continue();
      },
    );
    try {
      await save.scrollIntoViewIfNeeded();
      await save.click();
      await expect(save).toHaveText('Salvando…');
      const ulid = path.split('/')[3];
      await withDatabase((db) =>
        db.query('update posts set current_version = current_version + 1 where ulid = $1', [ulid]),
      );
      // A pessoa volta à legenda e continua escrevendo antes da resposta.
      await legend.click();
      await legend.press('ControlOrMeta+End');
      await page.keyboard.type(' abc');
      await expect
        .poll(() => saveRequest !== undefined, {
          message: 'o "Salvar rascunho" chegou à rota e ficou segurado',
          timeout: 15_000,
        })
        .toBe(true);
      release();
      expect((await responseOf(saveRequest, '"Salvar rascunho" segurado')).status()).toBe(200);
      await expect(page.getByTestId('autosave-status')).toContainText(
        'Salvamento automático parado',
      );
      await animationFrames(page, 5);

      // O foco continua na legenda e o motivo está na tela de quem escreve (o retorno junto dos
      // botões ficou fora dela): o alerta do topo acompanha a rolagem, abaixo do cabeçalho.
      await expect(legend).toBeFocused();
      const notice = page.getByTestId('autosave-blocked');
      await expect(notice).toContainText('Este post mudou depois que esta tela abriu');
      await expect(notice).toContainText('agora está na versão 2');
      await expectOnScreen(page, notice);
      const header = page.locator('header').first();
      if (await header.isVisible()) {
        const [noticeBox, headerBox] = await Promise.all([
          notice.boundingBox(),
          header.boundingBox(),
        ]);
        if (noticeBox !== null && headerBox !== null) {
          expect(noticeBox.y, 'o alerta fica abaixo do cabeçalho fixo').toBeGreaterThanOrEqual(
            headerBox.y + headerBox.height - 1,
          );
        }
      }
      // Rolando até o fim do composer, o alerta continua à vista.
      await save.scrollIntoViewIfNeeded();
      await expectOnScreen(page, notice);
      await expect(save).toBeDisabled();
      await expectNoHorizontalOverflow(page);
    } finally {
      release();
      await unrouteQuietly(page);
    }
  });

  test('biblioteca do composer sem conexão: a mensagem diz o que aconteceu e o que fazer, em pt-BR, sem o "Failed to fetch" do navegador; "Tentar de novo" carrega (B-20)', async ({
    page,
  }) => {
    await login(page, DEMO.gestor.email);
    await expect(page).toHaveURL(/\/painel$/);
    await openComposer(page);
    await expectNoServiceWorker(page);
    const picker = page.getByTestId('media-picker');
    await page.route(
      (url) => url.pathname === '/api/midia/selecao',
      (route) => route.abort('internetdisconnected'),
    );
    await page.getByRole('button', { name: 'Escolher da biblioteca' }).click();
    await expect(picker).toContainText(
      'Não foi possível carregar a biblioteca agora. Verifique a conexão e clique em "Tentar de novo".',
    );
    await expect(picker.getByText('Failed to fetch')).toHaveCount(0);
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await page.unrouteAll({ behavior: 'wait' });

    await picker.getByRole('button', { name: 'Tentar de novo' }).click();
    await expect(picker.getByText('Não foi possível carregar a biblioteca agora.')).toHaveCount(0);
    await expect(
      picker
        .getByRole('list', { name: 'Mídias da biblioteca' })
        .or(picker.getByText(/Nenhum arquivo na biblioteca/)),
    ).toBeVisible();
  });

  test('composer: o envio de arquivos que termina com a biblioteca do post fechada mostra o andamento e as recusas junto da mídia do post, numa região viva, uma vez só, sem tirar o foco do botão nem alargar a tela, legível nos dois temas (Fase E, §26)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const client = await planningClient(`Cliente Envio fechado ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    await login(page, gestor.email);
    await expect(page).toHaveURL(/\/painel$/);
    await page.goto(`/painel/posts/novo?cliente=${client.ulid}`);
    const library = page.getByRole('button', { name: 'Escolher da biblioteca' });
    await waitForHydration(library);
    await expectNoServiceWorker(page);
    await library.click();
    const picker = page.getByTestId('media-picker');
    const input = picker.locator('input[type="file"]');
    await waitForHydration(input);
    // A biblioteca terminou de carregar (o "Carregando a biblioteca…" também é role=status, dentro
    // do mesmo media-picker): só então o envio começa, e a região do envio é procurada dentro da
    // própria área do envio.
    await expect(picker.getByText('Carregando a biblioteca…')).toHaveCount(0);
    const insideArea = picker.getByTestId('upload-area');

    // Os envios ficam segurados até a biblioteca fechar: o resultado só chega com ela fechada.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/midia/enviar**', async (route) => {
      await held;
      await route.continue();
    });
    try {
      // Nomes longos sem espaço (o que a pessoa escolheu): quebram em vez de alargar a tela.
      const good = `aceita_${'a'.repeat(90)}_${suffix()}.png`;
      const bad = `recusada_${'r'.repeat(90)}_${suffix()}.png`;
      await input.setInputFiles([
        { name: good, mimeType: 'image/png', buffer: await uniquePng() },
        // O navegador aceita (o tipo informado é PNG); o servidor recusa pela assinatura.
        { name: bad, mimeType: 'image/png', buffer: Buffer.from(`não é imagem ${suffix()}`) },
      ]);
      await expect(insideArea.getByRole('status')).toHaveText('Enviando e gerando miniaturas…');
      const close = page.getByRole('button', { name: 'Fechar biblioteca' });
      await close.click();
      await expect(picker).toBeHidden();
      await expect(library).toBeFocused();

      // Fechada: o andamento fica junto da mídia do post, fora da biblioteca escondida.
      const outside = page.getByTestId('post-importacoes-nuvem');
      await expect(outside.getByRole('status')).toHaveText('Enviando e gerando miniaturas…');
      await expect(outside.getByRole('progressbar', { name: `Envio de ${good}` })).toBeVisible();
      await expect(outside.getByRole('progressbar', { name: `Envio de ${bad}` })).toBeVisible();
      const area = outside.getByTestId('upload-area');
      await expect(area).toHaveAttribute('aria-live', 'polite');
      await expectNoHorizontalOverflow(page);

      // Os envios terminam com a biblioteca fechada: a recusa e o aceito aparecem ali, anunciados,
      // e a mídia aceita entra no post; o foco continua no botão.
      release();
      const refusal = area.getByTestId('upload-error');
      await expect(refusal).toBeVisible({ timeout: 30_000 });
      await expect(area.getByTestId('upload-ok')).toBeVisible({ timeout: 30_000 });
      await expect(area.getByRole('status')).toHaveCount(0);
      await expect(page.getByTestId('selected-media')).toHaveCount(1, { timeout: 20_000 });
      await expect(library).toBeFocused();
      await expect(page.getByTestId('upload-error')).toHaveCount(1);
      await expectNoHorizontalOverflow(page);
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        if (scheme === 'dark') {
          await expect(page.locator('html')).toHaveClass(/\bdark\b/);
        } else {
          await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
        }
        expect(await textContrast(refusal), `recusa do envio (${scheme})`).toBeGreaterThanOrEqual(
          4.5,
        );
        expect(
          await textContrast(area.getByTestId('upload-ok')),
          `envio aceito (${scheme})`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      await page.emulateMedia({ colorScheme: 'light' });

      // Reaberta: o resultado volta para dentro da biblioteca, sem repetir do lado de fora.
      await library.click();
      await expect(picker.getByTestId('upload-error')).toBeVisible();
      await expect(outside.getByTestId('upload-area')).toHaveCount(0);
      await expect(page.getByTestId('upload-error')).toHaveCount(1);
      await expect(close).toBeFocused();
    } finally {
      // Nenhuma requisição fica presa, mesmo se uma conferência acima falhar antes da liberação.
      release();
      await unrouteQuietly(page);
    }
  });
});
