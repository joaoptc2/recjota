import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Download, Page } from '@playwright/test';
import { strokeContrast } from './contrast-helpers';
import { expect, isMobile, test, waitForHydration } from './fixtures';
import {
  expectFitsPhone,
  expectImagesLoaded,
  GALLERY_PIN,
  releaseGalleryItems,
  seedGallery,
} from './gallery-helpers';
import { planningClient, suffix } from './planning-helpers';

/**
 * Quem escolhe as fotos pelo link (G10/G11; ESPEC-FASES-2-4 F.2.3, F.6 e F.10), no celular (390 px
 * e 320 px) e no desktop: o link pessoal com PIN (errado e certo), os filtros no endereço, o
 * coração com nome, estado, 44 px e contraste sobre a foto, o contador anunciado, o aviso do preço
 * antes da primeira foto extra, a foto ampliada pelo teclado (setas, Esc, foco de volta), o pedido
 * de ajuste por atalho, a revisão com o "de acordo" das extras, a escolha travada e, depois da
 * liberação, o download da foto (o original, byte a byte) e o .zip montado pelo worker. Também:
 * quem só sugere (sem envio), sem conexão (o botão volta ao que era, com o aviso), e as telas de
 * galeria encerrada, link desativado e link inexistente. O portal fica em galeria-portal.spec.ts.
 */

async function savedBytes(download: Download): Promise<Buffer> {
  const path = await download.path();
  return readFile(path);
}

const heart = (page: Page, filename: string) =>
  page.getByRole('button', { name: `Incluir ${filename} na escolha` });

