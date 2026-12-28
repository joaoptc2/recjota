import { readFile } from 'node:fs/promises';
import type { Download, Page } from '@playwright/test';
import { DEMO, expect, isMobile, login, test, waitForHydration } from './fixtures';
import { expectFitsPhone, seedGallery, uniqueJpeg, uniquePng } from './gallery-helpers';
import {
  expectNoHorizontalOverflow,
  planningClient,
  suffix,
  withDatabase,
} from './planning-helpers';

/**
 * A agência nas galerias (G9/G11; ESPEC-FASES-2-4, F.2.1, F.6.1 e F.10), no celular (390 px) e no
 * desktop:
 *
 * - pela tela, com as provas feitas pelo worker: criar a galeria, enviar fotos, prévias prontas,
 *   trocar a marca d'água (prévia numa foto da galeria; as provas são refeitas), adicionar quem
 *   decide, publicar, copiar e gerar o link da pessoa (o link nunca vem no HTML: copiar busca no
 *   clique; o link novo aparece uma vez), registrar a escolha que chegou por mensagem e o
 *   comprovante;
 * - numa galeria aberta (gravada no banco, com os originais no disco): "Copiar nomes para o
 *   Lightroom" (`navigator.clipboard`), "Baixar CSV", "Reabrir seleção" com motivo e a rodada 2,
 *   "Enviar fotos editadas" (pareadas pelo nome), "Liberar download" e o .zip montado pelo worker;
 * - o criador vê a galeria sem compartilhar nem liberar ("Peça a um gestor…"); a galeria de um
 *   cliente que não é dele dá 403 e a inexistente, 404.
 */

async function openTab(page: Page, label: string, aba: string): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Seções da galeria' })
    .getByRole('link', { name: label })
    .click();
  await expect(page.getByTestId(`gallery-tab-${aba}`)).toBeVisible();
}

async function savedBytes(download: Download): Promise<Buffer> {
  return readFile(await download.path());
}

function galleryUlidOf(page: Page): string {
  const match = new URL(page.url()).pathname.match(/\/painel\/galerias\/([0-9A-HJKMNP-TV-Z]{26})/);
  if (match?.[1] === undefined) {
    throw new Error(`fora da página da galeria: ${page.url()}`);
  }
  return match[1];
}

/** As provas de todas as fotos estão prontas e com a marca atual da galeria. */
async function proofsCurrent(galleryUlid: string): Promise<boolean> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ stale: string; total: string }>(
      `select count(*) filter (where i.proof_status <> 'ready'
                 or i.proof_watermark_hash is distinct from g.watermark_hash) as stale,
              count(*) as total
         from gallery_items i join galleries g on g.id = i.gallery_id
        where g.ulid = $1`,
      [galleryUlid],
    );
    return Number(rows[0]?.total) > 0 && Number(rows[0]?.stale) === 0;
  });
}

