import {
  expectNoOverflowAt,
  fillAcceptanceStep1,
  KNOWN_CODE,
  seedKnownCode,
  seedQuote,
  typeCode,
} from './commercial-helpers';
import { expect, test, waitForHydration } from './fixtures';
import { withDatabase } from './planning-helpers';

/**
 * Aceite do orçamento pelo link público (ESPEC-FASES-2-4, D.3 e G.2.5; passos C11a e C13), no
 * celular (390 px) e no desktop:
 *
 * - aceite: documento com a marca, "Aceitar orçamento", passo 1 (dados e caixas), código errado
 *   (conta a tentativa e diz quantas restam), código certo (comprovante) e a página do link
 *   mostrando o aceite; o campo do código com `one-time-code`, teclado numérico, rótulo, região
 *   viva e alvos de 44 px;
 * - código vencido: o aceite não entra e a tela pede outro código;
 * - orçamento vencido e versão substituída: a página diz o que aconteceu e oferece pedir a versão
 *   atualizada (ou o link novo);
 * - recusa ("Não vou seguir") e ajuste ("Pedir ajuste"), com o erro no campo e o foco devolvido;
 * - sem conexão no "Enviar código" (`ConnectionBoundary`): o aviso não afirma nada, nada do que foi
 *   digitado se perde e, de volta à rede, o código sai.
 *
 * O portal (cartão do "Seu painel", Contratos e o aceite com o código da conta) está em
 * tests/e2e/comercial-portal.spec.ts. Nenhuma tela ganha rolagem lateral a 390 px nem a 320 px.
 */

