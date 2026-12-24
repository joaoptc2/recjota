import type { Page } from '@playwright/test';
import { lockContractorCnpjExclusive } from './contractor-lock';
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
 * - o CNPJ da contratada (decisão C-D16: o dono cadastra depois): inválido dá erro no campo e não
 *   grava; em branco salva e a tela avisa que nada é enviado sem ele; válido tira o aviso (com a
 *   trava exclusiva do CNPJ, tests/e2e/contractor-lock.ts: nenhum teste que envia orçamento ou
 *   contrato roda enquanto o CNPJ está em branco);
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

const CNPJ_MISSING =
  "Falta o CNPJ da agência. Sem ele, nenhum orçamento ou contrato pode ser enviado. Preencha o campo CNPJ abaixo e toque em 'Salvar dados da contratada'.";
const SETTINGS_SAVED =
  'Dados salvos. Os próximos orçamentos e contratos já saem com eles; os já enviados guardam os dados da época.';

/** O CNPJ gravado na linha única de `commercial_settings` (`null` sem a linha). */
async function storedContractorCnpj(): Promise<string | null> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ contractor_document: string }>(
      'select contractor_document from commercial_settings where id = 1',
    );
    return rows[0]?.contractor_document ?? null;
  });
}

/**
 * Salva "Dados da contratada" com o CNPJ dado e espera o "Dados salvos.". A linha das
 * configurações é uma só no banco do e2e: os campos de numeração vão em branco (em branco não
 * mexem na numeração) e, se outra gravação passar no meio (409, "outra pessoa salvou"), recarrega
 * a tela e tenta de novo.
 */
async function saveContractorCnpj(page: Page, cnpj: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    await page.goto('/painel/configuracoes/comercial');
    const form = page.getByTestId('commercial-settings-form');
    await waitForHydration(form);
    await form.getByLabel('CNPJ', { exact: true }).fill(cnpj);
    await form.getByLabel(/Próximo número de orçamento em \d{4}/).fill('');
    await form.getByLabel(/Próximo número de contrato em \d{4}/).fill('');
    await form.getByRole('button', { name: 'Salvar dados da contratada' }).click();
    const saved = page.getByText(SETTINGS_SAVED);
    const failed = page.getByTestId('form-error');
    await expect(saved.or(failed)).toBeVisible();
    if (await saved.isVisible()) {
      return;
    }
    if (attempt >= 3) {
      throw new Error(`Não salvou: ${await failed.textContent()}`);
    }
  }
}

test('Configurações › Comercial: CNPJ inválido dá erro no campo e nada é gravado', async ({
  page,
}) => {
  await login(page, await ownerOfTest('comercial-cnpj-invalido'));
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/configuracoes/comercial');
  const form = page.getByTestId('commercial-settings-form');
  await waitForHydration(form);
  const cnpj = form.getByLabel('CNPJ', { exact: true });
  // A dica diz que pode ficar em branco por enquanto e o que acontece sem ele.
  await expect(form).toContainText(
    'Pode ficar em branco por enquanto, mas sem ele orçamentos e contratos não são enviados.',
  );

  // O número do material da marca não fecha o dígito verificador: o servidor recusa sem gravar.
  // Confere só que o número recusado não foi gravado (não qual CNPJ está lá): este teste não grava
  // nada e não pega a trava do CNPJ, e o teste do CNPJ em branco pode regravar a linha única agora.
  await cnpj.fill('41.882.106/0001-47');
  await form.getByRole('button', { name: 'Salvar dados da contratada' }).click();
  await expect(cnpj).toHaveAttribute('aria-invalid', 'true');
  await expect(cnpj).toHaveAccessibleDescription(
    'Este CNPJ não é válido. Confira os números e as letras e tente de novo.',
  );
  await expect(cnpj).toHaveValue('41.882.106/0001-47');
  await expect(page.getByText(SETTINGS_SAVED)).toHaveCount(0);
  expect(await storedContractorCnpj()).not.toBe('41882106000147');
  await expectNoOverflowAt(page, [390, 320]);
});

test('Configurações › Comercial: CNPJ em branco salva e avisa; o CNPJ válido tira o aviso', async ({
  page,
}) => {
  // A linha das configurações é uma só no banco do e2e e os envios de orçamento e contrato precisam
  // do CNPJ válido: a trava exclusiva (até o fim do teste) espera os testes que enviam terminarem e
  // segura os próximos até o CNPJ válido voltar no `finally`. Também põe em fila as outras instâncias
  // deste teste (o outro projeto e as repetições), que gravam a mesma linha.
  await lockContractorCnpjExclusive();
  await login(page, await ownerOfTest('comercial-cnpj-depois'));
  await expect(page).toHaveURL(/\/painel$/);

  try {
    // Em branco: salva (o dono cadastra depois) e a tela avisa o que acontece e o que fazer.
    await saveContractorCnpj(page, '');
    const missing = page.getByTestId('settings-cnpj-missing');
    await expect(missing).toHaveText(CNPJ_MISSING);
    await expect(
      page.getByTestId('commercial-settings-form').getByLabel('CNPJ', { exact: true }),
    ).toHaveValue('');
    expect(await storedContractorCnpj()).toBe('');

    // Válido (fictício, com pontuação): grava só os dígitos e o aviso some.
    await saveContractorCnpj(page, '12.345.678/0001-95');
    await expect(page.getByTestId('settings-cnpj-missing')).toHaveCount(0);
    expect(await storedContractorCnpj()).toBe('12345678000195');
  } finally {
    // Os outros specs (orçamento, aceite, contrato) enviam orçamentos: a linha volta com um CNPJ
    // válido antes de a trava soltar (no fim do teste).
    if ((await storedContractorCnpj()) !== '12345678000195') {
      await withDatabase((db) =>
        db.query(
          "update commercial_settings set contractor_document = '12345678000195' where id = 1",
        ),
      );
    }
  }
});
