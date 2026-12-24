import { readFile } from 'node:fs/promises';
import type { Locator, Page } from '@playwright/test';
import { expectNoOverflowAt } from './commercial-helpers';
import { textContrast } from './contrast-helpers';
import { DEMO, DEMO_PASSWORD, expect, login, test, waitForHydration } from './fixtures';
import { E2E_PIX, seedCharge, tinyPdf } from './payment-helpers';
import { ownerOfTest, planningClient, suffix, withDatabase } from './planning-helpers';

/**
 * Financeiro completo no painel (ESPEC-FASES-2-4, H.2, H.7 e H.11; passo F4-13), no celular
 * (390 px) e no desktop. A operação do dia a dia (lançar, cobrar, receber e estornar um título
 * avulso) fica em `financeiro-operacao.spec.ts`; aqui:
 *
 * - o owner configura o financeiro em Configurações › Financeiro: cadastra a conta e salva a
 *   chave Pix com a senha (a senha errada diz o que aconteceu e o que fazer, no próprio campo);
 * - cria o fee mensal de um cliente (a prévia diz o que vai sair; o aviso diz quantas parcelas já
 *   estão em A receber), registra um recebimento parcial, estorna, registra o total, registra a
 *   nota emitida com o PDF e baixa o CSV para o contador (movimentos e títulos);
 * - o gestor só vê A receber dos clientes vinculados: sem abas, cobra mas não recebe, e o resto do
 *   Financeiro (a pagar, caixa, margem, fees, notas, exportação, configurações) responde 403;
 * - nenhuma tela ganha rolagem lateral a 390 e 320 px; o foco aparece no teclado e o texto da
 *   linha vencida (com o selo em REC RED) tem contraste AA nos dois temas.
 */

/** O foco chega pelo teclado (Shift+Tab e Tab) e o contorno aparece. */
async function expectKeyboardFocusRing(page: Page, target: Locator): Promise<void> {
  await target.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(target).toBeFocused();
  expect(
    await target.evaluate((element) => getComputedStyle(element).outlineStyle),
    'contorno do foco',
  ).toBe('solid');
}