test('link público: código errado conta a tentativa; o certo registra o aceite', async ({
  page,
}) => {
  const quote = await seedQuote('sent', 'aceite');
  await page.goto(`/orcamento/${quote.token}`);

  // Título genérico (sem nome nem valor) e o documento com o número.
  await expect(page).toHaveTitle(/^Orçamento · /);
  // O título do resumo; o documento guardado (conferido pelo hash) traz o próprio <h1>.
  await expect(
    page
      .getByTestId('quote-summary')
      .getByRole('heading', { level: 1, name: /Cobertura do evento/ }),
  ).toBeVisible();
  await expect(page.getByText(`ORÇAMENTO ${quote.number}`, { exact: false }).first()).toBeVisible();
  await expect(page.getByTestId('quote-document')).toBeVisible();
  await expect(page.getByTestId('quote-total')).toContainText('R$');
  await expectNoOverflowAt(page, [390, 320]);

  const form = await fillAcceptanceStep1(page, quote.recipientEmail);
  await expectNoOverflowAt(page, [390, 320]);
  await form.getByRole('button', { name: 'Enviar código' }).click();

  const codeStep = page.getByTestId('quote-accept-code');
  await expect(codeStep).toBeVisible();
  const field = codeStep.getByLabel('Código de 6 números');
  await expect(field).toBeFocused();
  // Acessibilidade do código (A.5): o teclado numérico e o preenchimento do SMS/e-mail.
  await expect(field).toHaveAttribute('autocomplete', 'one-time-code');
  await expect(field).toHaveAttribute('inputmode', 'numeric');
  await expect(codeStep.locator('[aria-live]').first()).toBeAttached();
  await seedKnownCode(quote.recipientEmail);
  await expectNoOverflowAt(page, [390, 320]);

  // Errado: o erro aparece no campo, diz quantas tentativas restam e o foco volta ao código.
  await typeCode(codeStep, '000000');
  const confirm = codeStep.getByRole('button', { name: 'Confirmar aceite' });
  expect((await confirm.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await confirm.click();
  await expect(codeStep).toContainText('Código incorreto.');
  await expect(codeStep).toContainText('Restam 4 tentativas.');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  // O erro do código fica numa região viva (o leitor de tela anuncia sem tirar o foco do campo).
  await expect(codeStep.locator('[aria-live="assertive"]')).toContainText('Código incorreto.');

  // A tentativa ficou gravada no desafio (o código errado confirma a transação com attempts + 1).
  const attempts = await withDatabase(async (db) => {
    const { rows } = await db.query<{ attempts: number }>(
      `select attempts from commercial_otp_challenges
        where email = $1 order by created_at desc limit 1`,
      [quote.recipientEmail.toLowerCase()],
    );
    return rows[0]?.attempts;
  });
  expect(attempts).toBe(1);

  // Certo: comprovante.
  await typeCode(codeStep, KNOWN_CODE);
  await confirm.click();
  const done = page.getByTestId('quote-accept-done');
  await expect(done).toBeVisible();
  await expect(done).toContainText('Pronto, Ana.');
  await expect(done.getByTestId('quote-receipt')).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);

  // Reabrir o link mostra o aceite (sem o formulário).
  await page.goto(`/orcamento/${quote.token}`);
  await expect(page.getByTestId('quote-state-accepted')).toBeVisible();
  await expect(page.getByTestId('quote-actions')).toHaveCount(0);
});

test('código vencido: o aceite não entra e a tela pede outro código', async ({ page }) => {
  const quote = await seedQuote('sent', 'vencido');
  await page.goto(`/orcamento/${quote.token}`);
  const form = await fillAcceptanceStep1(page, quote.recipientEmail);
  await form.getByRole('button', { name: 'Enviar código' }).click();
  const codeStep = page.getByTestId('quote-accept-code');
  await expect(codeStep).toBeVisible();
  const challenge = await seedKnownCode(quote.recipientEmail);
  // O código chegou, mas a pessoa demorou mais de 10 minutos.
  await withDatabase((db) =>
    db.query(
      `update commercial_otp_challenges set expires_at = now() - interval '1 minute'
        where ulid = $1`,
      [challenge],
    ),
  );

  await typeCode(codeStep, KNOWN_CODE);
  await codeStep.getByRole('button', { name: 'Confirmar aceite' }).click();
  await expect(codeStep.locator('[aria-live="assertive"]')).toContainText('Este código venceu.');
  await expect(codeStep.getByLabel('Código de 6 números')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByTestId('quote-accept-done')).toHaveCount(0);
  await expectNoOverflowAt(page, [390, 320]);

  // Nada foi aceito: o orçamento continua aguardando resposta.
  const status = await withDatabase(async (db) => {
    const { rows } = await db.query<{ status: string }>(
      'select status from quotes where ulid = $1',
      [quote.quoteUlid],
    );
    return rows[0]?.status;
  });
  expect(status).not.toBe('accepted');
});

test('orçamento vencido: a página diz que venceu e oferece pedir versão atualizada', async ({
  page,
}) => {
  const quote = await seedQuote('expired', 'expirado');
  await page.goto(`/orcamento/${quote.token}`);

  const state = page.getByTestId('quote-state-expired');
  await expect(state).toBeVisible();
  await expect(state).toContainText('Este orçamento venceu');
  await expect(page.getByTestId('quote-actions')).toHaveCount(0);
  await expect(page.getByTestId('quote-document')).toHaveCount(0);
  await expectNoOverflowAt(page, [390, 320]);

  const renewal = page.getByTestId('quote-renewal-form');
  await waitForHydration(renewal.getByRole('button', { name: 'Pedir versão atualizada' }));
  await renewal.getByLabel('Quer deixar um recado? (opcional)').fill('Podemos manter o valor?');
  await renewal.getByRole('button', { name: 'Pedir versão atualizada' }).click();
  await expect(page.getByTestId('quote-renewal-done')).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);
});

test('versão substituída: o link antigo diz que o orçamento foi atualizado e pede o link novo; o novo abre', async ({
  page,
}) => {
  const quote = await seedQuote('superseded', 'subst');
  await page.goto(`/orcamento/${quote.token}`);

  const state = page.getByTestId('quote-state-superseded');
  await expect(state).toBeVisible();
  await expect(state).toContainText('Este orçamento foi atualizado');
  await expect(page.getByTestId('quote-actions')).toHaveCount(0);
  await expect(page.getByTestId('quote-document')).toHaveCount(0);
  await expectNoOverflowAt(page, [390, 320]);

  const renewal = page.getByTestId('quote-renewal-form');
  const ask = renewal.getByRole('button').first();
  await waitForHydration(ask);
  await ask.click();
  await expect(page.getByTestId('quote-renewal-done')).toBeVisible();

  // O link da versão 2 abre o orçamento para responder.
  await page.goto(`/orcamento/${quote.currentToken}`);
  await expect(page.getByTestId('quote-document')).toBeVisible();
  await expect(page.getByTestId('quote-actions')).toBeVisible();
});

