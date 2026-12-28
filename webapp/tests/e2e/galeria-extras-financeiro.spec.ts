import type { Page } from '@playwright/test';
import { expect, isMobile, login, test, waitForHydration } from './fixtures';
import { expectFitsPhone, seedGallery } from './gallery-helpers';
import { seedFinanceAccount } from './payment-helpers';
import { ownerOfTest, planningClient, suffix } from './planning-helpers';

/**
 * Extras cobradas pelo financeiro (ESPEC-FASE-5, G.5; revisão LENTE-01), no celular e no desktop:
 * o cliente escolhe uma foto além do pacote e envia; a aba Escolha mostra a cobrança em aberto e
 * "Ver no financeiro"; o título mostra "Origem: galeria '…' (rodada 1)" com "Abrir galeria"; o
 * recebimento é registrado no financeiro e, pago, "Liberar download" não pede motivo.
 */

const heart = (page: Page, filename: string) =>
  page.getByRole('button', { name: `Incluir ${filename} na escolha` });

test('escolha com extra vira título; o financeiro mostra a galeria de origem; pago, liberar não pede motivo', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const tag = suffix();
  const owner = await ownerOfTest('extras-financeiro');
  const client = await planningClient(`Extras financeiro ${tag}`, []);
  const account = `Conta extras ${tag}`;
  await seedFinanceAccount(account);
  const gallery = await seedGallery({
    clientId: client.id,
    tag,
    title: `Sessão consultório ${tag}`,
    reviewers: [{ name: `Dra. Ana ${tag}` }],
  });

  // Quem escolhe: as duas do pacote e uma extra, com o "de acordo".
  await page.goto(`/galeria/${gallery.token as string}`);
  const see = page.getByRole('button', { name: 'Ver as fotos' });
  await waitForHydration(see);
  await see.click();
  await expect(page.getByTestId('viewer-grid')).toBeVisible();
  await waitForHydration(heart(page, 'IMG_0001.jpg'));
  await heart(page, 'IMG_0001.jpg').click();
  await expect(heart(page, 'IMG_0001.jpg')).toHaveAttribute('aria-pressed', 'true');
  await heart(page, 'IMG_0002.jpg').click();
  await expect(heart(page, 'IMG_0002.jpg')).toHaveAttribute('aria-pressed', 'true');
  await heart(page, 'IMG_0003.jpg').click();
  const extra = page.getByRole('dialog', { name: 'Foto extra' });
  await extra.getByRole('button', { name: 'Incluir como extra' }).click();
  await expect(heart(page, 'IMG_0003.jpg')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('viewer-send').click();
  const review = page.getByRole('dialog', { name: 'Revise sua escolha' });
  await review.getByTestId('viewer-review-extras').check();
  await review.getByTestId('viewer-review-submit').click();
  await expect(review).toHaveCount(0);
  await expect(page.getByTestId('viewer-notice')).toContainText('Recebemos sua escolha');

  // A agência: a cobrança em aberto na aba Escolha e o caminho para o financeiro.
  await page.context().clearCookies();
  await login(page, owner);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/galerias/${gallery.ulid}?aba=escolha`);
  const tab = page.getByTestId('gallery-tab-escolha');
  await expect(tab).toContainText('Fotos extras: 1 × R$ 40,00 = R$ 40,00');
  await expect(tab).toContainText(/Cobrança \S+ · Em aberto · vence \d{2}\/\d{2}/);
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
  await tab.getByRole('link', { name: 'Ver no financeiro' }).click();
  await expect(page).toHaveURL(/\/painel\/financeiro\/titulos\//);
  const origin = page.getByTestId('entry-gallery-origin');
  await expect(origin).toContainText(`Origem: galeria 'Sessão consultório ${tag}' (rodada 1)`);
  await expect(origin.getByRole('link', { name: 'Abrir galeria' })).toHaveAttribute(
    'href',
    `/painel/galerias/${gallery.ulid}`,
  );
  if (isMobile(page)) {
    await expectFitsPhone(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await expectFitsPhone(page);
    await page.setViewportSize({ width: 390, height: 844 });
  }

  // O recebimento é do financeiro.
  const payment = page.getByTestId('payment-form');
  await waitForHydration(payment);
  await payment
    .getByLabel('Conta', { exact: true })
    .selectOption({ label: `${account} (Conta bancária)` });
  await expect(payment.getByLabel('Valor recebido')).toHaveValue('40,00');
  await payment.getByRole('button', { name: 'Registrar recebimento' }).click();
  await expect(page.getByTestId('page-success')).toContainText('Título pago.');

  // De volta à galeria: "Paga em …" e liberar sem pedir motivo.
  await origin.getByRole('link', { name: 'Abrir galeria' }).click();
  await expect(page).toHaveURL(new RegExp(`/painel/galerias/${gallery.ulid}$`));
  await page.goto(`/painel/galerias/${gallery.ulid}?aba=escolha`);
  await expect(page.getByTestId('gallery-tab-escolha')).toContainText(/Paga em \d{2}\/\d{2}/);
  await page.goto(`/painel/galerias/${gallery.ulid}?aba=entrega`);
  const release = page.getByRole('button', { name: 'Liberar download' });
  await waitForHydration(release);
  await release.click();
  const dialog = page.getByRole('dialog', { name: 'Liberar download' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('release-unpaid')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Liberar sem esperar o pagamento' })).toHaveCount(
    0,
  );
  await dialog.getByRole('button', { name: 'Liberar download' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('page-success')).toBeVisible();
});