async function downloadCsv(page: Page, kind: 'movimentos' | 'titulos'): Promise<string> {
  const form = page.getByTestId('finance-export');
  await form
    .getByLabel('O que exportar')
    .selectOption(kind === 'movimentos' ? 'movimentos' : 'titulos');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    form.getByRole('button', { name: 'Baixar CSV' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(
    new RegExp(`^financeiro-${kind}-\\d{4}-\\d{2}-\\d{2}-a-\\d{4}-\\d{2}-\\d{2}\\.csv$`),
  );
  return readFile(await download.path(), 'utf8');
}

test('owner: conta e Pix, fee mensal, recebimento parcial, estorno, total, nota com PDF e CSV', async ({
  page,
}) => {
  test.slow();
  const tag = suffix();
  const client = await planningClient(`Clínica Fee ${tag}`, []);
  const account = `Banco Fee ${tag}`;
  const fee = `Gestão de redes ${tag}`;
  await login(page, await ownerOfTest('financeiro'));
  await expect(page).toHaveURL(/\/painel$/);

  // Configurações › Financeiro: a conta onde o dinheiro entra.
  await page.goto('/painel/financeiro/configuracoes');
  await expect(page).toHaveTitle(/Financeiro · Configurações/);
  const accountForm = page.getByTestId('account-form');
  await waitForHydration(accountForm.getByRole('button', { name: 'Salvar conta' }));
  await accountForm.getByLabel('Nome').fill(account);
  await accountForm.getByLabel('Saldo', { exact: true }).fill('1.000,00');
  await accountForm.getByRole('button', { name: 'Salvar conta' }).click();
  await expect(accountForm).toContainText(
    'Conta salva. O saldo de hoje já entra no fluxo de caixa.',
  );
  await expect(page.getByTestId('settings-accounts')).toContainText(account);

  // A chave Pix pede a senha: errada, o próprio campo diz o que fazer.
  const pixForm = page.getByTestId('pix-form');
  await pixForm.getByLabel('Chave').fill(E2E_PIX.key);
  await pixForm.getByLabel('Nome do recebedor').fill(E2E_PIX.merchantName);
  await pixForm.getByLabel('Cidade').fill(E2E_PIX.merchantCity);
  const password = pixForm.getByLabel('Digite sua senha para confirmar');
  await password.fill('senha-errada-e2e');
  await pixForm.getByRole('button', { name: 'Salvar chave Pix' }).click();
  await expect(password).toHaveAttribute('aria-invalid', 'true');
  await expect(pixForm).toContainText('Senha incorreta. Digite a senha que você usa para entrar.');
  await expect(password).toBeFocused();
  await pixForm.getByLabel('Digite sua senha para confirmar').fill(DEMO_PASSWORD);
  await pixForm.getByRole('button', { name: 'Salvar chave Pix' }).click();
  await expect(pixForm).toContainText(
    'Chave Pix salva. Mandamos um aviso por e-mail a todos os proprietários.',
  );
  await expect(page.getByTestId('settings-pix')).toContainText('11.222.333/0001-81');
  await expectNoOverflowAt(page, [390, 320]);

  // Novo fee mensal do cliente (vindo da seção do cliente, com ele já escolhido).
  await page.goto(`/painel/financeiro/fees/novo?cliente=${client.ulid}`);
  const feeForm = page.getByTestId('fee-form');
  await waitForHydration(feeForm.getByRole('button', { name: 'Criar fee mensal' }));
  await expect(feeForm.getByLabel('Cliente')).toHaveValue(client.ulid);
  await feeForm.getByLabel('Descrição').fill(fee);
  await feeForm.getByLabel('Valor', { exact: true }).fill('2.000,00');
  await feeForm.getByLabel('Conta prevista (opcional)').selectOption({ label: account });
  await expect(feeForm.getByTestId('fee-preview')).not.toBeEmpty();
  await expectNoOverflowAt(page, [390, 320]);
  await feeForm.getByRole('button', { name: 'Criar fee mensal' }).click();
  await expect(page).toHaveURL(/\/painel\/financeiro\/fees\/[0-9A-HJKMNP-TV-Z]{26}/);
  const created = page.getByTestId('page-success');
  await expect(created).toContainText(
    /Fee criado\. (\d+ parcelas já estão|1 parcela já está) em A receber\./,
  );
  await expect(page.getByTestId('page-feedback')).toBeFocused();
  await expect(page.getByTestId('fee-detail')).toContainText('R$ 2.000,00');
  const feeRows = page.getByTestId('fee-entry-rows').getByTestId('receivable-row');
  await expect(feeRows.first()).toContainText(fee);
  await expectNoOverflowAt(page, [390, 320]);

  // Abre a primeira parcela do fee e registra um recebimento parcial.
  await feeRows.first().getByRole('link').first().click();
  await expect(page).toHaveURL(/\/painel\/financeiro\/titulos\/[0-9A-HJKMNP-TV-Z]{26}/);
  const entryUrl = page.url();
  let payment = page.getByTestId('payment-form');
  await waitForHydration(payment);
  await expect(payment.getByLabel('Conta', { exact: true })).toHaveValue(/.+/);
  await payment.getByLabel('Valor recebido').fill('500,00');
  await expect(payment.getByTestId('payment-summary')).toHaveText(
    /Abate R\$\s500,00 · faltam R\$\s1\.500,00\./,
  );
  await payment.getByRole('button', { name: 'Registrar recebimento' }).click();
  await expect(page.getByTestId('page-success')).toContainText(
    /Recebimento de R\$\s500,00 registrado\. Faltam R\$\s1\.500,00\./,
  );
  await expect(page.getByTestId('entry-payments').getByTestId('payment-row')).toHaveCount(1);
  await expect(page.getByTestId('entry-values')).toContainText(/R\$\s1\.500,00/);

  // Estorna o parcial (motivo obrigatório): o título volta a dever tudo.
  await page.getByTestId('payment-void-open').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Motivo do estorno').fill('Valor lançado no fee errado.');
  await dialog.getByRole('button', { name: 'Estornar' }).click();
  await expect(page.getByTestId('page-success')).toContainText('Recebimento estornado.');
  await expect(page.getByTestId('entry-payments')).toContainText('Estornado');

  // Recebimento total: o título fica pago e o formulário sai da tela.
  payment = page.getByTestId('payment-form');
  await waitForHydration(payment);
  await payment.getByLabel('Valor recebido').fill('2.000,00');
  await expect(payment.getByTestId('payment-summary')).toContainText('o título fica PAGO.');
  await payment.getByRole('button', { name: 'Registrar recebimento' }).click();
  await expect(page.getByTestId('page-success')).toContainText(
    /Recebimento de R\$\s2\.000,00 registrado\. Título pago\./,
  );
  await expect(page.getByTestId('payment-form')).toHaveCount(0);
  await expect(page.getByTestId('entry-payments').getByTestId('payment-row')).toHaveCount(2);
  await expectNoOverflowAt(page, [390, 320]);

  // Nota emitida: do título pago para "Registrar nota emitida" do cliente, com a soma pronta.
  await page
    .getByTestId('entry-invoice')
    .getByRole('link', { name: 'Registrar nota emitida' })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/painel/financeiro/notas\\?cliente=${client.ulid}#registrar-nota$`),
  );
  const register = page.getByTestId('register-invoice');
  await expect(register).toContainText(client.name);
  await expect(register.getByRole('link', { name: 'Abrir Emissor Nacional ↗' })).toHaveAttribute(
    'target',
    '_blank',
  );
  const invoiceForm = register.getByTestId('invoice-form');
  await waitForHydration(invoiceForm.getByRole('button', { name: 'Registrar nota' }));
  await expect(invoiceForm.getByLabel('Valor da nota')).toHaveValue('2.000,00');
  await expect(invoiceForm.getByRole('checkbox', { name: new RegExp(fee) })).toBeChecked();
  const number = String(Date.now()).slice(-9);
  await invoiceForm.getByLabel('Número da nota').fill(number);
  await invoiceForm.getByRole('button', { name: 'Registrar nota' }).click();
  // O último título pago ganhou a nota: o formulário dá lugar ao estado vazio, e o aviso vai para o
  // topo da página, com o foco (antes ia junto com o formulário e sumia).
  await expect(page.getByTestId('page-success')).toContainText(
    `Nota ${number} registrada. O cliente vê o PDF em Pagamentos.`,
  );
  await expect(page.getByTestId('page-feedback')).toBeFocused();
  await expect(register).toContainText('Nenhum recebimento sem nota.');
  const invoiceRow = page
    .getByTestId('invoices-list')
    .getByRole('listitem')
    .filter({ hasText: `NFS-e ${number} · ${client.name}` });
  await expect(invoiceRow).toContainText('o cliente vê');
  await expectNoOverflowAt(page, [390, 320]);

  // O PDF da nota vai na própria nota.
  const upload = invoiceRow.getByTestId('invoice-upload');
  await waitForHydration(upload.getByRole('button', { name: 'Enviar arquivo' }));
  await upload.getByLabel('Tipo').selectOption('invoice_pdf');
  await upload.getByLabel('Arquivo').setInputFiles({
    name: `nfse-${number}.pdf`,
    mimeType: 'application/pdf',
    buffer: tinyPdf(`nfse ${number}`),
  });
  await upload.getByRole('button', { name: 'Enviar arquivo' }).click();
  await expect(invoiceRow.getByRole('link', { name: /PDF da nota fiscal: nfse-/ })).toBeVisible();

  // De volta ao título: a nota aparece registrada.
  await page.goto(entryUrl);
  await expect(page.getByTestId('entry-invoice')).toContainText(`NFS-e ${number} registrada.`);

  // CSV para o contador: movimentos (sem o estornado) e títulos, com BOM e ponto e vírgula.
  await page.goto('/painel/financeiro/exportar');
  await expectNoOverflowAt(page, [390, 320]);
  const movements = await downloadCsv(page, 'movimentos');
  expect(movements.charCodeAt(0)).toBe(0xfeff);
  const movementLines = movements.split(/\r?\n/).filter((line) => line.includes(client.name));
  expect(movementLines).toHaveLength(1);
  expect(movementLines[0]).toContain(';2000,00;');
  expect(movementLines[0]).toContain(number);
  const entries = await downloadCsv(page, 'titulos');
  expect(entries.charCodeAt(0)).toBe(0xfeff);
  // Campo com espaço sai entre aspas (escapeCsvField), como no Excel.
  expect(entries.split(/\r?\n/)[0]).toContain('Código;"A receber ou a pagar";Situação;');
  expect(entries).toContain(fee);
});

test('gestor: só A receber dos vinculados, cobra mas não recebe; o resto do Financeiro → 403', async ({
  page,
}) => {
  const tag = suffix();
  const linked = await seedCharge({
    clientName: `Vinculado ${tag}`,
    dueInDays: -5,
  });
  const other = await seedCharge({ clientName: `Outro ${tag}` });
  // `seedCharge` cria o cliente sem ninguém vinculado: o gestor do seed passa a cuidar do primeiro.
  await linkGestor(linked.clientId);
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);

  await page.goto('/painel/financeiro');
  await expect(page).toHaveURL(/\/painel\/financeiro\/receber$/);
  await expect(page.getByRole('navigation', { name: 'Seções do Financeiro' })).toHaveCount(0);
  await expect(page.getByText('O que os seus clientes têm a pagar e as cobranças.')).toBeVisible();

  // Só o cliente vinculado; o filtro com outro cliente não mostra nada dele.
  await page.goto(`/painel/financeiro/receber?cliente=${await clientUlid(linked.clientId)}`);
  const row = page.getByTestId('receivables-list').getByTestId('receivable-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(linked.description);
  const badge = row.getByText('Vencido', { exact: true });
  await expect(badge).toBeVisible();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const [what, locator] of [
      ['cliente', row.getByText(linked.clientName, { exact: true })],
      ['descrição', row.getByText(linked.description)],
      ['selo vencido', badge],
      ['venceu há', row.getByText(/venceu há/)],
    ] as const) {
      expect(await textContrast(locator), `${what} (${scheme})`).toBeGreaterThanOrEqual(4.5);
    }
  }
  await page.emulateMedia({ colorScheme: null });
  await expectKeyboardFocusRing(page, row.getByRole('link').first());
  await expectNoOverflowAt(page, [390, 320]);

  await page.goto(`/painel/financeiro/receber?cliente=${await clientUlid(other.clientId)}`);
  await expect(page.getByText(other.description)).toHaveCount(0);

  // O título do vinculado: cobra (a folha abre e o foco volta ao fechar), não recebe.
  await page.goto(`/painel/financeiro/titulos/${linked.entryUlid}`);
  await expect(page.getByTestId('manager-cannot-register')).toContainText(
    'Quem registra o recebimento é o financeiro da agência.',
  );
  await expect(page.getByTestId('payment-form')).toHaveCount(0);
  const charge = page.getByTestId('entry-values').getByTestId('charge-open');
  await waitForHydration(charge);
  await charge.click();
  await expect(page.getByRole('dialog').getByTestId('charge-sheet')).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(charge).toBeFocused();

  // O título de cliente não vinculado e o resto do Financeiro: 403 com a tela de sempre.
  for (const path of [
    `/painel/financeiro/titulos/${other.entryUlid}`,
    '/painel/financeiro/pagar',
    '/painel/financeiro/fees',
    '/painel/financeiro/fluxo',
    '/painel/financeiro/margem',
    '/painel/financeiro/notas',
    '/painel/financeiro/exportar',
    '/painel/financeiro/configuracoes',
    '/painel/financeiro/novo?tipo=pagar',
  ]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(403);
    await expect(page.getByText('Você não tem acesso a isto').first()).toBeVisible();
    await expect(page.getByText(other.description)).toHaveCount(0);
  }
  const csv = await page.request.get(
    '/api/financeiro/exportar?de=2026-01-01&ate=2026-01-31&tipo=movimentos',
    { maxRedirects: 0 },
  );
  expect(csv.status()).toBe(403);
  expect(csv.headers()['content-type']).toContain('text/html');
});

async function linkGestor(clientId: number): Promise<void> {
  await withDatabase((db) =>
    db.query(
      `insert into client_user (client_id, user_id, role)
       select $1, id, 'gestor' from users where email = $2`,
      [clientId, DEMO.gestor.email],
    ),
  );
}

async function clientUlid(clientId: number): Promise<string> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ ulid: string }>('select ulid from clients where id = $1', [
      clientId,
    ]);
    return String(rows[0]?.ulid);
  });
}
