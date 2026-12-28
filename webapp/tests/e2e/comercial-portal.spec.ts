import {
  ACCEPTOR,
  expectNoOverflowAt,
  KNOWN_CODE,
  seedKnownCode,
  seedQuote,
  typeCode,
} from './commercial-helpers';
import { expect, isMobile, login, test, waitForHydration } from './fixtures';

/**
 * Comercial no portal do cliente (ESPEC-FASES-2-4, G.2.7 e D.3; passos C11a, C11b e C13), no
 * celular (390 px) e no desktop:
 *
 * - client_admin: o cartão "Orçamento ou contrato aguardando você" no "Seu painel", "Contratos" no
 *   menu de cima (e fora da barra de baixo, E.1 I2), a lista com a situação em texto, a página do
 *   orçamento e o aceite com o código no e-mail da conta;
 * - client_viewer do mesmo cliente: não vê "Contratos" nem o cartão, e o endereço direto (lista e
 *   orçamento) responde 403 com a tela "Você não tem acesso a isto" (sem tela técnica).
 *
 * O bloco do painel inicial da agência e a "Nova galeria" com o combinado do contrato são da frente
 * F4-8 + C12 (fora daqui).
 */

test('client_admin: cartão no Seu painel, Contratos e aceite com o código da conta', async ({
  page,
}) => {
  const quote = await seedQuote('sent', 'portal');
  await login(page, quote.clientAdminEmail);
  await expect(page).toHaveURL(/\/portal$/);

  const pending = page.getByTestId('portal-commercial-pending');
  await expect(pending).toContainText('Orçamento ou contrato aguardando você');
  await expect(pending.getByTestId('portal-pending-quote')).toContainText(quote.number);
  await expectNoOverflowAt(page, [390, 320]);

  // "Contratos" fica no menu de cima (desktop) e fora da barra de baixo (celular).
  if (isMobile(page)) {
    await expect(
      page
        .getByRole('navigation', { name: 'Navegação inferior' })
        .getByRole('link', { name: 'Contratos' }),
    ).toHaveCount(0);
  } else {
    await expect(
      page
        .getByRole('navigation', { name: 'Navegação do portal' })
        .getByRole('link', { name: 'Contratos' }),
    ).toBeVisible();
  }
  await pending.getByRole('link', { name: 'Ver todos em Contratos' }).click();
  await expect(page).toHaveURL(/\/portal\/contratos$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Contratos' })).toBeVisible();
  const row = page.getByTestId('portal-quote-row').filter({ hasText: quote.number });
  await expect(row).toContainText('Aguardando sua resposta');
  await expectNoOverflowAt(page, [390, 320]);

  // A aba Contratos sem contrato diz o próximo passo.
  await page.getByTestId('portal-commercial-tabs').getByRole('link', { name: 'Contratos' }).click();
  await expect(page).toHaveURL(/\/portal\/contratos\?aba=contratos$/);
  await expect(page.getByTestId('portal-contracts-empty')).toContainText(
    'Quando a RecJota enviar um contrato para assinatura',
  );
  await page
    .getByTestId('portal-commercial-tabs')
    .getByRole('link', { name: 'Orçamentos' })
    .click();

  await page.getByTestId('portal-quote-row').filter({ hasText: quote.number }).click();
  await expect(page).toHaveURL(new RegExp(`/portal/contratos/orcamentos/${quote.quoteUlid}$`));
  await expect(page).toHaveTitle(new RegExp(`Orçamento ${quote.number.replace('/', '\\/')}`));
  await expect(page.getByTestId('quote-document')).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);

  const open = page.getByTestId('quote-accept');
  await waitForHydration(open);
  await open.click();
  const form = page.getByTestId('quote-accept-form');
  await expect(form).toContainText('e-mail da sua conta');
  await form.getByLabel('Seu nome completo').fill(ACCEPTOR.name);
  await form.getByLabel('Seu CPF').fill(ACCEPTOR.cpf);
  await form.getByLabel('Seu cargo na empresa').fill(ACCEPTOR.role);
  for (const box of await form.getByRole('checkbox').all()) {
    await box.check();
  }
  await form.getByRole('button', { name: 'Enviar código' }).click();
  const codeStep = page.getByTestId('quote-accept-code');
  await expect(codeStep).toBeVisible();
  await expect(codeStep.getByLabel('Código de 6 números')).toHaveAttribute(
    'autocomplete',
    'one-time-code',
  );
  await seedKnownCode(quote.clientAdminEmail);
  await typeCode(codeStep, KNOWN_CODE);
  await codeStep.getByRole('button', { name: 'Confirmar aceite' }).click();
  await expect(page.getByTestId('quote-accept-done')).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);

  await page.goto('/portal/contratos');
  await expect(
    page.getByTestId('portal-quote-row').filter({ hasText: quote.number }),
  ).toContainText('Aceito');
  // Aceito, o cartão do "Seu painel" não mostra mais este orçamento.
  await page.goto('/portal');
  await expect(
    page.getByTestId('portal-pending-quote').filter({ hasText: quote.number }),
  ).toHaveCount(0);
});

test('client_viewer: não vê Contratos nem o cartão; a lista e o orçamento por endereço dão 403', async ({
  page,
}) => {
  const quote = await seedQuote('sent', 'leitor');
  await login(page, quote.viewerEmail);
  await expect(page).toHaveURL(/\/portal$/);

  await expect(page.getByTestId('portal-commercial-pending')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Ver orçamentos e contratos' })).toHaveCount(0);
  for (const name of ['Navegação do portal', 'Navegação inferior']) {
    await expect(
      page.getByRole('navigation', { name }).getByRole('link', { name: 'Contratos' }),
    ).toHaveCount(0);
  }
  await expectNoOverflowAt(page, [390, 320]);

  for (const url of [
    '/portal/contratos',
    '/portal/contratos?aba=contratos',
    `/portal/contratos/orcamentos/${quote.quoteUlid}`,
  ]) {
    const response = await page.goto(url);
    expect(response?.status(), url).toBe(403);
    await expect(page.getByRole('heading', { name: 'Você não tem acesso a isto' })).toBeVisible();
    // Nenhuma tela técnica: nem o documento, nem número, nem o código.
    await expect(page.getByTestId('quote-document')).toHaveCount(0);
    await expect(page.getByText(quote.number)).toHaveCount(0);
    await expectNoOverflowAt(page, [390, 320]);
  }
});
