import { readFile } from 'node:fs/promises';
import type { Download, Locator, Page } from '@playwright/test';
import { clientUser } from './approval-helpers';
import { textContrast } from './contrast-helpers';
import { expect, isMobile, login, test, waitForHydration } from './fixtures';
import { expectFitsPhone, expectImagesLoaded, seedGallery } from './gallery-helpers';
import { planningClient, suffix, withDatabase } from './planning-helpers';

/**
 * O que faltava nos e2e das galerias (polimento da Fase 2; ESPEC-FASES-2-4 F.10), no celular
 * (390 px e 320 px) e no desktop:
 * - o link do cliente com a galeria **entregue**: o download de cada foto (pela grade e pela foto
 *   ampliada, o original byte a byte) e o .zip pedido ali, com a espera do `DeliveredPanel` (a
 *   página se relê sozinha até o arquivo ficar pronto, sem recarregar);
 * - o link de **quem só sugere**: "Sugerir"/"Sugerida" na foto ampliada, os botões só com ícone
 *   com o nome ao parar o mouse (`title`), e quem decide vendo a sugestão e o filtro "Sugeridas";
 * - o **contraste AA** (4,5:1) das peças novas, no claro e no escuro: o cartão do portal e a capa
 *   sem foto ("Prévia indisponível"), os chips (filtros e "Destaque") e a barra do visualizador.
 */

const AA = 4.5;

async function savedBytes(download: Download): Promise<Buffer> {
  return readFile(await download.path());
}

/** Entra pelo link sem PIN ("Ver as fotos") e espera a grade. */
async function enterGallery(page: Page, token: string): Promise<void> {
  await page.goto(`/galeria/${token}`);
  const see = page.getByRole('button', { name: 'Ver as fotos' });
  await waitForHydration(see);
  await see.click();
  await expect(page.getByTestId('viewer-grid')).toBeVisible();
}

/** Os botões só com ícone da foto ampliada têm `title` igual ao nome (convenção do MANUAL). */
async function expectIconButtonsTitled(lightbox: Locator): Promise<void> {
  for (const name of ['Fechar a foto', 'Foto anterior', 'Próxima foto']) {
    await expect(lightbox.getByRole('button', { name, exact: true })).toHaveAttribute(
      'title',
      name,
    );
  }
}

/**
 * Contraste AA no claro e no escuro (o tema segue o sistema enquanto nada foi escolhido). Os chips
 * têm `transition` nas cores: logo depois da troca de tema a cor ainda está no meio do caminho, então
 * a medida espera a cor final (o poll só passa se ela chegar a 4,5:1).
 * Antes de medir, o mouse sai de cima de tudo (canto 0,0): o último clique deixa o ponteiro parado
 * sobre um filtro ou botão, e a medida passaria a valer para a cor do `:hover` daquela peça, não
 * para a cor de repouso que todo mundo vê. Cada alvo continua tendo de chegar a 4,5:1 nos dois temas.
 */
