import { createHash } from 'node:crypto';
import {
  acceptByLink,
  expectNoOverflowAt,
  KNOWN_CODE,
  linkInWhatsApp,
  resetAgencyOtpLimit,
  seedKnownCode,
  seedQuote,
  typeCode,
} from './commercial-helpers';
import { DEMO, expect, login, test, waitForHydration } from './fixtures';
import { withDatabase } from './planning-helpers';

/**
 * Contrato de ponta a ponta (ESPEC-FASES-2-4, G.2.4, G.2.6, G.2.8 e D.3; passos C7, C10b, C11b e
 * C13), no celular (390 px) e no desktop:
 *
 * orçamento aceito pelo link (exige contrato) → "Gerar contrato" na página do orçamento → editor
 * (nota da minuta, quem assina pela RecJota, nada pendente) → "Enviar para assinatura" com a
 * confirmação da cessão → "Assinar pela RecJota" com o código no e-mail do representante → o link
 * do contratante (pelo WhatsApp) → CPF, caixas e código → PDF final com a página de evidências →
 * `/verificar/<código>`: o arquivo baixado dá "idêntico"; o mesmo arquivo com um byte trocado dá
 * "não é".
 *
 * Quem assina pela RecJota é sempre o owner do seed (tests/e2e/seed-quote.ts, modo `contract`):
 * dois testes simultâneos gravam o mesmo representante. O código vai para o driver `log` e o spec
 * semeia um código conhecido no desafio (`hmacOtpForApp`).
 */

test.describe.configure({ timeout: 180_000 });

/** Recarrega a página até o seletor aparecer (o PDF sai no worker, fora da requisição). */
async function reloadUntilVisible(
  page: import('@playwright/test').Page,
  testId: string,
): Promise<void> {
  await expect
    .poll(
      async () => {
        await page.reload();
        return page.getByTestId(testId).count();
      },
      { timeout: 90_000, intervals: [1_000, 2_000, 3_000] },
    )
    .toBeGreaterThan(0);
}

