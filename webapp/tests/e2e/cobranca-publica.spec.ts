import { expectNoOverflowAt } from './commercial-helpers';
import { textContrast } from './contrast-helpers';
import { expect, isMobile, test, waitForHydration } from './fixtures';
import { configureE2ePix, payerNoticeOf, seedCharge } from './payment-helpers';

/**
 * Cobrança pelo link, sem conta (ESPEC-FASES-2-4, H.2.5 e H.9; passo F4-12), no celular (390 px) e
 * no desktop:
 *
 * - abrir `/pagar/<token>`: título genérico "Cobrança — RecJota" (a prévia do WhatsApp não mostra
 *   valor nem nome), `noindex` e `no-referrer`, o saldo e o vencimento, sem rolagem lateral a 390 e
 *   320 px e com contraste AA;
 * - **Copiar código Pix**: o código vai para a área de transferência igual ao da caixa; se a cópia
 *   automática for recusada, o aviso manda tocar e segurar no código (que já está à vista);
 * - o QR: aberto no desktop; atrás de **Ver QR Code** no celular;
 * - **Já paguei, avisar a RecJota**: recado opcional, **Avisar que paguei** e o aviso pronto, com o
 *   foco nele;
 * - os estados: pago, cancelado, link revogado (200 com o próximo passo) e o inexistente (404);
 * - passo F4-13: o boleto (abrir no banco com o host à vista, copiar a linha digitável e baixar o PDF
 *   como anexo, `private, no-store`; o arquivo só da agência dá 404 e nem aparece) e o pago com a
 *   nota visível (o PDF da nota baixa pelo próprio link). O "Já paguei" fica no histórico de
 *   cobrança e adia a régua. Os cabeçalhos de `/pagar/` estão em `cache-cabecalhos.spec.ts`.
 */

test('abrir o link, copiar o Pix, ver o QR e avisar "Já paguei"', async ({ page, baseURL }) => {
  await configureE2ePix();
  const charge = await seedCharge();
  await page
    .context()
    .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL })
    .catch(() => undefined);

  const response = await page.goto(`/pagar/${charge.token}`);
  expect(response?.status()).toBe(200);
  expect(response?.headers()['referrer-policy']).toBe('no-referrer');
  expect(response?.headers()['x-robots-tag']).toContain('noindex');
  await expect(page).toHaveTitle('Cobrança — RecJota');
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);

  await expect(page.getByText(`COBRANÇA ${charge.code}`)).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: charge.description })).toBeVisible();
  await expect(page.getByText(`Cliente: ${charge.clientName}`)).toBeVisible();
  await expect(page.getByTestId('charge-balance')).toHaveText(/R\$\s1\.500,00/);
  await expect(page.getByTestId('charge-due')).toContainText('Vence em');
  // Contraste AA nos dois temas (o tema do aparelho vale na página pública).
  for (const scheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const testId of ['charge-balance', 'charge-due', 'pix-receiver', 'pix-code']) {
      expect(
        await textContrast(page.getByTestId(testId)),
        `${testId} (${scheme})`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  }
  await expect(page.getByTestId('pix-receiver')).toContainText(
    'Confira o nome no app do banco antes de confirmar.',
  );
  await expectNoOverflowAt(page, [390, 320]);

  // QR: aberto a partir de 640 px; no celular, atrás de "Ver QR Code".
  const block = page.getByTestId('pix-block');
  if (isMobile(page)) {
    await expect(block.getByTestId('pix-qr-desktop')).toBeHidden();
    await block.getByText('Ver QR Code').click();
    await expect(block.getByTestId('pix-qr-mobile').getByRole('img')).toBeVisible();
  } else {
    await expect(block.getByTestId('pix-qr-desktop').getByRole('img')).toBeVisible();
    await expect(block.getByText('Ver QR Code')).toBeHidden();
  }
  await expect(block.getByRole('img').first()).toHaveAttribute(
    'aria-label',
    /QR Code do Pix de R\$\s1\.500,00/,
  );

  // Copiar: o código na área de transferência é o mesmo da caixa.
  const code = (await block.getByTestId('pix-code').textContent())?.trim() ?? '';
  expect(code).toMatch(/^000201/);
  const copy = block.getByTestId('pix-copy');
  await waitForHydration(copy);
  await copy.click();
  await expect(block).toContainText(
    'Código copiado. Abra o app do banco, escolha Pix copia e cola e cole.',
  );
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code);

  // Já paguei: recado opcional e o aviso pronto com o foco.
  const open = page.getByTestId('payer-notice-open');
  await waitForHydration(open);
  await open.click();
  const message = page.getByLabel('Algum recado? (opcional)');
  await expect(message).toBeFocused();
  await message.fill('Paguei pelo app do banco agora há pouco.');
  await expectNoOverflowAt(page, [390, 320]);
  await page.getByRole('button', { name: 'Avisar que paguei' }).click();
  const done = page.getByTestId('payer-notice-done');
  await expect(done).toContainText('Pronto, avisamos a RecJota.');
  await expect(done).toBeFocused();
  await expect(page.getByTestId('charge-whatsapp')).toHaveAttribute('href', /wa\.me/);
  // O aviso entrou no histórico de cobrança e adiou a régua de lembretes (não registra recebimento).
  await expect.poll(() => payerNoticeOf(charge.entryUlid)).toMatchObject({ notices: 1 });
  expect((await payerNoticeOf(charge.entryUlid)).snoozedUntil).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