test('cliente abre o link, erra e acerta o PIN, filtra, escolhe com o coração, é avisado da foto extra, amplia pelo teclado, pede ajuste, envia, vê a escolha travada e, liberada, baixa a foto e o .zip', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const tag = suffix();
  const client = await planningClient(`Galeria cliente ${tag}`, []);
  const gallery = await seedGallery({
    clientId: client.id,
    tag,
    pin: GALLERY_PIN,
    reviewers: [{ name: `Dra. Ana ${tag}` }],
  });
  const token = gallery.token as string;

  await page.goto(`/galeria/${token}`);
  // Título genérico (sem nome nem valor: é o que a prévia do WhatsApp mostra), sem índice.
  await expect(page).toHaveTitle(/^Suas fotos · /);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');

  // PIN: antes dele, nada da galeria; errado → o motivo, o campo limpo e com o foco.
  const pin = page.getByTestId('gallery-pin');
  await waitForHydration(pin);
  await expect(page.getByRole('heading', { level: 1, name: 'Digite o PIN' })).toBeVisible();
  await expect(page.getByText('IMG_0001.jpg')).toHaveCount(0);
  await expect(page.getByTestId('gallery-privacy')).toBeVisible();
  await pin.fill('000000');
  await page.getByRole('button', { name: 'Entrar' }).click();
  const enterError = page.getByTestId('gallery-enter-error');
  await expect(enterError).toContainText('PIN incorreto');
  await expect(enterError).toContainText('Restam');
  await expect(pin).toHaveValue('');
  await expect(pin).toBeFocused();
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
  await pin.fill(GALLERY_PIN);
  await page.getByRole('button', { name: 'Entrar' }).click();

  // A grade: título, condições, as três fotos numeradas e o contador (anunciado).
  const grid = page.getByTestId('viewer-grid');
  await expect(grid).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: gallery.title })).toBeVisible();
  await expect(page.getByTestId('viewer-terms')).toContainText('Seu pacote inclui 2 fotos');
  await expect(page.getByTestId('viewer-terms')).toContainText('R$ 40,00');
  await expect(page.getByTestId('viewer-item')).toHaveCount(3);
  const counter = page.getByTestId('viewer-counter');
  await expect(counter).toHaveAttribute('aria-live', 'polite');
  await expect(counter).toHaveText(/0 de 2 incluídas/i);
  await expectImagesLoaded(page, '[data-testid="viewer-grid"] img');
  // A prova não se arrasta nem abre o menu "Salvar imagem" do toque longo.
  await expect(grid.locator('img').first()).toHaveAttribute('draggable', 'false');
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }

  // O coração: botão de 44 px com nome e estado, com fundo claro e anel sobre a foto.
  await waitForHydration(heart(page, 'IMG_0001.jpg'));
  const box = await heart(page, 'IMG_0001.jpg').boundingBox();
  expect(box !== null && box.width >= 44 && box.height >= 44).toBe(true);
  await expect(heart(page, 'IMG_0001.jpg')).not.toHaveCSS('box-shadow', 'none');
  await heart(page, 'IMG_0001.jpg').click();
  await expect(heart(page, 'IMG_0001.jpg')).toHaveAttribute('aria-pressed', 'true');
  await expect(counter).toHaveText(/1 de 2 incluídas/i);
  // O coração marcado (REC RED) sobre o fundo do botão: ao menos 3:1 (objeto gráfico).
  expect(await strokeContrast(heart(page, 'IMG_0001.jpg').locator('svg'))).toBeGreaterThanOrEqual(
    3,
  );
  await heart(page, 'IMG_0002.jpg').click();
  await expect(counter).toHaveText(/2 de 2 incluídas/i);

  // Passar do pacote: o aviso do preço antes; "Agora não" não inclui.
  await heart(page, 'IMG_0003.jpg').click();
  const extra = page.getByRole('dialog', { name: 'Foto extra' });
  await expect(extra).toBeVisible();
  await expect(extra).toContainText('R$ 40,00');
  await extra.getByRole('button', { name: 'Agora não' }).click();
  await expect(extra).toHaveCount(0);
  // O foco volta ao coração que abriu o aviso (o diálogo abre por estado, sem gatilho do Radix).
  await expect(heart(page, 'IMG_0003.jpg')).toBeFocused();
  await expect(heart(page, 'IMG_0003.jpg')).toHaveAttribute('aria-pressed', 'false');
  await heart(page, 'IMG_0003.jpg').click();
  await extra.getByRole('button', { name: 'Incluir como extra' }).click();
  await expect(heart(page, 'IMG_0003.jpg')).toHaveAttribute('aria-pressed', 'true');
  await expect(counter).toHaveText(/3 de 2 incluídas · 1 extra = R\$\s40,00/i);

  // Filtros no endereço: "Não escolhidas" vazio diz o que fazer; "Escolhidas" mostra as três.
  const filters = page.getByRole('navigation', { name: 'Filtrar fotos' });
  await filters.getByRole('link', { name: /^Não escolhidas/ }).click();
  await expect(page).toHaveURL(/filtro=nao-escolhidas/);
  await expect(page.getByTestId('viewer-empty')).toContainText('Nenhuma foto neste filtro');
  await filters.getByRole('link', { name: /^Escolhidas \(3\)/ }).click();
  await expect(page).toHaveURL(/filtro=escolhidas/);
  await expect(page.getByTestId('viewer-item')).toHaveCount(3);
  await expect(filters.getByRole('link', { name: /^Escolhidas/ })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await filters.getByRole('link', { name: /^Todas/ }).click();
  await expect(page.getByTestId('viewer-item')).toHaveCount(3);

  // A foto ampliada pelo teclado: setas trocam de foto, Esc fecha e o foco volta ao botão.
  const opener = page.getByRole('button', { name: 'Ampliar foto 1, IMG_0001.jpg' });
  await opener.click();
  const lightbox = page.getByTestId('viewer-lightbox');
  await expect(lightbox).toContainText('Foto 1 de 3');
  await page.keyboard.press('ArrowRight');
  await expect(lightbox).toContainText('Foto 2 de 3');
  await expect(lightbox.getByTestId('viewer-lightbox-name')).toHaveText('IMG_0002.jpg');
  await page.keyboard.press('ArrowLeft');
  await expect(lightbox).toContainText('Foto 1 de 3');
  await page.keyboard.press('Escape');
  await expect(lightbox).toHaveCount(0);
  await expect(opener).toBeFocused();

  // Pedir ajuste por atalho na foto 2.
  await page.getByRole('button', { name: 'Ampliar foto 2, IMG_0002.jpg' }).click();
  await expect(lightbox).toContainText('Foto 2 de 3');
  await lightbox.getByRole('button', { name: 'Clarear' }).click();
  await expect(lightbox.getByTestId('viewer-lightbox-comments')).toContainText('Clarear');
  await lightbox.getByRole('button', { name: 'Fechar a foto' }).click();
  await expect(lightbox).toHaveCount(0);

  // Enviar: a revisão pede o "de acordo" com a extra; sem ele, o servidor recusa com o motivo.
  const send = page.getByTestId('viewer-send');
  await send.click();
  const review = page.getByRole('dialog', { name: 'Revise sua escolha' });
  await expect(review).toBeVisible();
  // "Voltar e ajustar" fecha a revisão e devolve o foco ao "Enviar minha escolha".
  await review.getByRole('button', { name: 'Voltar e ajustar' }).click();
  await expect(review).toHaveCount(0);
  await expect(send).toBeFocused();
  await send.click();
  await expect(review).toBeVisible();
  await expect(review).toContainText('1 pedido de ajuste');
  await review.getByTestId('viewer-review-submit').click();
  await expect(review.getByTestId('viewer-review-error')).toBeVisible();
  await review.getByTestId('viewer-review-extras').check();
  await review.getByTestId('viewer-review-submit').click();
  await expect(review).toHaveCount(0);

  // Travada: o aviso de recebida, sem coração nem barra de envio, inclusive depois de recarregar.
  const notice = page.getByTestId('viewer-notice');
  await expect(notice).toContainText('Recebemos sua escolha');
  await expect(page.getByTestId('viewer-heart')).toHaveCount(0);
  await expect(page.getByTestId('viewer-bar')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('viewer-notice')).toContainText('Recebemos sua escolha');
  await expect(page.getByTestId('viewer-heart')).toHaveCount(0);
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
  expect(await page.content()).not.toContain(GALLERY_PIN);

  // A agência libera as três escolhidas (como o "Liberar download"); a página mostra os downloads.
  await releaseGalleryItems(
    gallery.id,
    gallery.items.map((item) => item.id),
  );
  await page.reload();
  const delivery = page.getByTestId('viewer-delivery');
  await expect(delivery).toContainText('Suas fotos estão liberadas.');
  await expect(delivery).toContainText('No celular, baixe foto por foto');
  await expect(page.getByTestId('viewer-download')).toHaveCount(3);
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }

  // Baixar a foto 1: sem editada, o original byte a byte, com o nome do arquivo.
  const first = page
    .getByTestId('viewer-item')
    .filter({ hasText: 'IMG_0001.jpg' })
    .getByTestId('viewer-download');
  const [photo] = await Promise.all([page.waitForEvent('download'), first.click()]);
  expect(photo.suggestedFilename()).toBe('IMG_0001.jpg');
  expect((await savedBytes(photo)).equals(gallery.items[0]?.original ?? Buffer.alloc(0))).toBe(
    true,
  );

  // O .zip: pedido aqui, montado pelo worker; a página mostra o link quando fica pronto.
  const zipButton = page.getByTestId('viewer-zip');
  await waitForHydration(zipButton);
  await expect(zipButton).toContainText('Baixar todas (.zip');
  await zipButton.click();
  const ready = page.getByTestId('viewer-zip-ready');
  await expect
    .poll(
      async () => {
        if ((await ready.count()) > 0) {
          return true;
        }
        await page.reload();
        return (await ready.count()) > 0;
      },
      { timeout: 60_000, intervals: [1_000, 2_000, 3_000] },
    )
    .toBe(true);
  const [zip] = await Promise.all([page.waitForEvent('download'), ready.click()]);
  expect(await zip.failure()).toBeNull();
  // O nome do anexo vem com o título ("Ensaio de verão"): o Chromium headless do e2e não usa o
  // `filename*` com acento, então o nome é conferido no cabeçalho (HEAD não conta download).
  const zipHead = await page.request.head(zip.url());
  expect(zipHead.status()).toBe(200);
  expect(zipHead.headers()['content-disposition']).toMatch(/^attachment; filename=".+\.zip"/);
  const zipBytes = await savedBytes(zip);
  expect(zipBytes.subarray(0, 2).toString('latin1')).toBe('PK');
  for (const filename of gallery.filenames) {
    expect(zipBytes.includes(Buffer.from(filename.replace(/\.jpg$/, '')))).toBe(true);
  }
});

