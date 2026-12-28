import { randomBytes, randomInt } from 'node:crypto';
import type { Page, Route, TestInfo } from '@playwright/test';
import sharp from 'sharp';
import { ulid as newUlid } from 'ulid';
import { DEMO, expect, expectNoServiceWorker, login, test, waitForHydration } from './fixtures';
import { planningClient, suffix, withDatabase } from './planning-helpers';

/**
 * Biblioteca de mídia (Fase B, passo 2), no celular (390 px) e no desktop.
 * Os dois projetos usam a biblioteca do mesmo cliente do seed ao mesmo
 * tempo: cada um trabalha em pastas próprias (nome com o projeto, a hora e
 * um sufixo aleatório) e envia imagens de conteúdo próprio (cor e tamanho
 * sorteados = checksum diferente), então um nunca vê nem apaga o que é do
 * outro. Nada de unicidade só pela hora: dois testes que começam no mesmo
 * milissegundo (ou com 1 ms de diferença, como os dois projetos em paralelo
 * ou o `--repeat-each`) gerariam o mesmo nome ou a mesma imagem, e a segunda
 * cairia em "já estava na biblioteca".
 */

/** Marca única do teste: projeto, hora e 6 dígitos hexadecimais aleatórios. */
function stamp(testInfo: TestInfo, separator = ' '): string {
  return [testInfo.project.name, Date.now().toString(36), randomBytes(3).toString('hex')].join(
    separator,
  );
}

function unique(testInfo: TestInfo, label: string): string {
  return `${label} ${stamp(testInfo)}`;
}

/** Semente aleatória de 31 bits: cor (24 bits) e largura sorteadas. */
function randomSeed(): number {
  return randomInt(0, 2 ** 31);
}

/** Largura do PNG de teste (varia com a semente). */
function widthFor(seed: number): number {
  return 400 + (seed % 200);
}

/** PNG de conteúdo único (gerado na hora com o sharp), {largura}×500. */
async function uniquePng(seed: number): Promise<Buffer> {
  const width = widthFor(seed);
  return sharp({
    create: {
      width,
      height: 500,
      channels: 3,
      background: { r: seed & 0xff, g: (seed >> 8) & 0xff, b: (seed >> 16) & 0xff },
    },
  })
    .png()
    .toBuffer();
}

/** Abre a biblioteca e espera os componentes da tela hidratarem (busca, pastas, envio). */
async function openLibrary(page: Page, path = '/painel/biblioteca'): Promise<void> {
  await page.goto(path);
  await waitForHydration(page.getByLabel('Buscar'));
}

async function createFolder(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Nova pasta' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Nome da pasta').fill(name);
  await dialog.getByRole('button', { name: 'Criar pasta' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('page-success')).toHaveText(`Pasta "${name}" criada.`);
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
}

async function openFolder(page: Page, name: string): Promise<void> {
  await page.getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Pastas' }).getByText(name)).toBeVisible();
  await expect(page).toHaveURL(/[?&]pasta=[0-9A-HJKMNP-TV-Z]{26}/);
}

async function upload(page: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
  await page.locator('input[type="file"]').setInputFiles(file);
}

test('busca sem resultado diz o próximo passo e limpa a busca', async ({ page }, testInfo) => {
  const term = unique(testInfo, 'nada-com-este-nome').replaceAll(' ', '-');
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openLibrary(page);
  await page.getByLabel('Buscar').fill(term);
  await expect(page).toHaveURL(new RegExp(`busca=${term}`));
  await expect(page.getByText('Nenhum arquivo encontrado')).toBeVisible();
  // Tipo junto com a busca: o texto usa o nome no plural ("Não há vídeos com ...").
  await page.getByLabel('Tipo').selectOption('video');
  await expect(page).toHaveURL(/tipo=video/);
  await expect(
    page.getByText(`Não há vídeos com "${term}" no nome nesta biblioteca.`),
  ).toBeVisible();
  // Pelo teclado: o link some com o estado vazio e o foco vai para o campo de busca,
  // não para o <body> da tela nova (ARQUITETURA §15).
  const clear = page.getByRole('link', { name: 'Limpar a busca' });
  await waitForHydration(clear);
  await clear.focus();
  await page.keyboard.press('Enter');
  await expect(page).not.toHaveURL(/busca=/);
  await expect(page).not.toHaveURL(/tipo=/);
  await expect(page.getByLabel('Buscar')).toBeFocused();
  // O formulário não remonta: acompanha a URL (campo vazio, tipo "Todos").
  await expect(page.getByLabel('Buscar')).toHaveValue('');
  await expect(page.getByLabel('Tipo')).toHaveValue('todos');
  // Um formulário só, depois de várias trocas de URL (sem cópia velha na tela).
  await expect(page.getByRole('searchbox')).toHaveCount(1);
});

