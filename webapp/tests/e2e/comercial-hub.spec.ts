import type { Page } from '@playwright/test';
import { DEMO, expect, isMobile, login, test, waitForHydration } from './fixtures';
import { expectNoHorizontalOverflow, ownerOfTest, suffix, withDatabase } from './planning-helpers';

/**
 * Comercial no painel (ESPEC-FASES-2-4, G.6; passo C10a), no celular (390 px) e no desktop:
 *
 * - catálogo: o owner cadastra um serviço (preço em reais), acha pela busca, edita e arquiva;
 * - contato: o owner cadastra o contato, abre a página dele e o converte em cliente com o CPF; a
 *   página do cliente mostra a seção "Comercial";
 * - Configurações › Comercial abre com os dados e a numeração; "Restaurar texto sugerido" avisa
 *   que nada foi gravado;
 * - nenhuma dessas telas ganha rolagem lateral a 390 px nem a 320 px; o criador não abre o hub.
 */

/** CPF válido e único por execução (os dígitos verificadores calculados). */
function uniqueCpf(): string {
  const base = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  if (base.every((digit) => digit === base[0])) {
    base[0] = (base[0] + 1) % 10;
  }
  const check = (digits: number[]) => {
    const sum = digits.reduce(
      (total, digit, index) => total + digit * (digits.length + 1 - index),
      0,
    );
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  const first = check(base);
  const second = check([...base, first]);
  return [...base, first, second].join('');
}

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

test('catálogo: cadastrar serviço, buscar, editar e arquivar', async ({ page }) => {
  const tag = suffix();
  const name = `Diária e2e ${tag}`;
  await login(page, await ownerOfTest('comercial-catalogo'));
  await expect(page).toHaveURL(/\/painel$/);

  await page.goto('/painel/comercial?aba=catalogo');
  await expect(
    page.getByRole('heading', { name: 'Comercial', exact: true }).first(),
  ).toBeAttached();
  await expect(
    page
      .getByRole('navigation', { name: 'Seções do Comercial' })
      .getByRole('link', { name: 'Catálogo' }),
  ).toHaveAttribute('aria-current', 'page');
  await expectNoOverflowAt(page, [390, 320]);

  await page.getByRole('link', { name: 'Cadastrar serviço' }).first().click();
  await expect(page).toHaveURL(/\/painel\/comercial\/catalogo\/novo$/);
  const form = page.getByTestId('catalog-item-form');
  await waitForHydration(form);
  await form.getByLabel('Nome', { exact: true }).fill(name);
  await form.getByLabel('Preço padrão (R$)').fill('1.500,00');
  await form.getByLabel('Rodadas de revisão incluídas (opcional)').fill('2');
  await form.getByLabel('Descrição (opcional)').fill('Até 8 horas, fotógrafo e assistente.');
  // A licença só aparece na unidade "Licença de uso".
  await expect(page.getByTestId('catalog-license')).toBeHidden();
  await expectNoOverflowAt(page, [390, 320]);
  await form.getByRole('button', { name: 'Salvar serviço' }).click();

  await expect(page).toHaveURL(/\/painel\/comercial\?aba=catalogo/);
  await expect(page.getByTestId('page-success')).toContainText(
    "Serviço salvo. Ele já aparece em 'Adicionar do catálogo'.",
  );

  await page.getByLabel('Buscar serviço').fill(name);
  await page.getByRole('button', { name: 'Filtrar' }).click();
  const row = page.getByTestId('hub-catalog').getByRole('link', { name: new RegExp(name) });
  await expect(row).toContainText('R$');
  await expect(row).toContainText('por diária');
  await row.click();

  await expect(page).toHaveURL(/\/painel\/comercial\/catalogo\/[0-9A-HJKMNP-TV-Z]{26}$/);
  const edit = page.getByTestId('catalog-item-form');
  await waitForHydration(edit);
  await edit.getByLabel('Prazo de entrega em dias úteis (opcional)').fill('10');
  await edit.getByRole('button', { name: 'Salvar serviço' }).click();
  await expect(
    page.getByText("Serviço salvo. Ele já aparece em 'Adicionar do catálogo'."),
  ).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);

  await page.getByRole('button', { name: 'Arquivar', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Arquivar' }).click();
  await expect(page).toHaveURL(/\/painel\/comercial\?aba=catalogo/);
  await expect(page.getByTestId('page-success')).toContainText(
    'Serviço arquivado. Os orçamentos que já o usam não mudam.',
  );
});

test('contato: cadastrar, abrir e converter em cliente; a página do cliente mostra o Comercial', async ({
  page,
}) => {
  const tag = suffix();
  const person = `Dra. Ana ${tag}`;
  const clinic = `Clínica Sol ${tag}`;
  await login(page, await ownerOfTest('comercial-contato'));
  await expect(page).toHaveURL(/\/painel$/);

  await page.goto('/painel/comercial?aba=contatos');
  await expectNoOverflowAt(page, [390, 320]);
  await page.getByRole('link', { name: 'Novo contato' }).first().click();
  await expect(page).toHaveURL(/\/painel\/comercial\/contatos\/novo$/);
  const form = page.getByTestId('lead-form');
  await waitForHydration(form);
  await form.getByLabel('Nome', { exact: true }).fill(person);
  await form.getByLabel('Clínica ou nome profissional (opcional)').fill(clinic);
  await form.getByLabel('E-mail').fill(`ana-${tag}@clinica-e2e.test`);
  await form.getByLabel('WhatsApp').fill('(81) 99999-0000');
  await form.getByLabel('Origem (opcional)').fill('Instagram');
  await expectNoOverflowAt(page, [390, 320]);
  await form.getByRole('button', { name: 'Cadastrar contato' }).click();

  await expect(page).toHaveURL(/\/painel\/comercial\/contatos\/[0-9A-HJKMNP-TV-Z]{26}/);
  await expect(page.getByTestId('page-success')).toContainText(
    'Contato cadastrado. Quando ele pedir orçamento, ele já aparece para você escolher.',
  );
  await expect(page.getByRole('heading', { name: clinic }).first()).toBeAttached();
  await expectNoOverflowAt(page, [390, 320]);

  const convert = page.getByTestId('lead-convert-form');
  await waitForHydration(convert);
  await expect(convert.getByLabel('Nome do cliente')).toHaveValue(clinic);
  await convert.getByLabel('CPF ou CNPJ').fill(uniqueCpf());
  await convert.getByRole('button', { name: 'Criar cliente' }).click();

  await expect(page.getByTestId('lead-converted')).toContainText(
    `Este contato virou o cliente ${clinic}.`,
  );
  await page.getByTestId('lead-converted').getByRole('link', { name: 'Abrir o cliente' }).click();
  await expect(page).toHaveURL(/\/painel\/clientes\/[0-9A-HJKMNP-TV-Z]{26}$/);
  await expect(page.getByTestId('client-commercial')).toContainText('Comercial');
  await expectNoOverflowAt(page, [390, 320]);

  // O contato virou cliente de verdade, com o mesmo nome.
  const clients = await withDatabase(async (db) => {
    const { rows } = await db.query<{ total: string }>(
      'select count(*) as total from clients where name = $1',
      [clinic],
    );
    return Number(rows[0]?.total);
  });
  expect(clients).toBe(1);
});

test('Configurações › Comercial abre com a numeração; "Restaurar texto sugerido" avisa; criador não abre o hub', async ({
  page,
}) => {
  await login(page, await ownerOfTest('comercial-config'));
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/configuracoes');
  await page.getByRole('link', { name: 'Abrir Configurações › Comercial' }).click();
  await expect(page).toHaveURL(/\/painel\/configuracoes\/comercial$/);
  await expect(page.getByTestId('settings-contractor')).toContainText('Dados da contratada');
  await expect(page.getByLabel(/Próximo número de orçamento em \d{4}/)).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);

  const conditions = page.getByTestId('commercial-conditions-form');
  await waitForHydration(conditions);
  const payment = conditions.getByLabel('Texto de Pagamento');
  await payment.fill('Texto provisório');
  await conditions.getByRole('button', { name: 'Restaurar texto sugerido' }).click();
  await expect(conditions.getByRole('status')).toContainText(
    "Texto sugerido de volta nos campos. Toque em 'Salvar condições' para guardar.",
  );
  await expect(payment).not.toHaveValue('Texto provisório');

  // O criador não tem o item no menu e a URL dá 403 (ESPEC-FASES-2-4, G.2.2).
  await page.context().clearCookies();
  await login(page, DEMO.criador.email);
  await expect(page).toHaveURL(/\/painel$/);
  if (!isMobile(page)) {
    const nav = page.getByRole('navigation', { name: 'Navegação principal' });
    await expect(nav.getByRole('link', { name: 'Comercial' })).toHaveCount(0);
  }
  const response = await page.goto('/painel/comercial');
  expect(response?.status()).toBe(403);
  await expect(page.getByRole('heading', { name: 'Você não tem acesso a isto' })).toBeVisible();
});
