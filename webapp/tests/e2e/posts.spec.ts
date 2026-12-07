import { randomBytes, randomInt } from 'node:crypto';
import type { Page, TestInfo } from '@playwright/test';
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

  // Data no fuso do cliente, com o texto local e UTC lado a lado.
  await page.getByLabel('Agendar para').fill('2031-03-15T18:00');
  await expect(page.getByTestId('schedule-hint')).toHaveText(
    '15/03/2031 18:00 (horário de Brasília) — 15/03/2031 21:00 UTC',
  );
  await expect(page.getByTestId('best-hours')).toContainText('Melhores horários: indisponível');
  await expect(blockers).toBeHidden();

  // Publicar também na outra conta: o irmão nasce no "Salvar rascunho".
  await page.getByRole('checkbox', { name: `@${E2E_POSTS.extraAccount}` }).check();
  await expectNoHorizontalOverflow(page);

  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(page).toHaveURL(
    new RegExp(`/painel/posts/${ULID}/editar\\?aviso=rascunho-salvo-irmaos$`),
  );
  await expect(page.getByTestId('page-success')).toContainText('Rascunho salvo.');
  const status = page.getByTestId('composer-status');
  await expect(status).toContainText('Rascunho');
  await expect(status).toContainText('versão 1');
  await waitForHydration(page.getByLabel('Legenda'));
  await expect(page.getByLabel('Legenda')).toHaveValue(
    `${caption}\n\n${E2E_POSTS.hashtagSet.hashtags}`,
  );
  await expect(page.getByLabel('Agendar para')).toHaveValue('2031-03-15T18:00');
  await expect(page.getByTestId('selected-media')).toHaveCount(1);
  // Post já existe: "Publicar também em" não aparece mais.
  await expect(page.getByRole('group', { name: 'Publicar também em' })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  const postUrl = page.url().replace(/\/editar\?.*$/, '');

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
  await expect(page.getByTestId('post-schedule')).toHaveText(
    '15/03/2031 18:00 (horário de Brasília) — 15/03/2031 21:00 UTC',
  );
  const versions = page.getByTestId('post-versions');
  await expect(versions).toContainText('versão 2');
  await expect(versions).toContainText('Conteúdo alterado');
  await expect(versions).toContainText('Rascunho criado');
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