test('criar pastas em seguida: "Nova pasta" abre logo depois do aviso, mesmo com o navegador lento', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openLibrary(page);
  // CPU do navegador 20x mais lenta: a tela redesenhada depois de criar a pasta
  // demora a entrar na página. Antes, o clique em "Nova pasta" nesse intervalo
  // era ignorado (o diálogo esperava o fim da transição anterior).
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 });
  try {
    for (let i = 1; i <= 3; i++) {
      const name = unique(testInfo, `Seguida ${i}`);
      await page.getByRole('button', { name: 'Nova pasta' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Nome da pasta').fill(name, { timeout: 5_000 });
      await dialog.getByRole('button', { name: 'Criar pasta' }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByTestId('page-success')).toHaveText(`Pasta "${name}" criada.`);
      // Sem esperar a lista de pastas: o próximo clique vem logo depois do aviso.
    }
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  }
});

test('buscar mantém o foco e o texto no campo depois da pausa de 300 ms (MIDIA-190)', async ({
  page,
}) => {
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openLibrary(page);
  const field = page.getByLabel('Buscar');
  await field.click();
  // Digitação de verdade (tecla a tecla), com uma pausa natural maior que 300 ms no meio.
  await field.pressSequentially('Ação', { delay: 60 });
  await expect(page).toHaveURL((url) => url.searchParams.get('busca') === 'Ação');
  // A tela já foi redesenhada com o resultado da busca nova (quando um remonte trocaria o
  // campo e tiraria o foco): sincronia pelo conteúdo, não por espera fixa.
  await expect(page.getByText('com "Ação" no nome', { exact: false })).toBeVisible();
  await expect(field).toBeFocused();
  await field.pressSequentially(' Café', { delay: 60 });
  await expect(page).toHaveURL((url) => url.searchParams.get('busca') === 'Ação Café');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Ação Café');
  // Digitação lenta (uma busca por tecla): o foco continua no campo.
  await field.pressSequentially(' x', { delay: 400 });
  await expect(page).toHaveURL((url) => url.searchParams.get('busca') === 'Ação Café x');
  await expect(page.getByText('com "Ação Café x" no nome', { exact: false })).toBeVisible();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Ação Café x');
  await expect(page.getByRole('searchbox')).toHaveCount(1);
});

/** A página não rola de lado (regra mobile-first: nada passa dos 390 px). */
async function expectNoHorizontalScroll(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBe(0);
}

/** A lista de resultados do envio (e cada linha e mensagem dela) cabe na largura, sem rolar de lado. */
async function expectUploadResultsFit(page: Page): Promise<void> {
  const results = page.getByTestId('upload-results');
  await expect(results).toBeVisible();
  await expect
    .poll(() =>
      results.evaluate((list) =>
        Math.max(
          ...[list, ...Array.from(list.querySelectorAll('li, p'))].map(
            (el) => el.scrollWidth - el.clientWidth,
          ),
        ),
      ),
    )
    .toBe(0);
  await expectNoHorizontalScroll(page);
}

/** O diálogo aberto não rola de lado e o botão de fechar fica inteiro na tela. */
async function expectDialogFits(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await expect(dialog.getByRole('button', { name: 'Fechar' })).toBeInViewport({ ratio: 1 });
  await expectNoHorizontalScroll(page);
}

