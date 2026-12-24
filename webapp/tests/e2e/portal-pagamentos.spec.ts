import { expectNoOverflowAt } from './commercial-helpers';
import { expect, isMobile, login, test, waitForHydration } from './fixtures';
import { configureE2ePix, seedPortalPayments } from './payment-helpers';

/**
 * Pagamentos no portal do cliente (ESPEC-FASES-2-4, A.18, E.1 I2 e H.2.6; passo F4-12), no celular
 * (390 px) e no desktop:
 *
 * - client_admin: o cartão "Você tem 1 pagamento em aberto" no "Seu painel", "Pagamentos" no menu
 *   de cima (e fora da barra de baixo), as abas com a contagem e o estado vazio que diz o próximo
 *   passo, o detalhe com o Pix pronto e o "Já paguei";
 * - client_viewer do mesmo cliente: não vê "Pagamentos" nem o cartão, e o endereço direto responde
 *   403 com a tela "Você não tem acesso a isto" (sem tela técnica).
 */

test('client_admin: cartão no Seu painel, Pagamentos, detalhe com o Pix e "Já paguei"', async ({
  page,
}) => {
  await configureE2ePix();
  const { charge, admin } = await seedPortalPayments();
  await login(page, admin.email);
  await expect(page).toHaveURL(/\/portal$/);

  const card = page.getByTestId('portal-payments-pending');
  await expect(card).toContainText('Você tem 1 pagamento em aberto');
  await expect(card).toContainText(/Total em aberto: R\$\s1\.500,00/);
  await expectNoOverflowAt(page, [390, 320]);

  // "Pagamentos" fica no menu de cima (desktop) e fora da barra de baixo (celular).
  if (isMobile(page)) {
    await expect(
      page
        .getByRole('navigation', { name: 'Navegação inferior' })
        .getByRole('link', { name: 'Pagamentos' }),
    ).toHaveCount(0);
  } else {
    await expect(
      page
        .getByRole('navigation', { name: 'Navegação do portal' })
        .getByRole('link', { name: 'Pagamentos' }),
    ).toBeVisible();
  }

  await card.getByRole('link', { name: 'Ver pagamentos' }).click();
  await expect(page).toHaveURL(/\/portal\/pagamentos$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Pagamentos' })).toBeVisible();
  const tabs = page.getByTestId('portal-payments-tabs');
  await expect(tabs.getByRole('link', { name: 'Em aberto (1)' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  const row = page.getByTestId('portal-payment-card').filter({ hasText: charge.description });
  await expect(row).toContainText(/R\$\s1\.500,00/);
  await expect(row).toContainText('Vence em');
  await expectNoOverflowAt(page, [390, 320]);

  // Aba vazia: diz o que acontece a seguir.
  await tabs.getByRole('link', { name: 'Pagos (0)' }).click();
  await expect(page).toHaveURL(/\/portal\/pagamentos\?aba=pagos$/);
  await expect(page.getByTestId('portal-payments-empty-pagos')).toContainText(
    'Os pagamentos confirmados aparecem aqui, com a nota fiscal.',
  );
  await tabs.getByRole('link', { name: 'Em aberto (1)' }).click();

  await page
    .getByTestId('portal-payment-card')
    .filter({ hasText: charge.description })
    .getByRole('link', { name: 'Pagar com Pix' })
    .click();
  await expect(page).toHaveURL(new RegExp(`/portal/pagamentos/${charge.entryUlid}$`));
  await expect(page).toHaveTitle(new RegExp(`Cobrança ${charge.code.replace('/', '\\/')}`));
  await expect(page.getByTestId('portal-payment-code')).toHaveText(`COBRANÇA ${charge.code}`);
  await expect(page.getByTestId('pix-block')).toBeVisible();
  await expect(page.getByTestId('pix-code')).toHaveText(/^000201/);
  await expectNoOverflowAt(page, [390, 320]);

  const open = page.getByTestId('payer-notice-open');
  await waitForHydration(open);
  await open.click();
  await expect(page.getByLabel('Algum recado? (opcional)')).toBeFocused();
  await page.getByRole('button', { name: 'Avisar que paguei' }).click();
  const done = page.getByTestId('payer-notice-done');
  await expect(done).toContainText('Pronto, avisamos a RecJota.');
  await expect(done).toBeFocused();

  await page.getByRole('link', { name: 'Voltar para Pagamentos' }).click();
  await expect(page).toHaveURL(/\/portal\/pagamentos$/);
});

test('client_viewer: sem Pagamentos no menu nem cartão; endereço direto → 403', async ({
  page,
}) => {
  const { charge, viewer } = await seedPortalPayments();
  await login(page, viewer.email);
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByTestId('portal-payments-pending')).toHaveCount(0);
  await expect(page.getByTestId('portal-payments-link')).toHaveCount(0);
  const nav = isMobile(page)
    ? page.getByRole('navigation', { name: 'Navegação inferior' })
    : page.getByRole('navigation', { name: 'Navegação do portal' });
  await expect(nav.getByRole('link', { name: 'Pagamentos' })).toHaveCount(0);

  for (const path of ['/portal/pagamentos', `/portal/pagamentos/${charge.entryUlid}`]) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(403);
    await expect(page.getByRole('heading', { name: 'Você não tem acesso a isto' })).toBeVisible();
    await expect(page.getByText(charge.description)).toHaveCount(0);
    await expect(page.getByText(/R\$\s1\.500,00/)).toHaveCount(0);
  }
});
