import { ulid as newUlid } from 'ulid';
import { expect, isMobile, login, test, waitForHydration } from './fixtures';
import { expectFitsPhone, seedGallery } from './gallery-helpers';
import { ownerOfTest, planningClient, suffix, withDatabase } from './planning-helpers';

/**
 * Pacotes de fotos (trilha G1; ESPEC-FASE-5, G5-D1 a G5-D6 e G.5), no celular (390 e 320 px) e no
 * desktop: o "Pacote de fotos" no Comercial › Catálogo (campos, ajuda, erro com o que fazer e a
 * linha da lista), o campo "Pacote" da Nova galeria (escolher preenche os campos), a cópia
 * congelada na aba Configurações ("Pacote Essencial (R$ 1.500,00)") e a faixa de quem escolhe
 * ("Seu pacote Essencial inclui 25 fotos…", nunca o valor total).
 */

const plain = (text: string | null) => (text ?? '').replaceAll('\u00a0', ' ');

async function insertPhotoPackage(name: string): Promise<string> {
  const itemUlid = newUlid();
  await withDatabase((db) =>
    db.query(
      `insert into service_catalog_items (ulid, name, description, unit, default_price_cents,
         billing, photos_included, extra_photo_cents, position)
       values ($1, $2, 'Ensaio com fotos tratadas.', 'pacote_fotos', 150000, 'once', 25, 6000, 0)`,
      [itemUlid, name],
    ),
  );
  return itemUlid;
}

test('catálogo: o "Pacote de fotos" pede fotos incluídas, aceita extra vazia e aparece na lista', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const tag = suffix();
  const owner = await ownerOfTest('pacotes');
  await login(page, owner);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/comercial/catalogo/novo');
  const form = page.getByTestId('catalog-item-form');
  const unit = form.getByLabel('Unidade', { exact: true });
  await waitForHydration(unit);
  await form.getByLabel('Nome', { exact: true }).fill(`Pacote Essencial ${tag}`);
  await unit.selectOption({ label: 'Pacote de fotos' });
  await expect(form.getByLabel('Valor do pacote (R$)')).toBeVisible();
  await expect(form.getByLabel('Fotos incluídas', { exact: true })).toBeVisible();
  await expect(form.getByTestId('catalog-photo-package')).toContainText(
    'Vazio = este pacote não vende fotos extras.',
  );
  await form.getByLabel('Valor do pacote (R$)').fill('1.500,00');
  if (isMobile(page)) {
    await expectFitsPhone(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await expectFitsPhone(page);
    await page.setViewportSize({ width: 390, height: 844 });
  }
  await form.getByRole('button', { name: 'Salvar serviço' }).click();
  await expect(
    page.getByText('Informe quantas fotos o pacote inclui (de 1 a 1.000).').first(),
  ).toBeVisible();
  await expect(form.getByLabel('Fotos incluídas', { exact: true })).toHaveAttribute(
    'aria-invalid',
    'true',
  );
  await form.getByLabel('Fotos incluídas', { exact: true }).fill('25');
  await form.getByLabel('Preço da foto extra (R$)').fill('60,00');
  await form.getByRole('button', { name: 'Salvar serviço' }).click();
  await expect(page).not.toHaveURL(/\/catalogo\/novo/);

  await page.goto('/painel/comercial?aba=catalogo&status=pacotes');
  const row = page
    .getByText(`Pacote Essencial ${tag}`, { exact: true })
    .locator('xpath=ancestor::li[1]');
  await expect(row).toBeVisible();
  expect(plain(await row.textContent())).toContain('Pacote de fotos · 25 fotos · extra R$ 60,00');
});

test('Nova galeria: escolher o pacote preenche os campos; a galeria guarda a cópia; o cliente vê a faixa sem o valor total', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const owner = await ownerOfTest('pacotes-galeria');
  const client = await planningClient(`Pacotes ${tag}`, []);
  const packageName = `Pacote Essencial ${tag}`;
  await insertPhotoPackage(packageName);

  await login(page, owner);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/galerias/nova?cliente=${client.ulid}`);
  const picker = page.getByLabel('Pacote', { exact: true });
  await waitForHydration(picker);
  await expect(page.getByTestId('gallery-form')).toContainText(
    'Quando o prazo vencer, o link para de abrir. As fotos continuam guardadas e você pode prorrogar o prazo.',
  );
  await expect(page.getByText('Quando o prazo vencer', { exact: true })).toHaveCount(0);
  await picker.selectOption({ label: `${packageName} — 25 fotos · extra R$ 60,00` });
  await expect(page.getByLabel('Fotos incluídas no pacote')).toHaveValue('25');
  await expect(page.getByLabel('Preço da foto extra (R$)')).toHaveValue('60,00');
  await expect(page.getByLabel('Permitir fotos extras')).toBeChecked();
  await expect(page.getByTestId('gallery-package')).toContainText(
    'Pacote aplicado. Confira os campos abaixo.',
  );
  // Nada trava: os números continuam editáveis.
  await page.getByLabel('Fotos incluídas no pacote').fill('30');
  await page.getByLabel('Título').fill(`Ensaio ${tag}`);
  if (isMobile(page)) {
    await expectFitsPhone(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await expectFitsPhone(page);
    await page.setViewportSize({ width: 390, height: 844 });
  }
  await page.getByRole('button', { name: 'Criar galeria' }).click();
  await expect(page).toHaveURL(/\/painel\/galerias\/[0-9A-HJKMNP-TV-Z]{26}/);
  const galleryUrl = new URL(page.url());
  await page.goto(`${galleryUrl.pathname}?aba=configuracoes`);
  const frozen = page.getByTestId('gallery-frozen-package');
  await expect(frozen).toBeVisible();
  expect(plain(await frozen.textContent())).toContain(`${packageName} (R$ 1.500,00)`);
  await expect(page.getByLabel('Fotos incluídas no pacote')).toHaveValue('30');

  // Quem escolhe: a faixa com o nome do pacote, as fotos e a extra; nunca o valor total.
  const gallery = await seedGallery({
    clientId: client.id,
    tag,
    reviewers: [{ name: `Dra. Ana ${tag}` }],
    includedCount: 25,
    extraPriceCents: 6_000,
  });
  await withDatabase((db) =>
    db.query(
      `update galleries set package_source = 'catalog', package_name = $2,
         package_price_cents = 150000 where id = $1`,
      [gallery.id, packageName],
    ),
  );
  await page.context().clearCookies();
  await page.goto(`/galeria/${gallery.token as string}`);
  const enter = page.getByRole('button', { name: 'Ver as fotos' });
  await waitForHydration(enter);
  await enter.click();
  const banner = page.getByTestId('viewer-package');
  await expect(banner).toBeVisible();
  expect(plain(await banner.textContent())).toBe(
    `Seu pacote Essencial ${tag} inclui 25 fotos. Cada foto extra custa R$ 60,00.`,
  );
  expect(plain(await page.content())).not.toContain('1.500,00');
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
});
