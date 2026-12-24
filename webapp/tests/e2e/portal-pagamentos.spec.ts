import { expectNoOverflowAt } from './commercial-helpers';
import { expect, isMobile, login, test, waitForHydration } from './fixtures';
import {
  configureE2ePix,
  seedFinanceAccount,
  seedPortalPayments,
  tinyPdf,
} from './payment-helpers';
import { ownerOfTest } from './planning-helpers';

/**
 * Pagamentos no portal do cliente (ESPEC-FASES-2-4, A.18, E.1 I2 e H.2.6; passo F4-12), no celular
 * (390 px) e no desktop:
 *
 * - client_admin: o cartão "Você tem 1 pagamento em aberto" no "Seu painel", "Pagamentos" no menu
 *   de cima (e fora da barra de baixo), as abas com a contagem e o estado vazio que diz o próximo
 *   passo, o detalhe com o Pix pronto e o "Já paguei";
 * - client_viewer do mesmo cliente: não vê "Pagamentos" nem o cartão, e o endereço direto responde
 *   403 com a tela "Você não tem acesso a isto" (sem tela técnica);
 * - passo F4-13: o client_admin paga de verdade — avisa "Já paguei", a agência (outra sessão) vê o
 *   aviso no histórico de cobrança, registra o recebimento e a nota com o PDF, e o portal passa a
 *   mostrar a cobrança em **Pagos** (com a nota) e a nota em **Notas fiscais**; o "Seu painel" troca o
 *   cartão pelo link discreto.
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

test('client_admin paga: a agência registra o recebimento e a nota; o portal mostra em Pagos e em Notas fiscais', async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.slow();
  await configureE2ePix();
  const { charge, admin } = await seedPortalPayments();
  const account = `Banco Portal ${charge.tag}`;
  await seedFinanceAccount(account);

  // O cliente avisa que pagou pelo portal.
  await login(page, admin.email);
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto(`/portal/pagamentos/${charge.entryUlid}`);
  const open = page.getByTestId('payer-notice-open');
  await waitForHydration(open);
  await open.click();
  await page.getByLabel('Algum recado? (opcional)').fill('Paguei pelo Pix hoje cedo.');
  await page.getByRole('button', { name: 'Avisar que paguei' }).click();
  await expect(page.getByTestId('payer-notice-done')).toContainText('Pronto, avisamos a RecJota.');

  // A agência, em outra sessão: vê o aviso, registra o recebimento e a nota com o PDF.
  const number = String(Date.now()).slice(-9);
  const agency = await browser.newContext({
    baseURL,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    viewport: page.viewportSize() ?? undefined,
    extraHTTPHeaders: {
      'X-Forwarded-For': `198.19.${testInfo.repeatEachIndex % 250}.${(testInfo.workerIndex % 250) + 1}`,
    },
  });
  try {
    const office = await agency.newPage();
    await login(office, await ownerOfTest('portal-pagamentos'));
    await expect(office).toHaveURL(/\/painel$/);
    await office.goto(`/painel/financeiro/titulos/${charge.entryUlid}`);
    await expect(office.getByTestId('entry-collections')).toContainText('Cliente avisou que pagou');
    await expect(office.getByTestId('entry-collections')).toContainText(
      'Paguei pelo Pix hoje cedo.',
    );
    const payment = office.getByTestId('payment-form');
    await waitForHydration(payment);
    await payment
      .getByLabel('Conta', { exact: true })
      .selectOption({ label: `${account} (Conta bancária)` });
    await expect(payment.getByLabel('Valor recebido')).toHaveValue('1500,00');
    await payment.getByRole('button', { name: 'Registrar recebimento' }).click();
    await expect(office.getByTestId('page-success')).toContainText('Título pago.');

    await office
      .getByTestId('entry-invoice')
      .getByRole('link', { name: 'Registrar nota emitida' })
      .click();
    const invoiceForm = office.getByTestId('register-invoice').getByTestId('invoice-form');
    await waitForHydration(invoiceForm.getByRole('button', { name: 'Registrar nota' }));
    await invoiceForm.getByLabel('Número da nota').fill(number);
    await expect(invoiceForm.getByLabel('Mostrar a nota ao cliente em Pagamentos')).toBeChecked();
    await invoiceForm.getByRole('button', { name: 'Registrar nota' }).click();
    await expect(office.getByTestId('page-success')).toContainText(`Nota ${number} registrada.`);
    const row = office
      .getByTestId('invoices-list')
      .getByRole('listitem')
      .filter({ hasText: `NFS-e ${number}` });
    const upload = row.getByTestId('invoice-upload');
    await waitForHydration(upload.getByRole('button', { name: 'Enviar arquivo' }));
    await upload.getByLabel('Arquivo').setInputFiles({
      name: `nfse-${number}.pdf`,
      mimeType: 'application/pdf',
      buffer: tinyPdf(`nfse portal ${number}`),
    });
    await upload.getByRole('button', { name: 'Enviar arquivo' }).click();
    await expect(row.getByRole('link', { name: /PDF da nota fiscal: nfse-/ })).toBeVisible();
  } finally {
    await agency.close();
  }

  // De volta ao portal: nada em aberto, o pago com a nota e a nota em Notas fiscais.
  await page.goto('/portal/pagamentos');
  const tabs = page.getByTestId('portal-payments-tabs');
  await expect(tabs.getByRole('link', { name: 'Em aberto (0)' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByTestId('portal-payments-empty-aberto')).toContainText(
    'Quando a RecJota lançar uma cobrança, ela aparece aqui com o Pix pronto.',
  );
  await tabs.getByRole('link', { name: 'Pagos (1)' }).click();
  await expect(page).toHaveURL(/\/portal\/pagamentos\?aba=pagos$/);
  const paid = page.getByTestId('portal-payment-card').filter({ hasText: charge.description });
  await expect(paid).toContainText('Pago em');
  const invoiceLink = paid.getByTestId('portal-payment-invoice');
  await expect(invoiceLink).toHaveText('Baixar nota fiscal (PDF)');
  const fromCard = await page.request.get((await invoiceLink.getAttribute('href')) as string);
  expect(fromCard.status()).toBe(200);
  expect(fromCard.headers()['content-disposition']).toMatch(/^attachment;.*nfse-/);
  expect(fromCard.headers()['cache-control']).toBe('private, no-store');
  await expectNoOverflowAt(page, [390, 320]);

  await tabs.getByRole('link', { name: 'Notas fiscais (1)' }).click();
  const invoiceRow = page.getByTestId('portal-invoice-row');
  await expect(invoiceRow).toContainText(`NFS-e ${number} · emitida em`);
  const pdf = await page.request.get(
    (await invoiceRow.getByTestId('portal-invoice-pdf').getAttribute('href')) as string,
  );
  expect(pdf.status()).toBe(200);
  expect((await pdf.body()).subarray(0, 5).toString('latin1')).toBe('%PDF-');
  await expectNoOverflowAt(page, [390, 320]);

  // O detalhe do pago e o "Seu painel" sem cobrança em aberto.
  await page.goto(`/portal/pagamentos/${charge.entryUlid}`);
  await expect(page.getByTestId('pix-block')).toHaveCount(0);
  await expect(page.getByText(/Pago em/).first()).toBeVisible();
  await page.goto('/portal');
  await expect(page.getByTestId('portal-payments-pending')).toHaveCount(0);
  await expect(page.getByTestId('portal-payments-link')).toBeVisible();
});