test('nomes longos sem espaço (pasta de 80 caracteres, arquivo, busca) não alargam a tela', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const tag = stamp(testInfo, '_');
  const folder = `Campanha_Black_Friday_Stories_Reels_${tag}_`.padEnd(80, 'x');
  const filename = `Post_Instagram_Black_Friday_Campanha_Final_v3_aprovado_${tag}.png`;
  const seed = randomSeed();

  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openLibrary(page);
  await createFolder(page, folder);
  // Raiz: o chip da pasta encolhe e trunca, com o nome inteiro na dica.
  const chip = page.getByRole('link', { name: folder, exact: true });
  await expect(chip).toHaveAttribute('title', folder);
  await expectNoHorizontalScroll(page);

  // Dentro da pasta: a trilha e a dica do envio citam o nome inteiro, quebrado.
  await openFolder(page, folder);
  await expect(page.getByText(`na pasta "${folder}".`)).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByRole('button', { name: 'Nova pasta' }).click();
  await expect(page.getByRole('dialog', { name: `Nova pasta em "${folder}"` })).toBeVisible();
  await expectDialogFits(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Fechar' }).click();

  // Arquivo de nome longo: grade, detalhe (título do diálogo) e confirmação.
  const longPng = await uniquePng(seed);
  await upload(page, { name: filename, mimeType: 'image/png', buffer: longPng });
  await expect(page.getByTestId('upload-ok')).toBeVisible();
  await expect(page.getByTestId('media-item').filter({ hasText: filename })).toBeVisible();
  await expectNoHorizontalScroll(page);

  // Mensagens por arquivo com dado longo sem espaço, todas de uma vez: a duplicata cita o
  // nome existente; a recusa no navegador cita o tipo informado; o erro do servidor.
  const longMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  await page.locator('input[type="file"]').setInputFiles([
    { name: filename, mimeType: 'image/png', buffer: longPng },
    {
      name: `Planilha_${tag}_orcamento_campanha_final.xlsx`,
      mimeType: longMime,
      buffer: Buffer.from('xlsx'),
    },
    {
      name: `Texto_disfarcado_de_imagem_${tag}_nao_e_foto.jpg`,
      mimeType: 'image/jpeg',
      buffer: Buffer.from('isto não é uma imagem, é texto'),
    },
  ]);
  await expect(page.getByTestId('upload-ok')).toHaveText(
    `Já estava na biblioteca como "${filename}" (arquivo idêntico); nada foi enviado de novo.`,
  );
  await expect(page.getByTestId('upload-error')).toHaveText([
    `Tipo de arquivo não aceito (${longMime}). Envie JPEG, PNG, WebP, GIF, MP4 ou MOV.`,
    'Tipo de arquivo não aceito (desconhecido). Envie JPEG, PNG, WebP, GIF, MP4 ou MOV.',
  ]);
  await expectUploadResultsFit(page);
  await page.getByRole('button', { name: `Ver detalhes de ${filename}` }).click();
  const details = page.getByRole('dialog', { name: filename });
  await expect(details.getByText(folder, { exact: true })).toBeVisible();
  await expectDialogFits(page);
  await details.getByRole('button', { name: 'Excluir' }).click();
  await expect(details.getByText(`Excluir ${filename}? Isto não pode ser desfeito.`)).toBeVisible();
  await expectDialogFits(page);
  await details.getByRole('button', { name: 'Excluir' }).click();
  await expect(details).toBeHidden();
  await expect(page.getByTestId('page-success')).toHaveText(
    `${filename} foi excluída da biblioteca.`,
  );
  await expectNoHorizontalScroll(page);

  // Busca longa sem espaço: o estado vazio repete o termo sem alargar a tela.
  const term = `sem_resultado_${tag}_`.padEnd(100, 'y');
  await page.getByLabel('Buscar').fill(term);
  await expect(page.getByText('Nenhum arquivo encontrado')).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByRole('link', { name: 'Limpar a busca' }).click();
  await expect(page).not.toHaveURL(/busca=/);
  await expect(page.getByRole('searchbox')).toHaveCount(1);
  await expect(page.locator('input[type="file"]')).toHaveCount(1);

  // Excluir a pasta: o título da confirmação também leva o nome.
  await page.getByRole('button', { name: 'Excluir pasta' }).click();
  await expectDialogFits(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Excluir pasta' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(`Pasta "${folder}" excluída.`);
  await expectNoHorizontalScroll(page);
});

test('nome longo de cliente sem espaço (cabeçalho da biblioteca e da página do cliente) não alarga a tela', async ({
  page,
}, testInfo) => {
  // "Zz" no começo: fica depois do "Acme Café", o primeiro cliente que os outros testes abrem.
  const name = `Zz_Cliente_${stamp(testInfo, '_')}_`.padEnd(120, 'n');
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/clientes/novo');
  await page.getByLabel('Nome do cliente').fill(name);
  await page.getByRole('button', { name: 'Cadastrar cliente' }).click();
  await expect(page).toHaveURL(/\/painel\/clientes\/[0-9A-HJKMNP-TV-Z]{26}\?aviso=cliente-criado$/);
  const ulid = /\/painel\/clientes\/([0-9A-HJKMNP-TV-Z]{26})/.exec(page.url())?.[1] ?? '';
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.goto(`/painel/biblioteca?cliente=${ulid}`);
  await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Nenhum arquivo aqui ainda')).toBeVisible();
  await expectNoHorizontalScroll(page);
});

test('criador não vê "Excluir" nem "Conectar" da nuvem; usuário do portal volta para /portal', async ({
  page,
}) => {
  await login(page, DEMO.criador.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openLibrary(page);
  await expect(page.getByText('Enviar arquivos', { exact: true })).toBeVisible();
  // Sem conexão e sem poder conectar, o seletor da nuvem não aparece (como no Blade).
  await expect(page.getByTestId('seletor-nuvem')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^Conectar / })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Excluir', exact: true })).toHaveCount(0);

  await page.context().clearCookies();
  await login(page, DEMO.acmeAdmin.email);
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto('/painel/biblioteca');
  await expect(page).toHaveURL(/\/portal$/);
});

test('teclado: "Próxima" até a última página (e "Anterior" até a primeira) não larga o foco no <body>; mudar o "Tipo" na página 2 volta à página 1 (MIDIA-031)', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Biblioteca páginas ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  // 25 mídias: 24 por página, duas páginas.
  await withDatabase(async (db) => {
    for (let index = 0; index < 25; index++) {
      await db.query(
        `insert into media_assets (ulid, client_id, source, filename, mime_type, size_bytes,
           width, height, checksum, processing_status)
         values ($1, $2, 'upload', $3, 'image/png', 1000, 1080, 1080, $4, 'failed')`,
        [
          newUlid(),
          client.id,
          `pagina-${tag}-${String(index).padStart(2, '0')}.png`,
          randomBytes(32).toString('hex'),
        ],
      );
    }
  });
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openLibrary(page, `/painel/biblioteca?cliente=${client.ulid}`);
  const pagination = page.getByRole('navigation', { name: 'Paginação' });
  await expect(pagination).toContainText('Mostrando 1–24 de 25');

  // Na última página o link vira texto indisponível: o foco fica nele (mesmo lugar), não
  // no <body> da tela nova.
  const next = pagination.getByRole('link', { name: 'Próxima' });
  await waitForHydration(next);
  await next.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/[?&]pagina=2/);
  await expect(pagination).toContainText('Mostrando 25–25 de 25');
  await expect(next).toHaveAttribute('aria-disabled', 'true');
  await expect(next).toBeFocused();
  expect(
    await page.evaluate(() => document.activeElement === document.body),
    'o foco não caiu no <body>',
  ).toBe(false);

  // Na volta, o mesmo com "Anterior".
  const previous = pagination.getByRole('link', { name: 'Anterior' });
  await previous.focus();
  await page.keyboard.press('Enter');
  await expect(pagination).toContainText('Mostrando 1–24 de 25');
  await expect(previous).toHaveAttribute('aria-disabled', 'true');
  await expect(previous).toBeFocused();

  // Mudar o "Tipo" na página 2 também volta à página 1 (no Laravel só a busca voltava,
  // MIDIA-031, e o tipo podia cair numa página vazia, MIDIA-250).
  await next.click();
  await expect(page).toHaveURL(/[?&]pagina=2/);
  await expect(pagination).toContainText('Mostrando 25–25 de 25');
  await page.getByLabel('Tipo').selectOption('imagem');
  await expect(page).toHaveURL((url) => url.searchParams.get('tipo') === 'imagem');
  await expect(page).not.toHaveURL(/[?&]pagina=/);
  await expect(pagination).toContainText('Mostrando 1–24 de 25');
});