test('recusa: "Não vou seguir" com o motivo registra a resposta e o link passa a mostrar a recusa', async ({
  page,
}) => {
  const quote = await seedQuote('sent', 'recusa');
  await page.goto(`/orcamento/${quote.token}`);
  const actions = page.getByTestId('quote-actions');
  const decline = actions.getByRole('button', { name: 'Não vou seguir' });
  await waitForHydration(decline);
  await decline.click();

  const form = page.getByTestId('quote-decline-form');
  await expect(form.getByRole('heading', { name: 'Não vou seguir' })).toBeFocused();
  const reason = form.getByLabel('O que pesou na decisão?');
  const options = await reason.locator('option').allTextContents();
  expect(options.length).toBeGreaterThan(1);
  await reason.selectOption({ index: 1 });
  await form.getByLabel('Quer contar mais? (opcional)').fill('Vamos deixar para o ano que vem.');
  await expectNoOverflowAt(page, [390, 320]);
  await form.getByRole('button', { name: 'Enviar resposta' }).click();

  await expect(page.getByTestId('quote-declined')).toContainText(
    'Obrigado por avisar. A RecJota recebeu sua resposta.',
  );
  await page.goto(`/orcamento/${quote.token}`);
  await expect(page.getByTestId('quote-state-declined')).toBeVisible();
  await expect(page.getByTestId('quote-actions')).toHaveCount(0);
});

test('ajuste: "Pedir ajuste" vazio mostra o erro no campo; com o texto, envia e o foco volta ao botão', async ({
  page,
}) => {
  const quote = await seedQuote('sent', 'ajuste');
  await page.goto(`/orcamento/${quote.token}`);
  const change = page.getByTestId('quote-actions').getByRole('button', { name: 'Pedir ajuste' });
  await waitForHydration(change);
  await change.click();

  const form = page.getByTestId('quote-change-form');
  await form.getByRole('button', { name: 'Enviar pedido' }).click();
  const text = form.getByRole('textbox');
  await expect(text).toHaveAttribute('aria-invalid', 'true');
  await expect(text).toBeFocused();

  await text.fill('Dá para incluir mais 10 fotos tratadas?');
  await form.getByRole('button', { name: 'Enviar pedido' }).click();
  const done = page.getByTestId('quote-change-done');
  await expect(done).toContainText('Pedido enviado.');
  await expectNoOverflowAt(page, [390, 320]);

  await done.getByRole('button', { name: 'Voltar' }).click();
  await expect(
    page.getByTestId('quote-actions').getByRole('button', { name: 'Pedir ajuste' }),
  ).toBeFocused();
  // O orçamento continua aberto para aceitar (o ajuste não recusa).
  await expect(
    page.getByTestId('quote-actions').getByRole('button', { name: 'Aceitar orçamento' }),
  ).toBeVisible();
});

test('sem conexão no "Enviar código": o aviso não afirma nada, os dados ficam e, com a rede de volta, o código sai', async ({
  page,
}) => {
  const quote = await seedQuote('sent', 'offline');
  await page.goto(`/orcamento/${quote.token}`);
  const form = await fillAcceptanceStep1(page, quote.recipientEmail);

  await page.context().setOffline(true);
  await form.getByRole('button', { name: 'Enviar código' }).click();
  const alert = form.getByTestId('quote-accept-error');
  await expect(alert).toContainText('Sem conexão com o servidor');
  await expect(alert).toContainText('não deu para confirmar se o pedido chegou');
  await expect(form.getByLabel('Seu nome completo')).toHaveValue('Ana Souza');
  await expect(form.getByLabel('Seu e-mail (o código vai para ele)')).toHaveValue(
    quote.recipientEmail,
  );
  await expectNoOverflowAt(page, [390, 320]);

  await page.context().setOffline(false);
  await form.getByRole('button', { name: 'Enviar código' }).click();
  await expect(page.getByTestId('quote-accept-code')).toBeVisible();
});

test('link inexistente: "Orçamento não encontrado" sem dizer o porquê', async ({ page }) => {
  const response = await page.goto('/orcamento/token-que-nao-existe-0000000000000000000000');
  expect(response?.status()).toBe(404);
  await expect(page.getByTestId('quote-not-found')).toBeVisible();
  await expect(page).toHaveTitle(/Orçamento não encontrado/);
  await expectNoOverflowAt(page, [390, 320]);
});
