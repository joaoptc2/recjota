import { clientUser } from './approval-helpers';
import { expect, isMobile, login, test, waitForHydration } from './fixtures';
import { expectFitsPhone, seedGallery } from './gallery-helpers';
import { ownerOfTest, planningClient, suffix, withDatabase } from './planning-helpers';

/**
 * Prazo vencido = link expirado (trilha G1; ESPEC-FASE-5, G5-D7 a G5-D9 e G.5), no celular (390 e
 * 320 px) e no desktop: quem escolhe vê "Este link expirou" com a data e o botão "Falar com a
 * {agência}" (nada técnico, sem índice); a agência vê "Link expirado — prazo vencido em …" com
 * **Prorrogar prazo** e **Registrar escolha pela agência**, prorroga e o mesmo link volta a abrir;
 * no portal, o cartão "Prazo encerrado em … · Fale com a {agência}" e a mesma tela do link.
 */

async function expireDeadline(galleryId: number): Promise<void> {
  await withDatabase((db) =>
    db.query(`update galleries set selection_due_at = now() - interval '2 hours' where id = $1`, [
      galleryId,
    ]),
  );
}

test('link expirado: o cliente vê "Este link expirou"; a agência prorroga e o mesmo link volta a abrir', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const owner = await ownerOfTest('prazo');
  const client = await planningClient(`Prazo galeria ${tag}`, []);
  const gallery = await seedGallery({
    clientId: client.id,
    tag,
    reviewers: [{ name: `Dra. Ana ${tag}`, email: `ana-${tag}@clinica.test` }],
  });
  await expireDeadline(gallery.id);
  const token = gallery.token as string;

  // Quem escolhe: a tela do link expirado (200, sem índice), com a data e o caminho de volta.
  const response = await page.request.get(`/galeria/${token}`);
  expect(response.status()).toBe(200);
  await page.goto(`/galeria/${token}`);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  const unavailable = page.getByTestId('gallery-unavailable');
  await expect(unavailable.getByRole('heading', { level: 1 })).toHaveText('Este link expirou');
  await expect(unavailable).toContainText(
    /O prazo para escolher as fotos terminou em [a-zé]{3}\., \d{2}\/\d{2}, \d{2}:\d{2}\. Suas fotos continuam guardadas com a .+\. Fale com ela para receber um novo prazo\./u,
  );
  await expect(unavailable.getByTestId('public-contact')).toContainText('Falar com a');
  await expect(page.getByText('IMG_0001.jpg')).toHaveCount(0);
  await expect(page.getByTestId('viewer-grid')).toHaveCount(0);
  if (isMobile(page)) {
    await expectFitsPhone(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await expectFitsPhone(page);
    await page.setViewportSize({ width: 390, height: 844 });
  }

  // A agência: o cabeçalho diz o que houve e oferece as duas saídas.
  await login(page, owner);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/galerias/${gallery.ulid}`);
  const header = page.getByTestId('gallery-header');
  await expect(header).toContainText(
    /Link expirado — prazo vencido em [a-zé]{3}\., \d{2}\/\d{2}, \d{2}:\d{2}/u,
  );
  const actions = page.getByTestId('gallery-deadline-actions');
  await expect(
    actions.getByRole('link', { name: 'Registrar escolha pela agência' }),
  ).toHaveAttribute('href', `/painel/galerias/${gallery.ulid}?aba=escolha`);
  const extend = actions.getByRole('button', { name: 'Prorrogar prazo' });
  await waitForHydration(extend);
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
  await extend.click();
  const dialog = page.getByRole('dialog', { name: 'Prorrogar prazo' });
  await expect(dialog).toBeVisible();
  const due = dialog.getByLabel('Novo prazo para escolher');
  await expect(due).toBeVisible();
  // Uma data no passado: o erro diz o que fazer e fica junto do campo.
  await due.fill('2020-01-10T18:00');
  await dialog.getByRole('button', { name: 'Prorrogar prazo' }).click();
  await expect(dialog).toContainText('O novo prazo precisa ser depois de agora.');
  const future = new Date(Date.now() + 5 * 86_400_000);
  const futureDay = `${future.getFullYear()}-${String(future.getMonth() + 1).padStart(2, '0')}-${String(future.getDate()).padStart(2, '0')}`;
  await due.fill(`${futureDay}T18:00`);
  await expect(dialog.getByLabel('Avisar por e-mail quem decide')).toBeChecked();
  await dialog.getByRole('button', { name: 'Prorrogar prazo' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('page-feedback')).toContainText(
    /Prazo prorrogado para [a-zé]{3}\., \d{2}\/\d{2}, 18:00\. O link voltou a abrir\. Avisamos Dra\. Ana/u,
  );
  // O prazo voltou a valer: as saídas do link expirado somem do cabeçalho.
  await expect(page.getByTestId('gallery-deadline-actions')).toHaveCount(0);
  await expect(header).toContainText('Prazo: ');

  // O mesmo link volta a abrir (a entrada sem PIN).
  await page.context().clearCookies();
  await page.goto(`/galeria/${token}`);
  await expect(page.getByTestId('gallery-unavailable')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Ver as fotos' })).toBeVisible();
});

test('portal: o cartão diz "Prazo encerrado em … · Fale com a {agência}" e a galeria mostra "Este link expirou"', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const tag = suffix();
  const client = await planningClient(`Prazo portal ${tag}`, []);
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
  await expireDeadline(gallery.id);

  await login(page, admin.email);
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto('/portal/galerias');
  const card = page.locator(`[data-gallery="${gallery.ulid}"]`);
  await expect(card).toContainText(/Prazo encerrado em \d{2}\/\d{2} · Fale com a /);
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
  await page.goto(`/portal/galerias/${gallery.ulid}`);
  const unavailable = page.getByTestId('portal-gallery-unavailable');
  await expect(unavailable.getByRole('heading', { level: 1 })).toHaveText('Este link expirou');
  await expect(unavailable).toContainText('Suas fotos continuam guardadas com a');
  await expect(page.getByText('IMG_0001.jpg')).toHaveCount(0);
  if (isMobile(page)) {
    await page.setViewportSize({ width: 320, height: 640 });
    await expectFitsPhone(page);
  }
});