/** Cliente próprio com mídias (sem miniatura: `failed`) e, opcionalmente, uma pasta. */
async function libraryClient(
  label: string,
  files: number,
  folderName?: string,
): Promise<{ ulid: string; id: number; files: string[]; folderUlid: string | null }> {
  const tag = suffix();
  const client = await planningClient(`${label} ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  const names = Array.from({ length: files }, (_, index) => `${label}-${tag}-${index + 1}.png`);
  const folderUlid = await withDatabase(async (db) => {
    for (const name of names) {
      await db.query(
        `insert into media_assets (ulid, client_id, source, filename, mime_type, size_bytes,
           width, height, checksum, processing_status)
         values ($1, $2, 'upload', $3, 'image/png', 1000, 1080, 1080, $4, 'failed')`,
        [newUlid(), client.id, name, randomBytes(32).toString('hex')],
      );
    }
    if (folderName === undefined) {
      return null;
    }
    const ulid = newUlid();
    await db.query(
      `insert into media_folders (ulid, client_id, parent_id, name, path) values ($1, $2, null, $3, $1)`,
      [ulid, client.id, folderName],
    );
    return ulid;
  });
  return { ulid: client.ulid, id: client.id, files: names, folderUlid };
}

async function liveAssets(clientId: number): Promise<number> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ total: string }>(
      'select count(*) as total from media_assets where client_id = $1 and deleted_at is null',
      [clientId],
    );
    return Number(rows[0]?.total);
  });
}

/** Server Action que não chega ao servidor (a rede caiu no meio). */
const offline = (route: Route) =>
  route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue();

test('detalhe da mídia: fechar por Esc ou por "Fechar" devolve o foco a "Ver detalhes"; depois de excluir, o foco vai para o aviso (B-23)', async ({
  page,
}) => {
  const library = await libraryClient('detalhe', 2);
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openLibrary(page, `/painel/biblioteca?cliente=${library.ulid}`);
  const [first, second] = library.files;
  const open = page.getByRole('button', { name: `Ver detalhes de ${first}` });
  await waitForHydration(open);

  await open.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: first });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Fechar' }).focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();

  // Excluir pelo detalhe: o item sai da grade e o foco vai para o aviso do topo.
  const openSecond = page.getByRole('button', { name: `Ver detalhes de ${second}` });
  await openSecond.focus();
  await page.keyboard.press('Enter');
  const secondDialog = page.getByRole('dialog', { name: second });
  await secondDialog.getByRole('button', { name: 'Excluir' }).click();
  await secondDialog.getByRole('button', { name: 'Excluir' }).click();
  await expect(page.getByTestId('page-success')).toBeVisible();
  await expect(secondDialog).toHaveCount(0);
  await expect(openSecond).toHaveCount(0);
  await expect(page.getByTestId('page-feedback')).toBeFocused();
  expect(await liveAssets(library.id)).toBe(1);
});

test('entrar numa pasta pelo chip e voltar por "Todas as mídias" pelo teclado: o foco vai para o item atual da trilha, não para o <body> (B-24)', async ({
  page,
}) => {
  const folderName = `Pasta do foco ${suffix()}`;
  const library = await libraryClient('trilha', 1, folderName);
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openLibrary(page, `/painel/biblioteca?cliente=${library.ulid}`);
  const trail = page.getByRole('navigation', { name: 'Pastas' });
  const chip = page.getByRole('link', { name: folderName, exact: true });
  await waitForHydration(chip);

  const focusLeftBody = () =>
    expect
      .poll(() => page.evaluate(() => document.activeElement !== document.body), {
        message: 'o foco não ficou no <body>',
      })
      .toBe(true);
  await chip.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`[?&]pasta=${library.folderUlid}`));
  await expect(trail.locator('[aria-current="page"]')).toHaveText(folderName);
  await focusLeftBody();
  const current = page.locator('#pasta-atual');
  await expect(current).toHaveText(folderName);
  await expect(current).toBeFocused();

  const allMedia = trail.getByRole('link', { name: 'Todas as mídias' });
  await allMedia.focus();
  await page.keyboard.press('Enter');
  await expect(page).not.toHaveURL(/[?&]pasta=/);
  await expect(trail.locator('[aria-current="page"]')).toHaveText('Todas as mídias');
  await focusLeftBody();
  await expect(current).toHaveText('Todas as mídias');
  await expect(current).toBeFocused();
});

test('a busca não empilha uma entrada por letra e Voltar desfaz a troca de página (TELAS-422)', async ({
  page,
}) => {
  const library = await libraryClient('Voltar', 25);
  const tag = library.files[0]?.split('-')[1] ?? '';
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await openLibrary(page, `/painel/biblioteca?cliente=${library.ulid}`);
  const pagination = page.getByRole('navigation', { name: 'Paginação' });
  await expect(pagination).toContainText('Mostrando 1–24 de 25');

  // A busca reescreve o endereço (router.replace) enquanto se digita: nenhuma entrada nova no
  // histórico, nem uma por letra.
  const entries = () => page.evaluate(() => window.history.length);
  const before = await entries();
  const field = page.getByLabel('Buscar');
  await field.click();
  await field.pressSequentially(tag, { delay: 120 });
  await expect(page).toHaveURL((url) => url.searchParams.get('busca') === tag);
  await expect(pagination).toContainText('Mostrando 1–24 de 25');
  expect(await entries()).toBe(before);

  // A paginação é feita de links: "Próxima" empilha e "Voltar" desfaz, com a busca mantida.
  const next = pagination.getByRole('link', { name: 'Próxima' });
  await waitForHydration(next);
  await next.click();
  await expect(page).toHaveURL(/[?&]pagina=2/);
  await expect(pagination).toContainText('Mostrando 25–25 de 25');
  expect(await entries()).toBe(before + 1);

  await page.goBack();
  await expect(page).not.toHaveURL(/[?&]pagina=2/);
  await expect(page).toHaveURL((url) => url.searchParams.get('busca') === tag);
  await expect(pagination).toContainText('Mostrando 1–24 de 25');
  await expect(field).toHaveValue(tag);
  // O FocusAfterNavigation devolve o foco num requestAnimationFrame: a leitura espera por ele.
  await expect
    .poll(() => page.evaluate(() => document.activeElement === document.body))
    .toBe(false);
  await page.goForward();
  await expect(pagination).toContainText('Mostrando 25–25 de 25');
});

test.describe('envio, busca e Server Action segurados ou derrubados pela rota', () => {
  // Sem o service worker: o `page.route` que segura o envio e a busca ou derruba a Server Action
  // não pode ser contornado por ele; cada teste confere com `expectNoServiceWorker`.
  test.use({ serviceWorkers: 'block' });

  test('enviar imagem, ver a miniatura na grade, criar pasta, mover, recusar tipo errado e excluir', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const origin = unique(testInfo, 'Origem');
    const target = unique(testInfo, 'Destino');
    const filename = `${unique(testInfo, 'foto').replaceAll(' ', '-')}.png`;
    const seed = randomSeed();
    const png = await uniquePng(seed);

    await login(page, DEMO.owner.email);
    await expect(page).toHaveURL(/\/painel$/);
    await openLibrary(page);
    // Owner com vários clientes: abre o primeiro por nome, com o seletor.
    await expect(page.getByText('Acme Café', { exact: true }).first()).toBeVisible();
    await expect(page.getByLabel('Cliente')).toBeVisible();
    await expect(page.getByLabel('Buscar')).toHaveAttribute('placeholder', 'nome do arquivo');
    // Seletor da nuvem (passo C3): sem conexão, quem pode conectar vê "Conectar …".
    const cloud = page.getByTestId('seletor-nuvem');
    await expect(cloud.getByRole('link', { name: 'Conectar Google Drive' })).toBeVisible();
    await expect(cloud.getByRole('link', { name: 'Conectar OneDrive' })).toBeVisible();

    await createFolder(page, origin);
    await createFolder(page, target);
    await openFolder(page, origin);
    await expect(page.getByText('Nenhum arquivo nesta pasta')).toBeVisible();

    // Enviar: resultado por arquivo e a mídia na grade; a miniatura chega pelo worker.
    await upload(page, { name: filename, mimeType: 'image/png', buffer: png });
    await expect(page.getByTestId('upload-ok')).toHaveText(
      'Entrou na biblioteca. A miniatura aparece em instantes.',
    );
    const item = page.getByTestId('media-item').filter({ hasText: filename });
    await expect(item).toBeVisible();
    const thumb = item.getByRole('img', { name: filename });
    await expect(thumb).toBeVisible({ timeout: 45_000 });
    await expect
      .poll(() => thumb.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 15_000 })
      .toBe(320);
    // Dimensões lidas no envio e o tamanho, na grade.
    await expect(item).toContainText(`${widthFor(seed)}×500 · `);

    // Entrega no servidor real (standalone, como na imagem Docker): Range com o tamanho
    // total no Content-Range. Limitação registrada na ARQUITETURA §17: o Next 16 descarta o
    // Content-Length dos route handlers (sai em chunked), na rota autenticada e na /m/.
    const original = (await thumb.getAttribute('src'))?.replace(/miniatura$/, 'original') ?? '';
    expect(original).toMatch(/^\/api\/midia\/[0-9A-HJKMNP-TV-Z]{26}\/original$/);
    const head = await page.request.head(original);
    expect(head.status()).toBe(200);
    expect(head.headers()['content-type']).toBe('image/png');
    expect(head.headers()['accept-ranges']).toBe('bytes');
    expect(head.headers()['content-length']).toBeUndefined();
    const part = await page.request.get(original, { headers: { Range: 'bytes=0-99' } });
    expect(part.status()).toBe(206);
    expect(part.headers()['content-range']).toBe(`bytes 0-99/${png.byteLength}`);
    expect((await part.body()).byteLength).toBe(100);

    // Mesmo arquivo de novo: avisa que já estava (no Laravel a duplicata era silenciosa).
    // O envio fica segurado até o "Enviando…" aparecer na tela; só então segue. Sem espera
    // fixa e sem corrida: a rota só sai depois de o handler terminar (`behavior: 'wait'`),
    // então o `route.continue()` nunca roda numa rota já removida.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await expectNoServiceWorker(page);
    await page.route('**/api/midia/enviar**', async (route) => {
      await held;
      await route.continue();
    });
    try {
      const response = page.waitForResponse(
        (candidate) =>
          candidate.url().includes('/api/midia/enviar') && candidate.request().method() === 'POST',
      );
      await upload(page, { name: `copia-${filename}`, mimeType: 'image/png', buffer: png });
      await expect(page.getByText('Enviando e gerando miniaturas…')).toBeVisible();
      release();
      expect((await response).status()).toBe(200);
    } finally {
      release();
      await page.unrouteAll({ behavior: 'wait' });
    }
    await expect(page.getByTestId('upload-ok')).toHaveText(
      `Já estava na biblioteca como "${filename}" (arquivo idêntico); nada foi enviado de novo.`,
    );

    // Texto com nome de imagem: recusado pelo conteúdo, com o que fazer.
    await upload(page, {
      name: 'nota.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from('isto não é uma imagem, é texto'),
    });
    await expect(page.getByTestId('upload-error')).toHaveText(
      'Tipo de arquivo não aceito (desconhecido). Envie JPEG, PNG, WebP, GIF, MP4 ou MOV.',
    );

    // Mover para a outra pasta pela seleção.
    await page.getByLabel(`Selecionar ${filename}`).check();
    await expect(page.getByText('1 selecionada', { exact: true })).toBeVisible();
    await page.getByLabel('Mover para').selectOption({ label: target });
    await page.getByRole('button', { name: 'Mover', exact: true }).click();
    await expect(page.getByTestId('page-success')).toHaveText(`1 mídia movida para "${target}".`);
    await expect(page.getByText('Nenhum arquivo nesta pasta')).toBeVisible();

    await page.getByRole('link', { name: 'Todas as mídias' }).click();
    await openFolder(page, target);
    await expect(item).toBeVisible();

    // Detalhe e exclusão com confirmação (MIDIA-129).
    await page.getByRole('button', { name: `Ver detalhes de ${filename}` }).click();
    const dialog = page.getByRole('dialog', { name: filename });
    await expect(dialog.getByRole('link', { name: 'Baixar original' })).toBeVisible();
    await expect(dialog.getByText(target, { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Excluir' }).click();
    await expect(
      dialog.getByText(`Excluir ${filename}? Isto não pode ser desfeito.`),
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Excluir' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('page-success')).toHaveText(
      `${filename} foi excluída da biblioteca.`,
    );
    await expect(page.getByText('Nenhum arquivo nesta pasta')).toBeVisible();

    // Excluir a pasta (confirmação) volta para "Todas as mídias".
    await page.getByRole('button', { name: 'Excluir pasta' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Excluir pasta' }).click();
    await expect(page.getByTestId('page-success')).toHaveText(`Pasta "${target}" excluída.`);
    await expect(page).not.toHaveURL(/pasta=/);
  });

  test('o seletor de cliente mantém o foco e a escolha quando a busca reescreve o endereço', async ({
    page,
  }) => {
    await login(page, DEMO.owner.email);
    await expect(page).toHaveURL(/\/painel$/);
    await openLibrary(page);
    const selector = page.locator('#seletor-cliente');
    await waitForHydration(selector);
    const form = page.locator('form:has(#seletor-cliente)');
    const term = `zz${randomBytes(3).toString('hex')}`;

    // A tela nova da busca (pedida 300 ms depois de parar de digitar) fica segurada até a
    // escolha no seletor: a ordem dos passos não depende da velocidade da máquina. A rota só
    // sai depois de o handler terminar (`behavior: 'wait'`), sem requisição presa.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let arrived = () => {};
    const requested = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    await expectNoServiceWorker(page);
    await page.route(
      (url) => url.pathname === '/painel/biblioteca' && url.searchParams.get('busca') === term,
      async (route) => {
        const headers = route.request().headers();
        if (
          route.request().method() !== 'GET' ||
          headers.rsc === undefined ||
          headers['next-router-prefetch'] !== undefined
        ) {
          await route.fallback();
          return;
        }
        arrived();
        await held;
        await route.continue();
      },
    );
    let chosen = '';
    try {
      await page.getByLabel('Buscar').fill(term);
      await requested;
      // Pelo teclado, de volta ao seletor: a seta muda a opção (sem enviar).
      await selector.focus();
      const values = await selector
        .locator('option')
        .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
      const before = await selector.inputValue();
      await page.keyboard.press(
        values.indexOf(before) === values.length - 1 ? 'ArrowUp' : 'ArrowDown',
      );
      chosen = await selector.inputValue();
      expect(chosen).not.toBe(before);
      release();
      await expect(page).toHaveURL((url) => url.searchParams.get('busca') === term);
      // O formulário do seletor já foi redesenhado com a busca nova nos campos mantidos...
      await expect(form.locator('input[type="hidden"][name="busca"]')).toHaveValue(term);
      // ...e a lista continua com o foco e com a escolha ainda não enviada (remontá-la
      // jogava o foco no <body> e voltava ao cliente atual, WCAG 2.4.3).
      await expect(selector).toBeFocused();
      await expect(selector).toHaveValue(chosen);
    } finally {
      release();
      await page.unrouteAll({ behavior: 'wait' });
    }

    // "Ver" leva ao cliente escolhido, mantendo a busca.
    await page.getByRole('button', { name: 'Ver', exact: true }).click();
    await expect(page).toHaveURL(
      (url) => url.searchParams.get('cliente') === chosen && url.searchParams.get('busca') === term,
    );
    await expect(selector).toHaveValue(chosen);
  });

  test('sem conexão: "Nova pasta" e "Excluir" mídias dizem que não deu para confirmar, o nome fica e o foco não cai no <body>; no topo, o erro toma o lugar do sucesso (B-19, TELAS-385)', async ({
    page,
  }) => {
    const library = await libraryClient('sem-rede', 2);
    const path = '/painel/biblioteca';
    await login(page, DEMO.gestor.email);
    await expect(page).toHaveURL(/\/painel$/);
    await openLibrary(page, `${path}?cliente=${library.ulid}`);

    // "Nova pasta": o diálogo continua aberto, com o nome digitado e o aviso; o foco no botão.
    const folderName = `Pasta sem rede ${suffix()}`;
    await page.getByRole('button', { name: 'Nova pasta' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Nome da pasta').fill(folderName);
    await expectNoServiceWorker(page);
    await page.route((url) => url.pathname === path, offline);
    const create = dialog.getByRole('button', { name: 'Criar pasta' });
    await create.click();
    await expect(dialog).toContainText(
      'Sem conexão com o servidor: não deu para confirmar se a pasta foi salva. O nome continua no campo',
    );
    await expect(dialog.getByLabel('Nome da pasta')).toHaveValue(folderName);
    await expect(create).toBeFocused();
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    await page.unrouteAll({ behavior: 'wait' });
    await create.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('page-success')).toHaveText(`Pasta "${folderName}" criada.`);

    // "Excluir" mídias selecionadas sem conexão: o aviso vai para o topo, como as recusas.
    await page.getByLabel(`Selecionar ${library.files[0]}`).check();
    await page.route((url) => url.pathname === path, offline);
    await page.getByRole('toolbar').getByRole('button', { name: 'Excluir' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Excluir' }).click();
    await expect(page.getByTestId('page-error')).toContainText(
      'Sem conexão com o servidor: não deu para confirmar se as mídias foram excluídas.',
    );
    // Um retorno só no alerta do topo: o erro novo substitui o sucesso de antes (TELAS-385).
    await expect(page.getByTestId('page-success')).toHaveCount(0);
    await expect(page.getByTestId('page-feedback').locator(':scope > *')).toHaveCount(1);
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => document.activeElement !== document.body))
      .toBe(true);
    expect(await liveAssets(library.id)).toBe(2);
    await page.unrouteAll({ behavior: 'wait' });
  });
});