test('sem PIN: boas-vindas com "Ver as fotos"; quem sugere vê "Sugerir", nunca o envio, e sem conexão a sugestão volta ao que era com o aviso', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Galeria sugere ${tag}`, []);
  const decider = `Dra. Ana ${tag}`;
  const gallery = await seedGallery({
    clientId: client.id,
    tag,
    reviewers: [{ name: decider }, { name: `Júlia ${tag}`, role: 'reviewer' }],
  });
  const token = gallery.tokens[1] as string;

  await page.goto(`/galeria/${token}`);
  const enter = page.getByTestId('gallery-enter');
  await expect(enter.getByRole('heading', { level: 1, name: 'Suas fotos' })).toBeVisible();
  await expect(enter).toContainText(`Olá, Júlia. Suas fotos estão prontas para escolher.`);
  await expect(page.getByTestId('gallery-privacy')).toBeVisible();
  await expect(page.getByTestId('gallery-pin')).toHaveCount(0);
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
  const see = page.getByRole('button', { name: 'Ver as fotos' });
  await waitForHydration(see);
  await see.click();

  // Quem sugere: o aviso, o botão "Sugerir" com estado e a barra sem "Enviar minha escolha".
  await expect(page.getByTestId('viewer-grid')).toBeVisible();
  // Quem decide aparece pelo primeiro nome (com o "Dra."), como no resto da tela do cliente.
  await expect(page.getByTestId('viewer-suggester')).toContainText(
    'Você pode sugerir fotos e pedir ajustes. Quem envia a escolha é Dra. Ana.',
  );
  await expect(page.getByTestId('viewer-heart')).toHaveCount(0);
  await expect(page.getByTestId('viewer-send')).toHaveCount(0);
  await expect(page.getByTestId('viewer-bar')).toContainText('Quem envia a escolha é Dra. Ana.');
  const suggest = (filename: string) => page.getByRole('button', { name: `Sugerir ${filename}` });
  await waitForHydration(suggest('IMG_0001.jpg'));
  await suggest('IMG_0001.jpg').click();
  await expect(suggest('IMG_0001.jpg')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('viewer-feedback')).toContainText('Sugestão salva.');
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }

  // Sem conexão: a sugestão volta ao que era, com o que aconteceu e o que fazer.
  await context.setOffline(true);
  await suggest('IMG_0002.jpg').click();
  await expect(page.getByTestId('viewer-feedback')).toContainText(
    'Não deu para salvar agora (sem conexão). Toque de novo quando a internet voltar.',
  );
  await expect(suggest('IMG_0002.jpg')).toHaveAttribute('aria-pressed', 'false');
  await context.setOffline(false);

  // Com a internet de volta, a mesma ação passa; a sugestão fica depois de recarregar. O botão
  // marca na hora (otimista): recarregar antes do "Sugestão salva." cancelaria o pedido ainda em
  // voo e a sugestão não chegaria ao banco (foi o que deixou este teste instável no CI).
  await suggest('IMG_0002.jpg').click();
  await expect(suggest('IMG_0002.jpg')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('viewer-feedback')).toContainText('Sugestão salva.');
  await page.reload();
  await expect(suggest('IMG_0001.jpg')).toHaveAttribute('aria-pressed', 'true');
  await expect(suggest('IMG_0002.jpg')).toHaveAttribute('aria-pressed', 'true');
});

test('nome e título longos sem espaço não alargam a entrada nem a grade (390 e 320 px); depois de "Ver as fotos" e do PIN certo o foco vai para o título da galeria (G13-05/G13-06)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Galeria nomes longos ${tag}`, []);
  const longName = `Dra_${'Z'.repeat(90)}${tag}`;
  const longTitle = `Sessao_${'X'.repeat(90)}${tag}`;
  const open = await seedGallery({
    clientId: client.id,
    tag,
    title: longTitle,
    reviewers: [{ name: longName }],
  });

  await page.goto(`/galeria/${open.token as string}`);
  const enter = page.getByTestId('gallery-enter');
  await expect(enter).toContainText(`Olá, ${longName}.`);
  await expectFitsPhone(page);
  const see = page.getByRole('button', { name: 'Ver as fotos' });
  await waitForHydration(see);
  await see.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('viewer-grid')).toBeVisible();
  // O botão sumiu com a troca de tela: o foco vai para o título (nunca fica no body).
  await expect(page.getByRole('heading', { level: 1, name: longTitle })).toBeFocused();
  await expectFitsPhone(page);

  const withPin = await seedGallery({
    clientId: client.id,
    tag: `${tag}p`,
    title: `${longTitle}p`,
    pin: GALLERY_PIN,
    reviewers: [{ name: longName }],
  });
  await page.goto(`/galeria/${withPin.token as string}`);
  await expectFitsPhone(page);
  const pin = page.getByTestId('gallery-pin');
  await waitForHydration(pin);
  await pin.fill(GALLERY_PIN);
  await pin.press('Enter');
  await expect(page.getByTestId('viewer-grid')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: `${longTitle}p` })).toBeFocused();
});