test('agência cria a galeria, envia fotos, troca a marca d’água, adiciona quem decide, publica, copia o link e registra a escolha', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const tag = suffix();
  const client = await planningClient(`Galeria e2e ${tag}`);
  const title = `Ensaio da clínica ${tag}`;
  const person = `Dra. Ana ${tag}`;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL });

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);

  // Menu: "Galerias" logo depois de "Biblioteca".
  if (isMobile(page)) {
    const open = page.getByRole('button', { name: 'Abrir menu' });
    await waitForHydration(open);
    await open.click();
    const menu = page.getByRole('dialog').getByRole('navigation', { name: 'Menu' });
    await expect(menu.getByRole('link', { name: 'Galerias', exact: true })).toHaveAttribute(
      'href',
      '/painel/galerias',
    );
    await page.keyboard.press('Escape');
  } else {
    const nav = page.getByRole('navigation', { name: 'Navegação principal' });
    await expect(nav.getByRole('link', { name: 'Galerias', exact: true })).toHaveAttribute(
      'href',
      '/painel/galerias',
    );
  }

  // Lista do cliente vazia: o estado vazio leva a "Nova galeria" com o cliente escolhido.
  await page.goto(`/painel/galerias?cliente=${client.ulid}`);
  const empty = page.getByTestId('galleries-empty');
  await expect(empty).toContainText(`Nenhuma galeria de ${client.name} ainda`);
  await empty.getByRole('link', { name: 'Nova galeria' }).click();
  await expect(page).toHaveURL(new RegExp(`/painel/galerias/nova\\?cliente=${client.ulid}`));
  const titleField = page.getByLabel('Título');
  await waitForHydration(titleField);
  await titleField.fill(title);
  await expect(page.getByLabel('Prazo para escolher')).not.toHaveValue('');
  await page.getByRole('button', { name: 'Criar galeria' }).click();
  await expect(page).toHaveURL(/\/painel\/galerias\/[0-9A-HJKMNP-TV-Z]{26}(\?.*)?$/);
  const galleryUlid = galleryUlidOf(page);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(page.getByTestId('gallery-header')).toContainText('Rascunho');
  await expect(page.getByTestId('gallery-tab-fotos')).toContainText('Nenhuma foto ainda');
  if (isMobile(page)) {
    await expectNoHorizontalOverflow(page);
  }

  // Fotos: duas pelo envio direto; a prova com a marca chega pelo worker (a aba se atualiza).
  const input = page.getByTestId('gallery-tab-fotos').locator('input[type="file"]');
  await waitForHydration(input);
  await input.setInputFiles([
    { name: `IMG_0001_${tag}.png`, mimeType: 'image/png', buffer: await uniquePng() },
    { name: `IMG_0002_${tag}.png`, mimeType: 'image/png', buffer: await uniquePng() },
  ]);
  await expect(page.getByTestId('upload-ok')).toHaveCount(2, { timeout: 30_000 });
  const items = page.getByTestId('gallery-item');
  await expect(items).toHaveCount(2, { timeout: 30_000 });
  for (const item of await items.all()) {
    await expect(item.locator('img')).toBeVisible({ timeout: 60_000 });
    await expect
      .poll(() => item.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth), {
        timeout: 15_000,
      })
      .toBeGreaterThan(0);
  }
  await expect(page.getByTestId('gallery-header')).toContainText('2 fotos');
  await expect.poll(() => proofsCurrent(galleryUlid), { timeout: 60_000 }).toBe(true);

  // Marca d'água: a prévia numa foto da galeria (montada pelo servidor, sem gravar) e, ao salvar,
  // as provas refeitas com a marca nova pelo worker (as anteriores ficam no ar enquanto isso).
  await openTab(page, 'Configurações', 'configuracoes');
  const watermark = page.getByTestId('watermark-form');
  const text = watermark.getByRole('textbox', { name: 'Texto' });
  await waitForHydration(text);
  await text.fill(`PROVA ${tag}`);
  const preview = watermark.getByRole('img', {
    name: "Prévia da marca d'água numa foto da galeria",
  });
  await expect(preview).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth), {
      timeout: 15_000,
    })
    .toBeGreaterThan(0);
  await watermark.getByRole('button', { name: "Salvar marca d'água" }).click();
  await expect(page.getByText("Marca d'água salva.")).toBeVisible();
  await expect.poll(() => proofsCurrent(galleryUlid), { timeout: 60_000 }).toBe(true);
  if (isMobile(page)) {
    await expectNoHorizontalOverflow(page);
  }

  // Pessoas: quem decide, sem e-mail (o link sai na publicação).
  await openTab(page, 'Pessoas', 'pessoas');
  const nameField = page.getByTestId('reviewer-form').getByLabel('Nome');
  await waitForHydration(nameField);
  await nameField.fill(person);
  await expect(page.getByLabel('Decide e envia a escolha')).toBeChecked();
  await page.getByRole('button', { name: 'Adicionar pessoa' }).click();
  const row = page.getByTestId('gallery-person').filter({ hasText: person });
  await expect(row).toBeVisible();
  await expect(row).toContainText('O link sai quando a galeria for publicada');

  // Publicar: a situação muda para "Aguardando escolha".
  const publish = page
    .getByTestId('gallery-publish')
    .getByRole('button', { name: 'Publicar galeria' });
  await waitForHydration(publish);
  await publish.click();
  await expect(page.getByTestId('gallery-header')).toContainText('Aguardando escolha');
  await expect(page.getByTestId('gallery-publish')).toHaveCount(0);

  // Copiar o link: buscado no clique, nunca presente no HTML da página.
  await expect(row).toContainText('Link ativo');
  expect(await page.content()).not.toMatch(/\/galeria\/[A-Za-z0-9]{32,}/);
  const copy = row.getByRole('button', { name: `Copiar link de ${person}` });
  await waitForHydration(copy);
  await copy.click();
  await expect(row.getByText('Link copiado. Mande só para esta pessoa.')).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toMatch(/\/galeria\/[A-Za-z0-9]{32,}$/);

  // Gerar link novo: aparece uma vez, diferente do anterior.
  await row.getByRole('button', { name: 'Gerar link novo' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Gerar link novo' }).click();
  const issued = row.getByTestId('issued-gallery-link');
  await expect(issued).toContainText('/galeria/');
  const fresh = (await issued.locator('p.font-mono').textContent())?.trim() ?? '';
  expect(fresh).toMatch(/\/galeria\/[A-Za-z0-9]{32,}$/);
  expect(fresh).not.toBe(copied);
  if (isMobile(page)) {
    await expectNoHorizontalOverflow(page);
  }

  // Escolha: ainda não chegou; a agência registra a que veio por mensagem.
  await openTab(page, 'Escolha', 'escolha');
  await expect(page.getByText('A escolha ainda não chegou')).toBeVisible();
  const register = page.getByRole('button', { name: 'Registrar escolha pela agência' });
  await waitForHydration(register);
  await register.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Fotos escolhidas (números ou nomes)').fill('1, 9');
  await dialog.getByLabel('Motivo do registro').fill('A cliente mandou a lista pelo WhatsApp.');
  await dialog.getByRole('button', { name: 'Registrar escolha' }).click();
  // Número que não existe: o que aconteceu e o que fazer, com o texto de volta no campo.
  await expect(dialog.getByText('Não achamos esta foto na galeria: 9.')).toBeVisible();
  await expect(dialog.getByLabel('Fotos escolhidas (números ou nomes)')).toHaveValue('1, 9');
  // Pelo nome (o número segue a ordem de chegada do envio, que varia entre execuções).
  await dialog.getByLabel('Fotos escolhidas (números ou nomes)').fill(`IMG_0001_${tag}`);
  await dialog.getByRole('button', { name: 'Registrar escolha' }).click();
  await expect(dialog).toBeHidden();
  const submission = page.getByTestId('gallery-submission');
  await expect(submission).toContainText('A agência registrou 1 foto');
  await expect(submission).toContainText(
    'Motivo do registro: A cliente mandou a lista pelo WhatsApp.',
  );
  await expect(page.getByTestId('gallery-header')).toContainText('Escolha enviada');
  if (isMobile(page)) {
    await expectNoHorizontalOverflow(page);
  }

  // Comprovante imprimível da rodada.
  await submission.getByRole('link', { name: 'Ver comprovante' }).click();
  await expect(page).toHaveURL(/\/comprovante\/1$/);
  const receipt = page.getByTestId('gallery-receipt');
  await expect(receipt).toContainText('COMPROVANTE DA ESCOLHA · RODADA 1');
  await expect(receipt).toContainText(`IMG_0001_${tag}.png`);
  await expect(page.getByRole('button', { name: 'Imprimir ou salvar em PDF' })).toBeVisible();

  // A lista do cliente mostra a galeria com a situação em texto.
  await page.goto(`/painel/galerias?cliente=${client.ulid}`);
  const card = page.getByTestId('gallery-list').locator('article').filter({ hasText: title });
  await expect(card).toContainText('Escolha enviada');
  if (isMobile(page)) {
    await expectNoHorizontalOverflow(page);
  }
});