async function expectReadable(page: Page, targets: Array<[string, Locator]>): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.mouse.move(0, 0);
    for (const [label, locator] of targets) {
      await expect(locator, `${label} (${scheme})`).toBeVisible();
      await expect
        .poll(() => textContrast(locator), { message: `${label} (${scheme})`, timeout: 3_000 })
        .toBeGreaterThanOrEqual(AA);
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

test('galeria entregue pelo link: baixar cada foto (grade e foto ampliada) e o .zip, com a página esperando o arquivo sozinha, sem recarregar', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const tag = suffix();
  const client = await planningClient(`Galeria entregue ${tag}`, []);
  const gallery = await seedGallery({
    clientId: client.id,
    tag,
    status: 'delivered',
    reviewers: [{ name: `Dra. Ana ${tag}` }],
  });
  await enterGallery(page, gallery.token as string);

  const delivery = page.getByTestId('viewer-delivery');
  await expect(
    delivery.getByRole('heading', { name: 'Suas fotos estão liberadas.' }),
  ).toBeVisible();
  await expect(delivery).toContainText('No celular, baixe foto por foto');
  await expect(page.getByTestId('viewer-download')).toHaveCount(3);
  // Entregue: sem coração, sem envio e sem a barra da escolha.
  await expect(page.getByTestId('viewer-heart')).toHaveCount(0);
  await expect(page.getByTestId('viewer-bar')).toHaveCount(0);
  await expectImagesLoaded(page, '[data-testid="viewer-grid"] img');
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }

  // Baixar pela grade: o original byte a byte, com o nome do arquivo.
  const [first] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByTestId('viewer-item')
      .filter({ hasText: 'IMG_0001.jpg' })
      .getByTestId('viewer-download')
      .click(),
  ]);
  expect(first.suggestedFilename()).toBe('IMG_0001.jpg');
  expect((await savedBytes(first)).equals(gallery.items[0]?.original ?? Buffer.alloc(0))).toBe(
    true,
  );

  // Baixar pela foto ampliada: "Baixar" ali também entrega o original; os botões só com ícone
  // dizem o nome ao parar o mouse; Esc fecha e o foco volta à foto que abriu.
  const opener = page.getByRole('button', { name: 'Ampliar foto 2, IMG_0002.jpg' });
  await waitForHydration(opener);
  await opener.click();
  const lightbox = page.getByTestId('viewer-lightbox');
  await expect(lightbox.getByRole('heading', { name: 'Foto 2 de 3' })).toBeVisible();
  await expectIconButtonsTitled(lightbox);
  await expect(lightbox.getByTestId('viewer-lightbox-toggle')).toHaveCount(0);
  const [second] = await Promise.all([
    page.waitForEvent('download'),
    lightbox.getByRole('link', { name: 'Baixar' }).click(),
  ]);
  expect(second.suggestedFilename()).toBe('IMG_0002.jpg');
  expect((await savedBytes(second)).equals(gallery.items[1]?.original ?? Buffer.alloc(0))).toBe(
    true,
  );
  await page.keyboard.press('Escape');
  await expect(lightbox).toHaveCount(0);
  await expect(opener).toBeFocused();

  // O .zip: pedido aqui; o aviso diz que está sendo preparado e a página se relê sozinha (o
  // DeliveredPanel, a cada 15 s) até o link aparecer. Um marcador na janela prova que não houve
  // recarga da página no meio.
  await page.evaluate(() => {
    (window as unknown as { __semRecarga?: boolean }).__semRecarga = true;
  });
  const zipButton = page.getByTestId('viewer-zip');
  await waitForHydration(zipButton);
  await expect(zipButton).toContainText('Baixar todas (.zip');
  await zipButton.click();
  // O aviso "Estamos preparando o arquivo" é passageiro: se o worker monta o .zip antes da
  // releitura que segue o pedido, o link pronto aparece direto e o aviso some (ou nem chega a ser
  // visto). Vale um ou outro; um erro do pedido (ex.: "O servidor está sem espaço…") não é nenhum
  // dos dois e reprova aqui. `first()`: por um instante os dois podem estar na tela juntos.
  const preparing = page
    .getByTestId('viewer-zip-status')
    .filter({ hasText: 'Estamos preparando o arquivo' });
  const ready = page.getByTestId('viewer-zip-ready');
  await expect(
    preparing.or(ready).first(),
    'o aviso de preparo ou o link pronto, não um erro do pedido',
  ).toBeVisible();
  await expect(ready).toBeVisible({ timeout: 90_000 });
  expect(
    await page.evaluate(() => (window as unknown as { __semRecarga?: boolean }).__semRecarga),
  ).toBe(true);
  await expect(page.getByTestId('viewer-zip-status')).toHaveCount(0);
  const [zip] = await Promise.all([page.waitForEvent('download'), ready.click()]);
  expect(await zip.failure()).toBeNull();
  const zipBytes = await savedBytes(zip);
  expect(zipBytes.subarray(0, 2).toString('latin1')).toBe('PK');
  for (const filename of gallery.filenames) {
    expect(zipBytes.includes(Buffer.from(filename.replace(/\.jpg$/, '')))).toBe(true);
  }
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
});