test('gerar → enviar → RecJota assina → cliente assina → PDF final → /verificar idêntico e alterado', async ({
  page,
}) => {
  const quote = await seedQuote('contract', 'contrato');
  await acceptByLink(page, quote.token, quote.recipientEmail);

  // 1) A agência gera o contrato na página do orçamento.
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/comercial/orcamentos/${quote.quoteUlid}`);
  await expect(page.getByTestId('quote-status')).toContainText(/Aceito/);
  const generate = page.getByRole('button', { name: 'Gerar contrato' });
  await waitForHydration(generate);
  await generate.click();
  await expect(page).toHaveURL(/\/painel\/comercial\/contratos\/[0-9A-HJKMNP-TV-Z]{26}\/editar/);
  const contractUlid = /contratos\/([0-9A-HJKMNP-TV-Z]{26})/.exec(page.url())?.[1] ?? '';

  // 2) Editor: a nota da minuta (sem cartório nem Lei 14.063), quem assina e nada pendente.
  const editor = page.getByTestId('contract-editor');
  await expect(editor.getByTestId('contract-legal-note')).toContainText('Minuta contrato-v1');
  await expect(editor).not.toContainText(/cart[óo]rio|14\.063/i);
  await expect(editor.getByTestId('contract-agency-signer')).toContainText(DEMO.owner.name);
  await expect(editor.getByTestId('contract-blockers')).toContainText('Nada pendente.');
  await expectNoOverflowAt(page, [390, 320]);

  // Sem a confirmação da cessão, o envio não sai e o erro fica junto da caixa.
  const send = editor.getByTestId('contract-send');
  await waitForHydration(send.getByTestId('contract-send-button'));
  await send.getByTestId('contract-send-button').click();
  await expect(send.getByRole('checkbox')).toHaveAttribute('aria-invalid', 'true');
  await send.getByRole('checkbox').check();
  await send.getByTestId('contract-send-button').click();
  await expect(page).toHaveURL(new RegExp(`/painel/comercial/contratos/${contractUlid}(\\?|$)`));

  // 3) A RecJota assina primeiro, com o código no e-mail do representante.
  const agency = page.getByTestId('agency-sign');
  const start = agency.getByTestId('agency-sign-start');
  await waitForHydration(start);
  await expectNoOverflowAt(page, [390, 320]);
  await resetAgencyOtpLimit(DEMO.owner.email);
  await start.click();
  const agencyForm = agency.getByTestId('agency-sign-form');
  await expect(agencyForm).toBeVisible();
  await expect(agencyForm.getByLabel('Código de 6 números')).toHaveAttribute(
    'autocomplete',
    'one-time-code',
  );
  await seedKnownCode(DEMO.owner.email);
  await typeCode(agencyForm, KNOWN_CODE);
  await agencyForm.getByTestId('agency-sign-confirm').click();
  const signed = agency.getByTestId('agency-sign-done');
  await expect(signed).toBeVisible();
  const whatsappHref =
    (await signed.getByRole('link', { name: /Abrir WhatsApp/ }).getAttribute('href')) ?? '';
  const contractLink = linkInWhatsApp(whatsappHref, '/contrato/');
  const token = new URL(contractLink).pathname.split('/').pop() ?? '';
  expect(token.length).toBeGreaterThan(20);

  // 4) O contratante assina pelo link: CPF, as duas caixas e o código. Antes, os cabeçalhos do
  // link de verdade (o 404 de um token qualquer fica em cache-cabecalhos.spec.ts).
  const headers = (await page.request.get(`/contrato/${token}`, { maxRedirects: 0 })).headers();
  expect(headers['referrer-policy']).toBe('no-referrer');
  expect(headers['x-robots-tag']).toBe('noindex, nofollow, noarchive');
  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['cache-control']).toContain('no-store');
  expect(headers['set-cookie']).toBeUndefined();
  await page.goto(`/contrato/${token}`);
  await expect(page).toHaveTitle(/^Contrato · /);
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
  await expect(page.getByTestId('quote-document')).toBeVisible();
  await expect(page.getByText(/Assinado pela RecJota|RecJota assinou/).first()).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);
  const open = page.getByTestId('contract-sign-open');
  await waitForHydration(open);
  await open.click();
  const signForm = page.getByTestId('contract-sign-form');
  await expect(signForm.getByRole('heading', { name: 'Confirme seu CPF' })).toBeFocused();
  await signForm.getByLabel('Confirme seu CPF').fill('529.982.247-25');
  for (const box of await signForm.getByRole('checkbox').all()) {
    await box.check();
  }
  await expectNoOverflowAt(page, [390, 320]);
  await signForm.getByTestId('contract-send-code').click();
  const codeForm = page.getByTestId('contract-code-form');
  await expect(codeForm).toBeVisible();
  await seedKnownCode(quote.recipientEmail);
  await typeCode(codeForm, KNOWN_CODE);
  await codeForm.getByTestId('contract-confirm').click();
  await expect(page.getByTestId('contract-sign-done')).toContainText('Assinatura registrada');

  // 5) PDF final: o link passa a mostrar "Contrato assinado" e o PDF com a página de evidências.
  await reloadUntilVisible(page, 'contract-final-pdf');
  await expect(page.getByTestId('contract-state-signed')).toBeVisible();
  const finalHref = (await page.getByTestId('contract-final-pdf').getAttribute('href')) ?? '';
  const download = await page.request.get(finalHref);
  expect(download.status()).toBe(200);
  expect(download.headers()['content-type']).toContain('application/pdf');
  const pdf = Buffer.from(await download.body());
  expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');

  // O hash publicado é o do arquivo baixado; o código de verificação vem da versão assinada.
  const stored = await withDatabase(async (db) => {
    const { rows } = await db.query<{ code: string; sha: string | null }>(
      `select v.verification_code as code, v.final_pdf_sha256 as sha
         from contracts c join contract_versions v on v.contract_id = c.id
        where c.ulid = $1 order by v.version desc limit 1`,
      [contractUlid],
    );
    return rows[0];
  });
  expect(stored?.sha).toBe(createHash('sha256').update(pdf).digest('hex'));
  const code = stored?.code ?? '';

  // 6) /verificar: o código digitado leva à página do documento; o arquivo certo é "idêntico".
  await page.goto('/verificar');
  const verifyForm = page.getByTestId('verify-form');
  await verifyForm.getByLabel('Código de verificação').fill(code.toLowerCase());
  await verifyForm.getByRole('button', { name: 'Verificar' }).click();
  await expect(page).toHaveURL(/\/verificar\/[0-9A-Z-]{16,19}$/);
  const result = page.getByTestId('verify-result');
  await expect(result).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);
  const input = page.getByTestId('verify-file-input');
  await waitForHydration(input);
  await input.setInputFiles({ name: 'contrato.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(page.getByTestId('verify-file-same')).toContainText(
    'Este arquivo é idêntico ao contrato assinado',
  );

  // Um byte trocado: "não é o contrato assinado".
  const altered = Buffer.from(pdf);
  const middle = Math.floor(altered.length / 2);
  altered[middle] = (altered[middle] ?? 0) ^ 0xff;
  await input.setInputFiles({
    name: 'contrato-alterado.pdf',
    mimeType: 'application/pdf',
    buffer: altered,
  });
  await expect(page.getByTestId('verify-file-different')).toContainText(
    'Este arquivo não é o contrato assinado',
  );
  await expect(page.getByTestId('verify-file-same')).toHaveCount(0);

  // 7) A página do contrato na agência mostra tudo assinado, o código e a trilha íntegra.
  await page.goto(`/painel/comercial/contratos/${contractUlid}`);
  await expect(page.getByTestId('contract-completed')).toBeVisible();
  // Gravado sem hífen; a tela mostra em blocos de 4 (XXXX-XXXX-XXXX-XXXX).
  await expect(page.getByTestId('contract-verification')).toContainText(
    code.match(/.{1,4}/g)?.join('-') ?? code,
  );
  await expect(page.getByTestId('trail-intact')).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);
});

test('/verificar: código malformado e código inexistente têm a mesma resposta (sem enumerar)', async ({
  page,
}) => {
  await page.goto('/verificar?codigo=abc');
  await expect(page.getByTestId('verify-form').getByRole('alert')).toContainText(
    'Código de verificação inválido.',
  );
  await expect(page.getByLabel('Código de verificação')).toHaveAttribute('aria-invalid', 'true');
  await expectNoOverflowAt(page, [390, 320]);

  const unknown = await page.goto('/verificar/ZZZZ-ZZZZ-ZZZZ-ZZZZ');
  const malformed = await page.request.get('/verificar/nao-e-um-codigo');
  expect(unknown?.status()).toBe(malformed.status());
  await expect(page.getByText('Documento não encontrado').first()).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);
});