test('cópia automática recusada: o aviso manda tocar e segurar no código', async ({ page }) => {
  await configureE2ePix();
  const charge = await seedCharge();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('negado (e2e)')) },
    });
  });
  await page.goto(`/pagar/${charge.token}`);
  const copy = page.getByTestId('pix-copy');
  await waitForHydration(copy);
  await copy.click();
  await expect(page.getByTestId('pix-block')).toContainText(
    'Não deu para copiar automaticamente. Toque e segure no código acima para copiar.',
  );
  // O código continua na caixa, selecionável; nenhum campo repetido.
  await expect(page.getByTestId('pix-block').getByRole('textbox')).toHaveCount(0);
  await expect(page.getByTestId('pix-code')).toHaveCSS('user-select', 'all');
});

test('pago, cancelado e link revogado dizem o que aconteceu; o inexistente é 404', async ({
  page,
}) => {
  const paid = await seedCharge({ state: 'paid' });
  await page.goto(`/pagar/${paid.token}`);
  await expect(page.getByTestId('charge-state-paid')).toContainText('Pagamento confirmado');
  await expect(page.getByTestId('charge-state-paid')).toContainText('Obrigado!');
  await expect(page.getByTestId('pix-block')).toHaveCount(0);
  await expectNoOverflowAt(page, [390, 320]);

  const canceled = await seedCharge({ state: 'canceled' });
  await page.goto(`/pagar/${canceled.token}`);
  await expect(page.getByTestId('charge-state-canceled')).toContainText(
    'Esta cobrança foi cancelada pela RecJota.',
  );
  await expect(page.getByText('Combinado cancelado (e2e)')).toHaveCount(0);

  const revoked = await seedCharge({ state: 'revoked' });
  await page.goto(`/pagar/${revoked.token}`);
  await expect(page.getByTestId('charge-state-unavailable')).toContainText(
    'Peça um link novo à RecJota pelo WhatsApp.',
  );
  await expect(page.getByTestId('public-contact')).toBeVisible();
  await expect(page.getByText(revoked.description)).toHaveCount(0);

  const missing = await page.goto(`/pagar/${'Z'.repeat(64)}`);
  expect(missing?.status()).toBe(404);
  await expect(page).toHaveTitle('Cobrança não encontrada');
  await expect(page.getByTestId('charge-not-found')).toContainText(
    'às vezes o WhatsApp corta o fim',
  );
  await expectNoOverflowAt(page, [390, 320]);
});

test('boleto pelo link: abrir no banco, copiar a linha digitável e baixar o PDF; arquivo só da agência → 404', async ({
  page,
  baseURL,
}) => {
  await configureE2ePix();
  const charge = await seedCharge({ boleto: true });
  await page
    .context()
    .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL })
    .catch(() => undefined);
  await page.goto(`/pagar/${charge.token}`);

  const boleto = page.getByTestId('boleto-block');
  await expect(boleto.getByRole('heading', { name: 'Boleto' })).toBeVisible();
  await expect(boleto.getByTestId('boleto-line')).toHaveText(charge.boletoLine ?? '');
  const open = boleto.getByTestId('boleto-open');
  await expect(open).toContainText('Abrir boleto (bb.com.br)');
  await expect(open).toHaveAttribute('href', /^https:\/\/www\.bb\.com\.br\/boleto\//);
  await expect(open).toHaveAttribute('target', '_blank');
  await expect(open).toHaveAttribute('rel', /noopener/);
  await expect(open).toHaveAttribute('referrerpolicy', 'no-referrer');

  const copy = boleto.getByTestId('boleto-copy');
  await waitForHydration(copy);
  await copy.click();
  await expect(boleto).toContainText(
    'Linha digitável copiada. No app do banco, escolha Pagar boleto e cole.',
  );
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(charge.boletoLine);

  // O PDF do boleto baixa como anexo, sem cache; o comprovante só da agência não aparece e dá 404.
  const href = await boleto.getByTestId('boleto-download').getAttribute('href');
  expect(href).toBe(`/pagar/${charge.token}/arquivo/${charge.boletoFileUlid}`);
  const file = await page.request.get(href as string);
  expect(file.status()).toBe(200);
  expect(file.headers()['content-type']).toBe('application/pdf');
  expect(file.headers()['content-disposition']).toMatch(/^attachment;.*boleto-/);
  expect(file.headers()['cache-control']).toBe('private, no-store');
  expect(file.headers()['x-content-type-options']).toBe('nosniff');
  expect((await file.body()).subarray(0, 5).toString('latin1')).toBe('%PDF-');
  await expect(page.getByText(/comprovante-interno-/)).toHaveCount(0);
  const hidden = await page.request.get(`/pagar/${charge.token}/arquivo/${charge.hiddenFileUlid}`);
  expect(hidden.status()).toBe(404);
  expect(await hidden.text()).toContain('Voltar à cobrança');
  await expectNoOverflowAt(page, [390, 320]);
});

test('pago com a nota visível: a confirmação e o PDF da nota pelo próprio link', async ({
  page,
}) => {
  const paid = await seedCharge({ state: 'paid', invoice: true });
  await page.goto(`/pagar/${paid.token}`);
  await expect(page.getByTestId('charge-state-paid')).toContainText('Pagamento confirmado');
  await expect(page.getByTestId('pix-block')).toHaveCount(0);
  await expect(page.getByTestId('boleto-block')).toHaveCount(0);
  const pdf = page.getByTestId('charge-invoice-pdf');
  await expect(pdf).toHaveText('Baixar nota fiscal (PDF)');
  const href = await pdf.getAttribute('href');
  expect(href).toBe(`/pagar/${paid.token}/arquivo/${paid.invoicePdfUlid}`);
  const file = await page.request.get(href as string);
  expect(file.status()).toBe(200);
  expect(file.headers()['content-disposition']).toMatch(
    new RegExp(`^attachment;.*nfse-${paid.invoiceNumber}`),
  );
  expect(file.headers()['cache-control']).toBe('private, no-store');
  await expectNoOverflowAt(page, [390, 320]);
});