test('link de quem só sugere: "Sugerir" na foto ampliada (com estado), nome dos botões ao parar o mouse, foco de volta; quem decide vê a sugestão e o filtro "Sugeridas"; chips e barra com contraste AA', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const tag = suffix();
  const client = await planningClient(`Galeria sugestão ${tag}`, []);
  const gallery = await seedGallery({
    clientId: client.id,
    tag,
    reviewers: [{ name: `Dra. Ana ${tag}` }, { name: `Júlia ${tag}`, role: 'reviewer' }],
  });
  // A primeira foto como destaque: o chip "Destaque" aparece na grade.
  await withDatabase((db) =>
    db.query('update gallery_items set highlighted = true where id = $1', [gallery.items[0]?.id]),
  );

  await enterGallery(page, gallery.tokens[1] as string);
  await expect(page.getByTestId('viewer-suggester')).toContainText(
    'Quem envia a escolha é Dra. Ana.',
  );
  await expect(page.getByTestId('viewer-send')).toHaveCount(0);

  const opener = page.getByRole('button', { name: 'Ampliar foto 2, IMG_0002.jpg' });
  await waitForHydration(opener);
  await opener.click();
  const lightbox = page.getByTestId('viewer-lightbox');
  await expect(lightbox.getByRole('heading', { name: 'Foto 2 de 3' })).toBeVisible();
  await expectIconButtonsTitled(lightbox);
  // Quem sugere não tem "Incluir"; o botão é "Sugerir", com o estado.
  const toggle = lightbox.getByTestId('viewer-lightbox-toggle');
  await expect(toggle).toHaveText('Sugerir');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  // A foto não passa por cima do botão nem do nome (com o pedido de ajuste embaixo, no desktop a
  // área da foto encolhia e a foto cobria os controles).
  const photo = lightbox.getByRole('img', { name: 'Foto 2, IMG_0002.jpg' });
  await expect
    .poll(() => photo.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBeGreaterThan(0);
  const photoBox = await photo.boundingBox();
  const nameBox = await lightbox.getByTestId('viewer-lightbox-name').boundingBox();
  expect(photoBox !== null && nameBox !== null && photoBox.y + photoBox.height <= nameBox.y).toBe(
    true,
  );
  await toggle.click();
  await expect(toggle).toHaveText('Sugerida');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  // Fechar pelo X (só ícone): o foco volta à foto que abriu, e a grade mostra a sugestão.
  await lightbox.getByRole('button', { name: 'Fechar a foto', exact: true }).click();
  await expect(lightbox).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(page.getByRole('button', { name: 'Sugerir IMG_0002.jpg' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }

  // Chips (filtros, o ativo e um inativo; "Destaque") e a barra do visualizador: AA nos dois temas.
  const filters = page.getByRole('navigation', { name: 'Filtrar fotos' });
  await expectReadable(page, [
    ['filtro ativo', filters.locator('a[aria-current="page"]')],
    ['filtro inativo', filters.getByRole('link', { name: /^Destaques/ })],
    ['chip Destaque', page.getByTestId('viewer-highlight')],
    ['contador da barra', page.getByTestId('viewer-counter')],
    ['texto da barra', page.getByTestId('viewer-bar').getByText(/Quem envia a escolha é/)],
  ]);

  // Quem decide (outro link, no mesmo aparelho): vê quem sugeriu e o filtro "Sugeridas (1)".
  await enterGallery(page, gallery.tokens[0] as string);
  const suggested = page
    .getByTestId('viewer-item')
    .filter({ hasText: 'IMG_0002.jpg' })
    .getByTestId('viewer-suggested-by');
  await expect(suggested).toHaveText('Júlia sugeriu');
  const suggestedFilter = page
    .getByRole('navigation', { name: 'Filtrar fotos' })
    .getByRole('link', { name: 'Sugeridas (1)' });
  await expect(suggestedFilter).toBeVisible();
  await suggestedFilter.click();
  await expect(page).toHaveURL(/filtro=sugeridas/);
  await expect(page.getByTestId('viewer-item')).toHaveCount(1);
  await expect(page.getByTestId('viewer-item')).toContainText('IMG_0002.jpg');
  await expectReadable(page, [
    ['quem sugeriu', suggested],
    ['botão de envio', page.getByTestId('viewer-send')],
  ]);
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
});

test('portal: cartão da galeria e capa sem foto ("Prévia indisponível") com contraste AA no claro e no escuro, sem rolagem lateral', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Fotos capa ${tag}`, []);
  const admin = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Marina ${tag}`,
    tag,
  });
  const gallery = await seedGallery({
    clientId: client.id,
    tag,
    reviewers: [{ userId: admin.id, name: admin.name }],
  });
  // Sem grade pronta em nenhuma foto: a capa fica com a reserva "Prévia indisponível".
  await withDatabase((db) =>
    db.query('update gallery_items set grid_path = null where gallery_id = $1', [gallery.id]),
  );

  await login(page, admin.email);
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto('/portal/galerias');
  await expect(page.getByRole('heading', { level: 1, name: 'Fotos' })).toBeVisible();
  const card = page.getByTestId('portal-gallery-card').filter({ hasText: gallery.title });
  await expect(card).toBeVisible();
  const cover = card.getByText('Prévia indisponível');
  await expect(cover).toBeVisible();
  await expect(card.locator('img')).toHaveCount(0);
  await expectReadable(page, [
    ['título do cartão', card.getByText(gallery.title, { exact: true })],
    ['situação', card.getByText('Aguardando escolha')],
    ['fotos', card.getByText('3 fotos')],
    ['contador e prazo', card.getByText(/0 de 2 incluídas/)],
    ['capa sem foto', cover],
  ]);
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
});