test('galeria encerrada e link desativado: 200 com o que aconteceu e o que fazer, o contato da agência e nada da galeria', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Galeria fora ${tag}`, []);
  const closed = await seedGallery({
    clientId: client.id,
    tag,
    title: `Ensaio encerrado ${tag}`,
    status: 'closed',
    reviewers: [{ name: `Dra. Ana ${tag}` }],
  });
  const revoked = await seedGallery({
    clientId: client.id,
    tag,
    title: `Ensaio revogado ${tag}`,
    reviewers: [{ name: `Dra. Bia ${tag}`, revoked: true }],
  });

  const closedResponse = await page.goto(`/galeria/${closed.token as string}`);
  expect(closedResponse?.status()).toBe(200);
  const closedCard = page.getByTestId('gallery-unavailable');
  await expect(closedCard).toContainText('Galeria encerrada');
  await expect(closedCard).toContainText('Esta galeria ficou disponível até');
  await expect(closedCard).toContainText('para reabrir.');
  await expect(closedCard.getByTestId('public-contact')).toBeVisible();
  await expect(page.getByText(closed.title)).toHaveCount(0);
  await expect(page.getByTestId('viewer-grid')).toHaveCount(0);
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }

  const revokedResponse = await page.goto(`/galeria/${revoked.token as string}`);
  expect(revokedResponse?.status()).toBe(200);
  const revokedCard = page.getByTestId('gallery-unavailable');
  await expect(revokedCard).toContainText('Este link não vale mais');
  await expect(revokedCard).toContainText('Peça um novo à');
  await expect(revokedCard.getByTestId('public-contact')).toBeVisible();
  await expect(page.getByText(revoked.title)).toHaveCount(0);
  await expect(page.getByTestId('gallery-pin')).toHaveCount(0);
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
});

test('link inexistente: 404 com o que fazer e o contato da agência, sem tela técnica', async ({
  page,
}) => {
  const response = await page.goto(`/galeria/${randomBytes(32).toString('hex')}`);
  expect(response?.status()).toBe(404);
  const card = page.getByTestId('gallery-not-found');
  await expect(card).toContainText('Galeria não encontrada');
  await expect(card.getByTestId('public-contact')).toBeVisible();
  await expect(page).toHaveTitle('Galeria não encontrada');
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
});
