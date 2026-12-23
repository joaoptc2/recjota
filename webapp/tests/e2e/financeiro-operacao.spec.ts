import type { Page } from '@playwright/test';
import { ulid as newUlid } from 'ulid';
import { DEMO, expect, login, test, waitForHydration } from './fixtures';
import {
  expectNoHorizontalOverflow,
  ownerOfTest,
  planningClient,
  suffix,
  withDatabase,
} from './planning-helpers';

/**
 * Operação do Financeiro no painel (ESPEC-FASES-2-4, H.2.2 e H.7; passos F4-10 e F4-11), no celular
 * (390 px) e no desktop:
 *
 * - o owner lança um a receber para um cliente próprio do teste, abre a folha **Cobrar** (registra
 *   o contato e copia o link), **registra o recebimento** com o resumo vivo ("Abate … o título fica
 *   PAGO.") e **estorna** com motivo — o título volta a ficar em aberto e o estorno fica na lista;
 * - as telas da operação e da gestão não ganham rolagem lateral a 390 px nem a 320 px;
 * - o gestor abre o Financeiro e cai em A receber.
 */

async function expectNoOverflowAt(page: Page, widths: readonly number[]): Promise<void> {
  const original = page.viewportSize();
  for (const width of widths) {
    await page.setViewportSize({ width, height: 800 });
    await expectNoHorizontalOverflow(page);
  }
  if (original !== null) {
    await page.setViewportSize(original);
  }
}

/** Conta e categoria de receita próprias do teste (a lista de categorias não depende de outro teste). */
async function financeSeed(tag: string): Promise<{ account: string; category: string }> {
  const account = `Banco e2e ${tag}`;
  const category = `Receita e2e ${tag}`;
  await withDatabase(async (db) => {
    await db.query(
      `insert into finance_accounts (ulid, name, kind, is_business, opening_balance_cents, opening_balance_on)
       values ($1, $2, 'bank', true, 0, current_date - 30)`,
      [newUlid(), account],
    );
    await db.query(`insert into finance_categories (ulid, name, kind) values ($1, $2, 'income')`, [
      newUlid(),
      category,
    ]);
  });
  return { account, category };
}

test('lançar a receber, cobrar, registrar recebimento e estornar', async ({ page }) => {
  const tag = suffix();
  const client = await planningClient(`Padaria e2e ${tag}`, []);
  const { account, category } = await financeSeed(tag);
  await page
    .context()
    .grantPermissions(['clipboard-read', 'clipboard-write'])
    .catch(() => undefined);
  await login(page, await ownerOfTest('financeiro-op'));
  await expect(page).toHaveURL(/\/painel$/);

  await page.goto(`/painel/financeiro/novo?tipo=receber&cliente=${client.ulid}`);
  const form = page.getByTestId('entry-form');
  await waitForHydration(form);
  await expect(form.getByLabel('Cliente', { exact: true })).toHaveValue(client.ulid);
  await form.getByLabel('Categoria').selectOption({ label: category });
  await form.getByLabel('Descrição').fill(`Ensaio de fotos ${tag}`);
  await form.getByLabel('Valor total').fill('1.500,00');
  await expectNoOverflowAt(page, [390, 320]);
  await form.getByRole('button', { name: 'Criar lançamento' }).click();

  await expect(page).toHaveURL(/\/painel\/financeiro\/titulos\/[0-9A-HJKMNP-TV-Z]{26}/);
  await expect(page.getByTestId('page-success')).toContainText('Lançamento a receber criado.');
  await expect(
    page.getByRole('heading', { name: `Ensaio de fotos ${tag}` }).first(),
  ).toBeAttached();
  await expectNoOverflowAt(page, [390, 320]);

  // Cobrar: registrar contato e copiar o link (o link só existe no retorno da ação).
  await page.getByTestId('entry-values').getByTestId('charge-open').click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByTestId('charge-sheet')).toBeVisible();
  await sheet.getByLabel('O que foi combinado').fill('Liguei e combinamos o Pix até sexta.');
  await sheet.getByRole('button', { name: 'Registrar contato' }).click();
  await expect(sheet.getByTestId('charge-outcome')).toContainText(
    'Contato registrado no histórico de cobrança.',
  );
  await sheet.getByTestId('charge-link').click();
  await expect(sheet).toContainText(/Link copiado|\/pagar\//);
  await expectNoOverflowAt(page, [390, 320]);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('entry-collections')).toContainText(
    'Liguei e combinamos o Pix até sexta.',
  );

  // Registrar recebimento com o resumo vivo.
  const payment = page.getByTestId('payment-form');
  await waitForHydration(payment);
  await payment
    .getByLabel('Conta', { exact: true })
    .selectOption({ label: `${account} (Conta bancária)` });
  await expect(payment.getByLabel('Valor recebido')).toHaveValue('1500,00');
  await expect(payment.getByTestId('payment-summary')).toContainText('o título fica PAGO.');
  await payment.getByRole('button', { name: 'Registrar recebimento' }).click();
  await expect(page.getByTestId('page-success')).toContainText(
    'Recebimento de R$ 1.500,00 registrado. Título pago.',
  );
  await expect(page.getByTestId('entry-payments').getByTestId('payment-row')).toHaveCount(1);
  await expect(page.getByTestId('payment-form')).toHaveCount(0);

  // Estornar com motivo.
  await page.getByTestId('payment-void-open').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Estornar' }).click();
  await expect(dialog.getByLabel('Motivo do estorno')).toHaveAttribute('aria-invalid', 'true');
  await dialog.getByLabel('Motivo do estorno').fill('Registrado por engano no título errado.');
  await dialog.getByRole('button', { name: 'Estornar' }).click();
  await expect(page.getByTestId('page-success')).toContainText('Recebimento estornado.');
  await expect(page.getByTestId('entry-payments')).toContainText('Estornado');
  await expect(page.getByTestId('payment-form')).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);
});

test('telas do Financeiro sem rolagem lateral; gestor cai em A receber', async ({ page }) => {
  await login(page, await ownerOfTest('financeiro-telas'));
  await expect(page).toHaveURL(/\/painel$/);
  for (const path of [
    '/painel/financeiro',
    '/painel/financeiro/receber',
    '/painel/financeiro/pagar',
    '/painel/financeiro/fees',
    '/painel/financeiro/fluxo',
    '/painel/financeiro/margem',
    '/painel/financeiro/notas',
    '/painel/financeiro/exportar',
    '/painel/financeiro/configuracoes',
    '/painel/financeiro/novo?tipo=pagar',
    '/painel/financeiro/fees/novo',
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeAttached();
    await expectNoOverflowAt(page, [390, 320]);
  }
  await page.goto('/painel/financeiro');
  await expect(
    page
      .getByRole('navigation', { name: 'Seções do Financeiro' })
      .getByRole('link', { name: 'Resumo' }),
  ).toHaveAttribute('aria-current', 'page');

  await page.context().clearCookies();
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/financeiro');
  await expect(page).toHaveURL(/\/painel\/financeiro\/receber$/);
  await page.goto('/painel/financeiro/pagar');
  await expect(page.getByText('Você não tem acesso a isto').first()).toBeVisible();
});
