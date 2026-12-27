import { readFile } from 'node:fs/promises';
import type { Locator, Page } from '@playwright/test';
import pg from 'pg';
import { ulid as newUlid } from 'ulid';
import { expectNoOverflowAt } from './commercial-helpers';
import { textContrast } from './contrast-helpers';
import { DEMO, DEMO_PASSWORD, E2E_USERS, expect, login, test, waitForHydration } from './fixtures';
import { E2E_PIX, seedCharge, seedFinanceAccount, tinyPdf } from './payment-helpers';
import { ownerOfTest, planningClient, suffix, withDatabase } from './planning-helpers';
import { E2E_OWNER_DATABASE_URL } from './run-env';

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

/**
 * Campo (`.input`): o foco chega pelo teclado e aparece como o anel de 2 px (`ring-2`, um
 * box-shadow; o `outline` do campo é `none` de propósito, ARQUITETURA §15).
 */
async function expectFieldFocusRing(page: Page, target: Locator): Promise<void> {
  const ringOf = () => target.evaluate((element) => getComputedStyle(element).boxShadow);
  await target.blur();
  const resting = await ringOf();
  await target.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(target).toBeFocused();
  const focused = await ringOf();
  expect(focused, 'anel do foco no campo').not.toBe('none');
  expect(focused, 'anel do foco diferente do repouso').not.toBe(resting);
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

// ---------------------------------------------------------------------------
// Simples Nacional e Sicoob (ESPEC-FASE-5, D-D6 a D-D10; decisão 8 do dono, trilha D1)

/**
 * O imposto (`finance.tax`) é uma linha só da agência no banco do e2e: o teste que mexe nele segura
 * um advisory lock de sessão próprio (chave só do e2e; o app não usa), para o celular e o desktop não
 * gravarem ao mesmo tempo. A trava sai no `afterEach` (também quando o teste falha) e o Postgres solta
 * sozinho se o worker morrer (a conexão cai). Nenhum outro e2e lê o imposto.
 */
const TAX_LOCK_KEY = 'e2e:financeiro:imposto';
let taxLock: pg.Client | null = null;

async function lockTaxSetting(): Promise<void> {
  const client = new pg.Client({ connectionString: E2E_OWNER_DATABASE_URL });
  client.on('error', () => undefined);
  await client.connect();
  try {
    await client.query('set lock_timeout = 180000');
    await client.query('select pg_advisory_lock(hashtextextended($1, 0))', [TAX_LOCK_KEY]);
  } catch (error) {
    await client.end().catch(() => undefined);
    throw new Error(
      `A trava do imposto do e2e não saiu em 3 min (${error instanceof Error ? error.message : String(error)}). Veja em pg_locks (locktype = 'advisory') quem segura a trava e encerre essa execução.`,
    );
  }
  taxLock = client;
}

async function releaseTaxSetting(): Promise<void> {
  const client = taxLock;
  taxLock = null;
  await client?.end().catch(() => undefined);
}

async function readTaxSetting(): Promise<unknown> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ value: unknown }>(
      "select value from settings where key = 'finance.tax' and client_id is null",
    );
    return rows[0]?.value ?? null;
  });
}

async function writeTaxSetting(value: unknown): Promise<void> {
  await withDatabase(async (db) => {
    await db.query("delete from settings where key = 'finance.tax' and client_id is null");
    if (value !== null) {
      await db.query(
        `insert into settings (key, value, client_id, created_at, updated_at)
         values ('finance.tax', $1::jsonb, null, now(), now())`,
        [JSON.stringify(value)],
      );
    }
  });
}

/** Recebimento de hoje (Recife) numa conta da empresa: a base do imposto do mês no fluxo. */
async function seedReceiptToday(): Promise<void> {
  const account = `Conta DAS ${suffix()}`;
  await seedFinanceAccount(account);
  const charge = await seedCharge({ state: 'paid' });
  await withDatabase((db) =>
    db.query(
      `insert into finance_payments (ulid, entry_id, account_id, paid_on, cash_cents,
         principal_cents, method, idempotency_key)
       select $1, e.id, a.id, (now() at time zone 'America/Recife')::date, 150000, 150000, 'pix',
         gen_random_uuid()
         from finance_entries e, finance_accounts a
        where e.ulid = $2 and a.name = $3`,
      [newUlid(), charge.entryUlid, account],
    ),
  );
}

