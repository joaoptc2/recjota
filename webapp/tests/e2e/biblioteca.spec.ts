import type { Page, TestInfo } from '@playwright/test';
import sharp from 'sharp';
import { DEMO, expect, login, test } from './fixtures';

/**
 * Biblioteca de mídia (Fase B, passo 2), no celular (390 px) e no desktop.
 * Os dois projetos usam a biblioteca do mesmo cliente do seed ao mesmo
 * tempo: cada um trabalha em pastas próprias (nome com o projeto e a hora) e
 * envia imagens de conteúdo próprio (cor e tamanho diferentes = checksum
 * diferente), então um nunca vê nem apaga o que é do outro.
 */

function unique(testInfo: TestInfo, label: string): string {
  return `${label} ${testInfo.project.name} ${Date.now().toString(36)}`;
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
      background: { r: seed % 256, g: (seed * 7) % 256, b: (seed * 13) % 256 },
    },
  })
    .png()
    .toBuffer();
}

async function createFolder(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Nova pasta' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Nome da pasta').fill(name);
  await dialog.getByRole('button', { name: 'Criar pasta' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('page-success')).toHaveText(`Pasta "${name}" criada.`);
}

async function openFolder(page: Page, name: string): Promise<void> {
  await page.getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Pastas' }).getByText(name)).toBeVisible();
  await expect(page).toHaveURL(/[?&]pasta=[0-9A-HJKMNP-TV-Z]{26}/);
}

async function upload(page: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
  await page.locator('input[type="file"]').setInputFiles(file);
}

test('enviar imagem, ver a miniatura na grade, criar pasta, mover, recusar tipo errado e excluir', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const origin = unique(testInfo, 'Origem');
  const target = unique(testInfo, 'Destino');
  const filename = `${unique(testInfo, 'foto').replaceAll(' ', '-')}.png`;
  const seed = Date.now() + (testInfo.project.name === 'mobile' ? 1 : 2);
  const png = await uniquePng(seed);

  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/biblioteca');
  // Owner com vários clientes: abre o primeiro por nome, com o seletor.
  await expect(page.getByText('Acme Café', { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel('Cliente')).toBeVisible();
  await expect(page.getByLabel('Buscar')).toHaveAttribute('placeholder', 'nome do arquivo');
  // A nuvem chega na Fase C: o aviso diz isso, sem botão que não funciona.
  await expect(page.getByTestId('cloud-notice')).toContainText('chega na próxima fase');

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
  // O envio é segurado por 1,5 s para ver o "Enviando…" enquanto dura.
  await page.route('**/api/midia/enviar**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await upload(page, { name: `copia-${filename}`, mimeType: 'image/png', buffer: png });
  await expect(page.getByText('Enviando e gerando miniaturas…')).toBeVisible();
  await page.unroute('**/api/midia/enviar**');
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
  await expect(dialog.getByText(`Excluir ${filename}? Isto não pode ser desfeito.`)).toBeVisible();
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

test('busca sem resultado diz o próximo passo e limpa a busca', async ({ page }, testInfo) => {
  const term = unique(testInfo, 'nada-com-este-nome').replaceAll(' ', '-');
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/biblioteca');
  await page.getByLabel('Buscar').fill(term);
  await expect(page).toHaveURL(new RegExp(`busca=${term}`));
  await expect(page.getByText('Nenhum arquivo encontrado')).toBeVisible();
  // Tipo junto com a busca: o texto usa o nome no plural ("Não há vídeos com ...").
  await page.getByLabel('Tipo').selectOption('video');
  await expect(page).toHaveURL(/tipo=video/);
  await expect(
    page.getByText(`Não há vídeos com "${term}" no nome nesta biblioteca.`),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Limpar a busca' }).click();
  await expect(page).not.toHaveURL(/busca=/);
  await expect(page).not.toHaveURL(/tipo=/);
  // O formulário não remonta: acompanha a URL (campo vazio, tipo "Todos").
  await expect(page.getByLabel('Buscar')).toHaveValue('');
  await expect(page.getByLabel('Tipo')).toHaveValue('todos');
  // Um formulário só, depois de várias trocas de URL (sem cópia velha na tela).
  await expect(page.getByRole('searchbox')).toHaveCount(1);
});

test('buscar mantém o foco e o texto no campo depois da pausa de 300 ms (MIDIA-190)', async ({
  page,
}) => {
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/biblioteca');
  const field = page.getByLabel('Buscar');
  await field.click();
  // Digitação de verdade (tecla a tecla), com uma pausa natural maior que 300 ms no meio.
  await field.pressSequentially('Ação', { delay: 60 });
  await expect(page).toHaveURL((url) => url.searchParams.get('busca') === 'Ação');
  await page.waitForTimeout(800);
  await expect(field).toBeFocused();
  await field.pressSequentially(' Café', { delay: 60 });
  await expect(page).toHaveURL((url) => url.searchParams.get('busca') === 'Ação Café');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Ação Café');
  // Digitação lenta (uma busca por tecla): o foco continua no campo.
  await field.pressSequentially(' x', { delay: 400 });
  await expect(page).toHaveURL((url) => url.searchParams.get('busca') === 'Ação Café x');
  await page.waitForTimeout(500);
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
  const stamp = `${testInfo.project.name}_${Date.now().toString(36)}`;
  const folder = `Campanha_Black_Friday_Stories_Reels_${stamp}_`.padEnd(80, 'x');
  const filename = `Post_Instagram_Black_Friday_Campanha_Final_v3_aprovado_${stamp}.png`;
  const seed = Date.now() + (testInfo.project.name === 'mobile' ? 3 : 4);

  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/biblioteca');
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
  await upload(page, { name: filename, mimeType: 'image/png', buffer: await uniquePng(seed) });
  await expect(page.getByTestId('upload-ok')).toBeVisible();
  await expect(page.getByTestId('media-item').filter({ hasText: filename })).toBeVisible();
  await expectNoHorizontalScroll(page);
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
  const term = `sem_resultado_${stamp}_`.padEnd(100, 'y');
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

test('criador não vê "Excluir" nem o aviso da nuvem; usuário do portal volta para /portal', async ({
  page,
}) => {
  await login(page, DEMO.criador.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/biblioteca');
  await expect(page.getByText('Enviar arquivos', { exact: true })).toBeVisible();
  await expect(page.getByTestId('cloud-notice')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Excluir', exact: true })).toHaveCount(0);

  await page.context().clearCookies();
  await login(page, DEMO.acmeAdmin.email);
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto('/painel/biblioteca');
  await expect(page).toHaveURL(/\/portal$/);
});