test('agência: escolha registrada, Lightroom, CSV, reabrir com motivo, rodada 2, fotos editadas pareadas pelo nome, liberar download e o .zip', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(150_000);
  const tag = suffix();
  const client = await planningClient(`Entrega e2e ${tag}`);
  const gallery = await seedGallery({
    clientId: client.id,
    tag,
    title: `Sessão de entrega ${tag}`,
    reviewers: [{ name: `Dra. Ana ${tag}` }],
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL });
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);

  // A escolha que chegou por mensagem, pelos números (a ordem das fotos é a gravada).
  await page.goto(`/painel/galerias/${gallery.ulid}?aba=escolha`);
  await expect(page.getByTestId('gallery-tab-escolha')).toBeVisible();
  const register = page.getByRole('button', { name: 'Registrar escolha pela agência' });
  await waitForHydration(register);
  await register.click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Fotos escolhidas (números ou nomes)').fill('1');
  await dialog.getByLabel('Motivo do registro').fill('Escolha mandada por mensagem.');
  await dialog.getByRole('button', { name: 'Registrar escolha' }).click();
  await expect(dialog).toBeHidden();
  const submission = page.getByTestId('gallery-submission');
  await expect(submission).toContainText('ESCOLHA · RODADA 1');
  await expect(submission).toContainText('A agência registrou 1 foto');

  // Copiar nomes para o Lightroom: os nomes sem extensão, copiados no clique, com onde colar.
  const lightroom = page.getByTestId('copy-lightroom');
  await waitForHydration(lightroom);
  await lightroom.click();
  await expect(page.getByText('1 nome copiado. No Lightroom:')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('IMG_0001');

  // Baixar CSV: com BOM e ponto e vírgula (abre certo no Excel em pt-BR), uma linha por foto.
  const [csv] = await Promise.all([
    page.waitForEvent('download'),
    submission.getByRole('link', { name: 'Baixar CSV' }).click(),
  ]);
  expect(await csv.failure()).toBeNull();
  // O nome vem do Content-Disposition (o ASCII e o `filename*` em UTF-8, com o "ã" de "Sessão").
  // O Chromium headless do e2e sugere "download" quando o `filename*` tem acento (o navegador de
  // verdade usa o nome), então o nome é conferido no cabeçalho.
  const csvHead = await page.request.get(csv.url());
  expect(csvHead.headers()['content-disposition']).toBe(
    `attachment; filename="Escolha - Entrega e2e ${tag} - Sessao de entrega ${tag}.csv"; filename*=UTF-8''Escolha%20-%20Entrega%20e2e%20${tag}%20-%20Sess%C3%A3o%20de%20entrega%20${tag}.csv`,
  );
  expect(csvHead.headers()['cache-control']).toBe('no-store');
  const csvText = (await savedBytes(csv)).toString('utf8');
  expect(csvText.charCodeAt(0)).toBe(0xfeff);
  const csvLines = csvText.slice(1).split(/\r?\n/);
  expect(csvLines[0]).toBe('Número;Arquivo;Escolhida;"Sugerida por";Liberada;"Pedidos de ajuste"');
  // Uma linha por foto da galeria: a escolhida com "Sim", as outras com "Não".
  expect(csvLines.find((line) => line.includes('IMG_0001.jpg'))).toMatch(/;Sim;/);
  expect(csvLines.find((line) => line.includes('IMG_0002.jpg'))).toMatch(/;Não;/);

  // Reabrir seleção: o motivo (o cliente vê), a galeria volta a "Aguardando escolha".
  const reopen = submission.getByRole('button', { name: 'Reabrir seleção' });
  await waitForHydration(reopen);
  await reopen.click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Motivo (o cliente vai ver)').fill('Faltou escolher a foto 2.');
  await dialog.getByRole('button', { name: 'Reabrir seleção' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('gallery-header')).toContainText('Aguardando escolha');
  await expect(submission).toContainText('Faltou escolher a foto 2.');

  // Rodada 2: as duas fotos, pelo nome; a rodada 1 fica embaixo, com o comprovante.
  await register.click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Fotos escolhidas (números ou nomes)').fill('IMG_0001 IMG_0002');
  await dialog.getByLabel('Motivo do registro').fill('A cliente completou por mensagem.');
  await dialog.getByRole('button', { name: 'Registrar escolha' }).click();
  await expect(dialog).toBeHidden();
  await expect(submission).toContainText('ESCOLHA · RODADA 2');
  await expect(submission).toContainText('A agência registrou 2 fotos');
  await expect(page.getByRole('link', { name: 'Ver comprovante da rodada 1' })).toBeVisible();
  if (isMobile(page)) {
    await expectNoHorizontalOverflow(page);
  }

  // Entrega: a editada com o mesmo nome da foto original se junta sozinha.
  await openTab(page, 'Entrega', 'entrega');
  const delivery = page.getByTestId('gallery-tab-entrega');
  await expect(delivery).toContainText('0 DE 3 LIBERADAS · 0 EDITADAS');
  const finals = delivery.locator('input[type="file"]');
  await waitForHydration(finals);
  await finals.setInputFiles([
    { name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: await uniqueJpeg() },
  ]);
  await expect(page.getByTestId('upload-ok')).toHaveCount(1, { timeout: 30_000 });
  await expect(delivery).toContainText('Editada: IMG_0001.jpg', { timeout: 15_000 });
  await expect(delivery).toContainText('0 DE 3 LIBERADAS · 1 EDITADA');

  // Liberar download: as escolhidas (2), dentro do pacote, sem pedir motivo.
  const release = delivery.getByRole('button', { name: 'Liberar download' });
  await waitForHydration(release);
  await release.click();
  dialog = page.getByRole('dialog', { name: 'Liberar download' });
  await expect(dialog.getByLabel('As escolhidas (2)')).toBeChecked();
  await expect(dialog).toContainText('2 FOTOS A LIBERAR');
  await expect(dialog.getByTestId('release-unpaid')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Liberar download' }).click();
  await expect(dialog).toBeHidden();
  await expect(delivery).toContainText('2 DE 3 LIBERADAS · 1 EDITADA');
  await expect(page.getByTestId('gallery-header')).toContainText('Entregue');
  if (isMobile(page)) {
    await expectNoHorizontalOverflow(page);
  }

  // O .zip das liberadas: montado pelo worker; a aba se atualiza sozinha até o link aparecer.
  const zipCard = page.getByTestId('gallery-zip');
  await zipCard.getByRole('button', { name: 'Preparar .zip' }).click();
  const zipLink = zipCard.getByRole('link', { name: /^Baixar \.zip/ });
  await expect(zipLink).toBeVisible({ timeout: 60_000 });
  const [zip] = await Promise.all([page.waitForEvent('download'), zipLink.click()]);
  expect(await zip.failure()).toBeNull();
  // O nome do anexo (o Chromium headless não usa o `filename*` com acento; ver o CSV acima).
  const zipHead = await page.request.head(zip.url());
  expect(zipHead.status()).toBe(200);
  expect(zipHead.headers()['content-disposition']).toMatch(/^attachment; filename=".+\.zip"/);
  const zipBytes = await savedBytes(zip);
  expect(zipBytes.subarray(0, 2).toString('latin1')).toBe('PK');
  expect(zipBytes.includes(Buffer.from('IMG_0001'))).toBe(true);
  expect(zipBytes.includes(Buffer.from('IMG_0002'))).toBe(true);
  expect(zipBytes.includes(Buffer.from('IMG_0003'))).toBe(false);
});

test('criador vê a galeria sem compartilhar nem liberar: "Peça a um gestor…" em Pessoas e Entrega', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Galeria criador ${tag}`);
  const person = `Dra. Ana ${tag}`;
  const gallery = await seedGallery({
    clientId: client.id,
    tag,
    title: `Ensaio do criador ${tag}`,
    reviewers: [{ name: person }],
  });
  await login(page, DEMO.criador.email);
  await expect(page).toHaveURL(/\/painel$/);

  await page.goto(`/painel/galerias/${gallery.ulid}?aba=pessoas`);
  const people = page.getByTestId('gallery-tab-pessoas');
  await expect(people).toContainText('Peça a um gestor para publicar e enviar o link.');
  await expect(people.getByTestId('gallery-person').filter({ hasText: person })).toBeVisible();
  await expect(people.getByRole('button', { name: `Copiar link de ${person}` })).toHaveCount(0);
  await expect(people.getByRole('button', { name: 'Adicionar pessoa' })).toHaveCount(0);
  if (isMobile(page)) {
    await expectNoHorizontalOverflow(page);
  }

  await openTab(page, 'Escolha', 'escolha');
  await expect(page.getByRole('button', { name: 'Registrar escolha pela agência' })).toHaveCount(0);

  await openTab(page, 'Entrega', 'entrega');
  const delivery = page.getByTestId('gallery-tab-entrega');
  await expect(delivery).toContainText('Peça a um gestor para liberar o download.');
  await expect(delivery.getByRole('button', { name: 'Liberar download' })).toHaveCount(0);
  if (isMobile(page)) {
    await expectNoHorizontalOverflow(page);
  }
});

test('título e nome de pessoa longos sem espaço: nenhuma aba da galeria rola de lado (390 e 320 px) (G13-06)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Galeria título longo ${tag}`);
  const longTitle = `Sessao_${'X'.repeat(90)}${tag}`;
  const gallery = await seedGallery({
    clientId: client.id,
    tag,
    title: longTitle,
    reviewers: [{ name: `Dra_${'Z'.repeat(90)}${tag}` }],
  });
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  for (const aba of ['fotos', 'pessoas', 'escolha', 'entrega', 'atividade', 'configuracoes']) {
    await page.goto(`/painel/galerias/${gallery.ulid}?aba=${aba}`);
    await expect(page.getByTestId(`gallery-tab-${aba}`)).toBeVisible();
    await expectFitsPhone(page);
  }
});

test('criador não abre a galeria de um cliente que não é dele (403) e a inexistente dá 404', async ({
  page,
}) => {
  const tag = suffix();
  // Cliente sem o criador do seed: só o gestor está vinculado.
  const foreign = await planningClient(`Galeria alheia ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/galerias/nova?cliente=${foreign.ulid}`);
  const titleField = page.getByLabel('Título');
  await waitForHydration(titleField);
  await titleField.fill(`Só do gestor ${tag}`);
  await page.getByRole('button', { name: 'Criar galeria' }).click();
  await expect(page).toHaveURL(/\/painel\/galerias\/[0-9A-HJKMNP-TV-Z]{26}/);
  const galleryPath = new URL(page.url()).pathname;

  await page.context().clearCookies();
  await login(page, DEMO.criador.email);
  await expect(page).toHaveURL(/\/painel$/);
  const denied = await page.goto(galleryPath);
  expect(denied?.status()).toBe(403);
  await expect(page).toHaveTitle('Você não tem acesso a isto — Agência Demo');
  const missing = await page.goto('/painel/galerias/01JZZZZZZZZZZZZZZZZZZZZZZZ');
  expect(missing?.status()).toBe(404);
  await expect(page).toHaveTitle('Página não encontrada — Agência Demo');
});
