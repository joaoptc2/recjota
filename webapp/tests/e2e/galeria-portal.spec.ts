import { clientUser } from './approval-helpers';
import { expect, isMobile, login, test, waitForHydration } from './fixtures';
import { expectFitsPhone, expectImagesLoaded, seedGallery } from './gallery-helpers';
import { planningClient, suffix } from './planning-helpers';

/**
 * As galerias no portal do cliente (G10/G11; ESPEC-FASES-2-4 F.2.4, F.4 e F.10), no celular
 * (390 px e 320 px) e no desktop: o aprovador do cliente decide (o cartão "Fotos esperando sua
 * escolha" no "Seu painel", Fotos na barra do celular e no menu, a mesma grade do link com o
 * coração e a barra da escolha acima da barra de navegação); o visualizador só sugere e nunca vê
 * a galeria com paciente (nem na lista, nem pelo endereço: 403); a galeria de outro cliente dá 403,
 * o rascunho dá 404 e a encerrada mostra a data e o caminho de volta, sem tela técnica.
 */

test('portal: "Fotos esperando sua escolha" no Seu painel, Fotos no menu e a mesma grade com o coração', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Fotos portal ${tag}`, []);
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

  await login(page, admin.email);
  await expect(page).toHaveURL(/\/portal$/);
  const pending = page.getByTestId('portal-galleries-pending');
  await expect(pending).toContainText('Fotos esperando sua escolha');
  await expect(pending.getByTestId('portal-pending-gallery')).toContainText('0 de 2 incluídas');

  // Fotos na barra do celular (decisão I2) e no menu do desktop.
  const nav = isMobile(page)
    ? page.getByRole('navigation', { name: 'Navegação inferior' })
    : page.getByRole('navigation', { name: 'Navegação do portal' });
  await expect(nav.getByRole('link', { name: 'Fotos' })).toHaveAttribute(
    'href',
    '/portal/galerias',
  );

  await pending.getByRole('link', { name: new RegExp(gallery.title) }).click();
  await expect(page).toHaveURL(new RegExp(`/portal/galerias/${gallery.ulid}$`));
  await expect(page.getByRole('heading', { level: 1, name: gallery.title })).toBeVisible();
  await expect(page).toHaveTitle(new RegExp(`^${gallery.title} — `));
  // As provas chegam pela rota da sessão do portal (sem link nem cookie da galeria).
  await expectImagesLoaded(page, '[data-testid="viewer-grid"] img');
  const heart = page.getByRole('button', { name: 'Incluir IMG_0001.jpg na escolha' });
  await waitForHydration(heart);
  await heart.click();
  await expect(heart).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('viewer-counter')).toHaveText(/1 de 2 incluídas/i);
  await expect(page.getByTestId('viewer-send')).toBeVisible();
  if (isMobile(page)) {
    // A barra da escolha fica acima da barra de navegação, sem cobrir uma à outra.
    const bar = await page.getByTestId('viewer-bar').boundingBox();
    const bottomNav = await nav.boundingBox();
    expect(bar !== null && bottomNav !== null && bar.y + bar.height <= bottomNav.y + 1).toBe(true);
    await expectFitsPhone(page);
  }

  // A lista "Fotos": o cartão com o contador atualizado.
  await nav.getByRole('link', { name: 'Fotos' }).click();
  await expect(page).toHaveURL(/\/portal\/galerias$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Fotos' })).toBeVisible();
  await expect(page.getByTestId('portal-gallery-card')).toContainText('1 de 2 incluídas');
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
});

test('portal: o visualizador só sugere, não vê a galeria com paciente (403 pelo endereço), a de outro cliente dá 403, o rascunho 404 e a encerrada mostra a data e o caminho de volta', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Fotos visualizador ${tag}`, []);
  const other = await planningClient(`Fotos alheias ${tag}`, []);
  const viewer = await clientUser({
    clientId: client.id,
    role: 'client_viewer',
    name: `Paulo ${tag}`,
    tag,
  });
  const decider = `Dra. Ana ${tag}`;
  const open = await seedGallery({
    clientId: client.id,
    tag,
    title: `Ensaio da equipe ${tag}`,
    reviewers: [{ name: decider }],
  });
  const patients = await seedGallery({
    clientId: client.id,
    tag,
    title: `Pacientes ${tag}`,
    containsPatients: true,
    reviewers: [{ name: decider }],
  });
  const closed = await seedGallery({
    clientId: client.id,
    tag,
    title: `Ensaio antigo ${tag}`,
    status: 'closed',
    reviewers: [{ name: decider }],
  });
  const draft = await seedGallery({
    clientId: client.id,
    tag,
    title: `Rascunho ${tag}`,
    status: 'draft',
    reviewers: [{ name: decider }],
  });
  const foreign = await seedGallery({
    clientId: other.id,
    tag,
    title: `De outro cliente ${tag}`,
    reviewers: [{ name: decider }],
  });

  await login(page, viewer.email);
  await expect(page).toHaveURL(/\/portal$/);
  // Quem só acompanha: "a escolha" (não "sua escolha").
  await expect(page.getByTestId('portal-galleries-pending')).toContainText(
    'Fotos esperando a escolha',
  );

  // A lista: a aberta e a encerrada; nunca a com paciente, o rascunho nem a de outro cliente.
  await page.goto('/portal/galerias');
  const list = page.getByTestId('portal-galleries');
  await expect(list).toContainText(open.title);
  await expect(list).toContainText(closed.title);
  await expect(list).not.toContainText(patients.title);
  await expect(list).not.toContainText(draft.title);
  await expect(list).not.toContainText(foreign.title);
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }

  // A aberta: sugere, sem coração e sem "Enviar minha escolha".
  await page.goto(`/portal/galerias/${open.ulid}`);
  await expect(page.getByTestId('viewer-suggester')).toContainText(
    'Você pode sugerir fotos e pedir ajustes.',
  );
  await expect(page.getByTestId('viewer-heart')).toHaveCount(0);
  await expect(page.getByTestId('viewer-send')).toHaveCount(0);
  const suggest = page.getByRole('button', { name: 'Sugerir IMG_0002.jpg' });
  await waitForHydration(suggest);
  await suggest.click();
  await expect(suggest).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('viewer-feedback')).toContainText('Sugestão salva.');
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }

  // Com paciente e de outro cliente: 403 pela policy, com o título da página de acesso negado.
  for (const denied of [patients, foreign]) {
    const response = await page.goto(`/portal/galerias/${denied.ulid}`);
    expect(response?.status(), denied.title).toBe(403);
    await expect(page.getByText(denied.title)).toHaveCount(0);
    await expect(page).toHaveTitle(/^Você não tem acesso a isto/);
  }

  // Rascunho: 404 (como o post em preparação), sem o título.
  const missing = await page.goto(`/portal/galerias/${draft.ulid}`);
  expect(missing?.status()).toBe(404);
  await expect(page.getByText(draft.title)).toHaveCount(0);

  // Encerrada: a data e o caminho de volta para as galerias.
  await page.goto(`/portal/galerias/${closed.ulid}`);
  const unavailable = page.getByTestId('portal-gallery-unavailable');
  await expect(unavailable).toContainText('Galeria encerrada');
  await expect(unavailable).toContainText('Esta galeria ficou disponível até');
  await unavailable.getByRole('link', { name: 'Ver suas galerias' }).click();
  await expect(page).toHaveURL(/\/portal\/galerias$/);
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
});