async function financeAccountCount(): Promise<number> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ total: string }>(
      'select count(*) as total from finance_accounts',
    );
    return Number(rows[0]?.total ?? 0);
  });
}

test.describe('Simples Nacional e Sicoob', () => {
  test.afterEach(async () => {
    await releaseTaxSetting();
  });

  test('imposto: Simples por padrão; alíquota em branco avisa e a provisão do DAS fica "indisponível" no fluxo; com a alíquota sai o DAS; o admin só lê', async ({
    page,
  }) => {
    test.slow();
    await lockTaxSetting();
    const previous = await readTaxSetting();
    try {
      // Base sem imposto configurado (o padrão) e um recebimento de hoje para o fluxo ter o que provisionar.
      await writeTaxSetting(null);
      await seedReceiptToday();
      await login(page, await ownerOfTest('financeiro-imposto'));
      await expect(page).toHaveURL(/\/painel$/);

      // Configurações › Imposto: Simples Nacional escolhido, alíquota em branco com o próximo passo.
      await page.goto('/painel/financeiro/configuracoes');
      const taxForm = page.getByTestId('tax-form');
      await waitForHydration(taxForm.getByRole('button', { name: 'Salvar imposto' }));
      const regime = taxForm.getByLabel('Regime tributário');
      await expect(regime).toHaveValue('simples_nacional');
      const rate = taxForm.getByLabel('Alíquota efetiva que o contador usa (%)');
      await expect(rate).toHaveValue('');
      await expect(taxForm.getByLabel('O DAS vence no dia')).toHaveValue('20');
      await expect(page.getByTestId('tax-rate-missing')).toHaveText(
        'Alíquota do DAS: não informada. Peça o número ao contador e preencha acima. Até lá, a provisão do DAS no fluxo de caixa fica indisponível.',
      );
      await expect(taxForm).toContainText('conforme o Fator R');
      await taxForm.getByRole('button', { name: 'Salvar imposto' }).click();
      await expect(taxForm).toContainText(
        'Imposto salvo. A projeção do fluxo de caixa já usa estes dados. A provisão do DAS fica indisponível até você informar a alíquota.',
      );
      await expectNoOverflowAt(page, [390, 320]);
      await expectFieldFocusRing(page, regime);

      // Fluxo: sem alíquota, a provisão do DAS é "indisponível" (nunca zero) e o botão leva ao campo.
      await page.goto('/painel/financeiro/fluxo');
      const unavailable = page.getByTestId('cashflow-tax-unavailable');
      await expect(unavailable).toContainText(
        'Provisão do DAS indisponível: falta a alíquota efetiva do Simples Nacional, que o contador informa. O saldo projetado abaixo não desconta o DAS.',
      );
      await expect(page.getByTestId('cashflow-tax-provisions')).toHaveCount(0);
      await expect(page.getByText(/DAS de [a-z]{3}\/\d{4}/)).toHaveCount(0);
      const inform = unavailable.getByRole('link', { name: 'Informar a alíquota' });
      await expectNoOverflowAt(page, [390, 320]);
      await expectKeyboardFocusRing(page, inform);
      await inform.click();
      await expect(page).toHaveURL(/\/painel\/financeiro\/configuracoes#imposto$/);

      // Alíquota escrita errado: o campo diz o que fazer; com vírgula, salva e o aviso some.
      const form = page.getByTestId('tax-form');
      await waitForHydration(form.getByRole('button', { name: 'Salvar imposto' }));
      const rateField = form.getByLabel('Alíquota efetiva que o contador usa (%)');
      await rateField.fill('seis');
      await form.getByRole('button', { name: 'Salvar imposto' }).click();
      await expect(rateField).toHaveAttribute('aria-invalid', 'true');
      await expect(form).toContainText(
        'Escreva a alíquota em %, com vírgula e até duas casas (como 12,34), ou deixe em branco até o contador informar.',
      );
      await rateField.fill('6,00');
      await form.getByRole('button', { name: 'Salvar imposto' }).click();
      await expect(form).toContainText(
        'Imposto salvo. A projeção do fluxo de caixa já usa estes dados.',
      );
      await expect(form).not.toContainText('fica indisponível até você informar');
      await expect(page.getByTestId('tax-rate-missing')).toHaveCount(0);

      // Com a alíquota, o fluxo mostra a provisão com o nome do imposto do regime.
      await page.goto('/painel/financeiro/fluxo');
      await expect(page.getByTestId('cashflow-tax-unavailable')).toHaveCount(0);
      await expect(page.getByTestId('cashflow-tax-provisions')).toContainText(
        /DAS de [a-z]{3}\/\d{4} em \d{2}\/\d{2}\/\d{4}: R\$\s[\d.]+,\d{2}/,
      );
      await expectNoOverflowAt(page, [390, 320]);

      // O admin vê o resumo só de leitura e, sem alíquota, o recado em vez do botão.
      await writeTaxSetting(null);
      await page.context().clearCookies();
      await login(page, E2E_USERS.admin.email);
      await expect(page).toHaveURL(/\/painel$/);
      await page.goto('/painel/financeiro/configuracoes');
      await expect(page.getByTestId('tax-form')).toHaveCount(0);
      const summary = page.getByTestId('tax-summary');
      await expect(summary).toContainText(
        'Regime: Simples Nacional · Alíquota do DAS: não informada (a provisão fica indisponível) · DAS no dia 20.',
      );
      await expect(summary).toContainText('Só o proprietário muda o regime, a alíquota e o dia.');
      await expectNoOverflowAt(page, [390, 320]);
      await page.goto('/painel/financeiro/fluxo');
      const adminUnavailable = page.getByTestId('cashflow-tax-unavailable');
      await expect(adminUnavailable).toContainText('Provisão do DAS indisponível');
      await expect(adminUnavailable).toContainText(
        'Peça ao proprietário para informar a alíquota em Configurações › Financeiro.',
      );
      await expect(adminUnavailable.getByRole('link')).toHaveCount(0);
      await expectNoOverflowAt(page, [390, 320]);
    } finally {
      await writeTaxSetting(previous);
    }
  });

  test('primeira conta: com a base sem nenhuma conta, "Cadastrar conta" já vem com o Sicoob (sem agência nem número)', async ({
    page,
  }) => {
    await login(page, await ownerOfTest('financeiro-sicoob'));
    await expect(page).toHaveURL(/\/painel$/);
    const before = await financeAccountCount();
    await page.goto('/painel/financeiro/configuracoes');
    const accountForm = page.getByTestId('account-form');
    await waitForHydration(accountForm.getByRole('button', { name: 'Salvar conta' }));
    const after = await financeAccountCount();
    const hint = page.getByTestId('first-account-hint');
    const suggested = (await hint.count()) > 0;
    // As contas só aumentam (nem a arquivada sai): com conta antes, nunca sugere; sem conta depois, sempre.
    if (before > 0) {
      expect(suggested, 'sugestão com conta já cadastrada').toBe(false);
    }
    if (after === 0) {
      expect(suggested, 'sugestão com a base sem conta').toBe(true);
    }
    await expect(accountForm.getByLabel(/ag[eê]ncia/i)).toHaveCount(0);
    if (suggested) {
      await expect(hint).toHaveText(
        'Já vem com a conta PJ do Sicoob. Mude o que precisar antes de salvar.',
      );
      await expect(accountForm.getByLabel('Nome')).toHaveValue('Sicoob PJ');
      await expect(accountForm.getByLabel('Tipo')).toHaveValue('bank');
      await expect(accountForm.getByLabel('Banco (opcional)')).toHaveValue('Sicoob');
      await expectNoOverflowAt(page, [390, 320]);
      await expectFieldFocusRing(page, accountForm.getByLabel('Nome'));
      await accountForm.getByLabel('Saldo', { exact: true }).fill('0,00');
      await accountForm.getByRole('button', { name: 'Salvar conta' }).click();
      await expect(accountForm).toContainText(
        'Conta salva. O saldo de hoje já entra no fluxo de caixa.',
      );
      await expect(page.getByTestId('settings-accounts')).toContainText('Sicoob PJ');
    } else {
      await expect(accountForm.getByLabel('Nome')).toHaveValue('');
      await expect(accountForm.getByLabel('Banco (opcional)')).toHaveValue('');
      await expectNoOverflowAt(page, [390, 320]);
    }
  });
});
