import { randomBytes, randomInt } from 'node:crypto';
import type { Locator, Page, TestInfo } from '@playwright/test';
import pg from 'pg';
import sharp from 'sharp';
import {
  DEMO,
  E2E_POSTS,
  E2E_USERS,
  expect,
  isMobile,
  login,
  test,
  waitForHydration,
} from './fixtures';
import { E2E_DATABASE_URL } from './run-env';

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

async function openComposer(page: Page, path = '/painel/posts/novo'): Promise<void> {
  await page.goto(path);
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
  const client = new pg.Client({ connectionString: E2E_DATABASE_URL });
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
  // Sem mídia: a lista diz o que falta, e o envio fica para a próxima etapa.
  const blockers = page.getByTestId('blocking-issues');
  await expect(blockers).toContainText('Resolva antes de enviar para aprovação');
  await expect(blockers).toContainText(
    'Adicione ao menos uma mídia: o Instagram não publica post só com texto.',
  );
  await expect(page.getByRole('button', { name: 'Enviar para aprovação' })).toBeDisabled();
  await expect(page.getByText('O envio para aprovação chega na próxima etapa')).toBeVisible();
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
  await page.getByLabel('Legenda').fill(caption);
  const save = page.getByRole('button', { name: 'Salvar rascunho' });
  await save.scrollIntoViewIfNeeded();
  await save.click();
  await expect(page).toHaveURL(new RegExp(`/painel/posts/${ULID}/editar`));
  // Post novo: a edição abre no topo, com o aviso à vista.
  await expect(page.getByTestId('page-success')).toHaveText('Rascunho salvo.');
  await expectOnScreen(page, page.getByTestId('page-success'));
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
  const conflict = other.getByText(/foi alterado em outra janela ou por outra pessoa/);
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
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      const request = route.request();
      if (request.method() !== 'POST' || request.headers()['next-action'] === undefined) {
        await route.fallback();
        return;
      }
      serverActions++;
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
    const response = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === 'POST' &&
        candidate.request().headers()['next-action'] !== undefined,
    );
    releaseSave();
    expect((await response).status()).toBe(200);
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
    await page.unrouteAll({ behavior: 'wait' });
  }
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
  // salvamento automático pode correr a qualquer momento e desabilitar o botão por um
  // instante: o clique espera ele voltar e, se cair bem nesse instante, é repetido.
  const save = page.getByRole('button', { name: 'Salvar rascunho' });
  await expect(async () => {
    await save.click({ timeout: 5_000 });
    expect(await formSubmits(), 'clique no "Salvar rascunho"').toBe(1);
  }).toPass();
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
