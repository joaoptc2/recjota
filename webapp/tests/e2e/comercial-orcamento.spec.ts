import type { Locator, Page } from '@playwright/test';
import { commercialTag, ensureValidContractor, expectNoOverflowAt } from './commercial-helpers';
import { textContrast } from './contrast-helpers';
import { expect, login, test, waitForHydration } from './fixtures';
import { ownerOfTest, withDatabase } from './planning-helpers';

// Fluxo longo (catálogo → contato → editor → revisar → enviar): passa dos 30 s padrão no celular.
test.describe.configure({ timeout: 120_000 });

/**
 * Orçamento pela agência (ESPEC-FASES-2-4, G.2.2 e D.3; passos C10b e C13), no celular (390 px) e
 * no desktop:
 *
 * catálogo sugerido → contato novo (nome de 120 caracteres sem espaço) → "Novo orçamento" na página
 * do contato → dois itens do catálogo com preço → plano "50% sinal + 50% na entrega" → um preço
 * muda e o plano deixa de fechar o total → "Revisar e enviar" mostra a pendência (o foco vai ao
 * título da revisão; a pendência leva ao plano) → corrigir → enviar → "Abrir WhatsApp" com o
 * `wa.me` do telefone do contato e o link do orçamento no texto.
 *
 * Nenhuma tela ganha rolagem lateral a 390 px nem a 320 px; os avisos âmbar têm contraste AA.
 */

/** Nome de 120 caracteres sem espaço (o pior caso de quebra de linha). */
function longName(tag: string): string {
  return `Dra_Contato_${tag}_`.padEnd(120, 'x');
}

async function addFromCatalog(page: Page, editor: Locator, name: string): Promise<void> {
  await editor.getByTestId('quote-add-catalog').click();
  const catalog = editor.getByTestId('quote-catalog');
  const search = catalog.getByLabel('Buscar no catálogo');
  await expect(search).toBeFocused();
  await search.fill(name);
  await catalog.getByRole('button', { name: `Adicionar ${name}`, exact: true }).click();
  // O item novo recebe o foco no nome.
  await expect(page.locator(':focus')).toHaveValue(name);
}

/** O Tab (ou Shift+Tab) sai do painel do catálogo em poucos passos: o acordeão não prende o foco. */
async function expectFocusLeaves(
  page: Page,
  panel: Locator,
  key: 'Tab' | 'Shift+Tab',
): Promise<void> {
  for (let step = 0; step < 30; step += 1) {
    await page.keyboard.press(key);
    if (!(await panel.evaluate((node) => node.contains(document.activeElement)))) {
      return;
    }
  }
  throw new Error(`${key} ficou preso dentro do painel do catálogo.`);
}

test('catálogo sugerido → orçamento para contato novo → plano 50/50 → bloqueio → corrigir → enviar → WhatsApp', async ({
  page,
}) => {
  await ensureValidContractor();
  const tag = commercialTag('orc');
  const person = longName(tag.replace(/-/g, ''));
  const email = `${tag}@clinica-e2e.test`;
  await login(page, await ownerOfTest('comercial-orcamento'));
  await expect(page).toHaveURL(/\/painel$/);

  // 1) Catálogo sugerido (idempotente: outro teste pode já ter adicionado).
  await page.goto('/painel/comercial?aba=catalogo');
  const suggested = page.getByRole('button', { name: 'Usar catálogo sugerido' }).first();
  await waitForHydration(suggested);
  await suggested.click();
  await expect(page.getByTestId('page-success').or(page.getByRole('status')).first()).toContainText(
    /Catálogo sugerido adicionado|Os serviços sugeridos já estão no catálogo/,
  );
  await expect(page.getByTestId('hub-catalog')).toContainText('Diária de foto');

  // 2) Contato novo, sem clínica e sem documento, com WhatsApp.
  await page.goto('/painel/comercial/contatos/novo');
  const leadForm = page.getByTestId('lead-form');
  await waitForHydration(leadForm);
  await leadForm.getByLabel('Nome', { exact: true }).fill(person);
  await leadForm.getByLabel('E-mail').fill(email);
  await leadForm.getByLabel('WhatsApp').fill('(81) 99876-5432');
  await leadForm.getByRole('button', { name: 'Cadastrar contato' }).click();
  await expect(page).toHaveURL(/\/painel\/comercial\/contatos\/[0-9A-HJKMNP-TV-Z]{26}/);
  await expectNoOverflowAt(page, [390, 320]);

  // 3) "Novo orçamento" na página do contato: o contato já vem escolhido.
  await page.getByTestId('lead-quotes').getByRole('link', { name: 'Novo orçamento' }).click();
  await expect(page).toHaveURL(/\/painel\/comercial\/orcamentos\/novo\?contato=/);
  const newForm = page.getByTestId('new-quote-form');
  await waitForHydration(newForm);
  await expect(newForm.getByLabel('Para quem é o orçamento')).toHaveValue(/^lead:/);
  await expectNoOverflowAt(page, [390, 320]);
  await newForm.getByLabel('Título do orçamento').fill(`Cobertura do lançamento ${tag}`);
  await newForm.getByRole('button', { name: 'Criar orçamento' }).click();
  await expect(page).toHaveURL(/\/painel\/comercial\/orcamentos\/[0-9A-HJKMNP-TV-Z]{26}\/editar/);

  // 4) Editor: o contratante veio do contato; dois itens do catálogo com preço. Sem documento,
  // o contratante começa como empresa: "Empresa (CNPJ)" vem primeiro e marcado (ESPEC-FASE-5, D-D1).
  const editor = page.getByTestId('quote-editor');
  await waitForHydration(editor.getByTestId('quote-add-catalog'));
  const partyKinds = editor.getByRole('radio');
  await expect(partyKinds.first()).toHaveAccessibleName('Empresa (CNPJ)');
  await expect(editor.getByRole('radio', { name: 'Empresa (CNPJ)' })).toBeChecked();
  await expect(editor.getByLabel('Razão social')).toHaveValue(person);
  await expect(editor.getByLabel('CNPJ (opcional no rascunho)')).toHaveAttribute(
    'inputmode',
    'text',
  );
  await addFromCatalog(page, editor, 'Diária de foto');
  await addFromCatalog(page, editor, 'Meia-diária');
  // Acordeão do catálogo: com ele aberto, o Tab segue adiante e o Shift+Tab volta sem armadilha.
  const catalogPanel = editor.getByTestId('quote-catalog');
  if (!(await catalogPanel.isVisible())) {
    await editor.getByTestId('quote-add-catalog').click();
  }
  const catalogSearch = catalogPanel.getByLabel('Buscar no catálogo');
  await catalogSearch.focus();
  await expectFocusLeaves(page, catalogPanel, 'Tab');
  await catalogSearch.focus();
  await expectFocusLeaves(page, catalogPanel, 'Shift+Tab');
  const items = editor.getByTestId('quote-item');
  await expect(items).toHaveCount(2);
  await items.nth(0).getByLabel('Preço unitário').fill('1.500,00');
  await items.nth(1).getByLabel('Preço unitário').fill('800,00');
  await expect(items.nth(0).getByTestId('quote-item-total')).toContainText('R$ 1.500,00');
  await expect(page.getByTestId('quote-live-total')).toContainText('R$ 2.300,00');

  // 5) Plano pronto 50/50: as parcelas fecham o total.
  const plan = editor.getByTestId('quote-plan');
  await plan.getByLabel('Plano pronto').selectOption({ label: '50% sinal + 50% na entrega' });
  await plan.getByTestId('quote-plan-apply').click();
  await expect(plan.getByTestId('quote-installment')).toHaveCount(2);
  await expect(plan.getByTestId('quote-plan-sum')).toContainText('As parcelas fecham o total.');
  await expectNoOverflowAt(page, [390, 320]);

  // 6) Um preço muda depois do plano: o plano deixa de fechar o total (aviso âmbar com contraste).
  await items.nth(1).getByLabel('Preço unitário').fill('900,00');
  await expect(page.getByTestId('quote-live-total')).toContainText('R$ 2.400,00');
  const sum = plan.getByTestId('quote-plan-sum');
  await expect(sum).not.toContainText('As parcelas fecham o total.');
  expect(await textContrast(sum)).toBeGreaterThanOrEqual(4.5);

  // 7) "Revisar e enviar": salva, mostra a pendência e o foco vai ao título da revisão.
  await page.getByTestId('quote-review-open').click();
  const review = page.getByTestId('quote-review');
  await expect(review).toBeVisible();
  await expect(review.getByRole('heading', { level: 2, name: 'Revisar e enviar' })).toBeFocused();
  const blockers = review.getByTestId('quote-blockers');
  const mismatch = blockers.getByRole('button', { name: /O plano de pagamento soma/ });
  await expect(mismatch).toContainText('Ajuste as parcelas para fechar o total.');
  expect(await textContrast(mismatch)).toBeGreaterThanOrEqual(4.5);
  await expect(review.getByTestId('quote-send')).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);

  // O servidor também recusa enviar com a pendência (422): nada sai.
  await review.getByTestId('quote-send').click();
  await expect(review.getByRole('alert')).toBeVisible();
  await expect(page.getByTestId('quote-sent')).toHaveCount(0);

  // 8) A pendência leva ao plano (o foco vai ao título da seção) e o plano é aplicado de novo.
  await mismatch.click();
  await expect(page.getByTestId('quote-editor')).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Plano de pagamento' })).toBeFocused();
  await plan.getByTestId('quote-plan-apply').click();
  await expect(plan.getByTestId('quote-plan-sum')).toContainText('As parcelas fecham o total.');

  await page.getByTestId('quote-review-open').click();
  await expect(review.getByTestId('quote-blockers')).toContainText(
    'Nada pendente. Confira os destinatários e envie.',
  );
  // O destinatário vem do contato (nome longo, e-mail e WhatsApp).
  const recipient = review.getByTestId('quote-recipient').first();
  await expect(recipient.getByLabel('Nome')).toHaveValue(person);
  await expect(recipient.getByLabel('E-mail')).toHaveValue(email);
  await expectNoOverflowAt(page, [390, 320]);

  // 9) Enviar: número, link por destinatário e "Abrir WhatsApp" com o wa.me do contato.
  await review.getByTestId('quote-send').click();
  const sent = page.getByTestId('quote-sent');
  await expect(sent.getByRole('heading', { name: 'Orçamento enviado' })).toBeFocused();
  const whatsapp = sent.getByTestId('quote-sent-whatsapp');
  const href = (await whatsapp.getAttribute('href')) ?? '';
  expect(href).toMatch(/^https:\/\/wa\.me\/5581998765432\?text=/);
  expect(decodeURIComponent(new URL(href).searchParams.get('text') ?? '')).toMatch(
    /\/orcamento\/[A-Za-z0-9_-]{20,}/,
  );
  await expect(whatsapp).toHaveAttribute('target', '_blank');
  await expect(sent.getByTestId('quote-sent-copy')).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);

  // A página do orçamento mostra a versão enviada, o link e a trilha íntegra.
  await sent.getByTestId('quote-sent-open').click();
  await expect(page).toHaveURL(/\/painel\/comercial\/orcamentos\/[0-9A-HJKMNP-TV-Z]{26}$/);
  await expect(page.getByTestId('quote-status')).toContainText(/Enviado|Aguardando/);
  await expect(page.getByTestId('quote-link-row')).toHaveCount(1);
  await expect(page.getByTestId('trail-intact')).toBeVisible();
  await expectNoOverflowAt(page, [390, 320]);

  // No banco: a versão 1 congelada com número e as duas parcelas fechando o total.
  const frozen = await withDatabase(async (db) => {
    const { rows } = await db.query<{ status: string; total: string; plan: string }>(
      `select v.status, v.total_once_cents::text as total,
              (select coalesce(sum(i.amount_cents), 0)::text from quote_installments i
                where i.quote_version_id = v.id) as plan
         from quote_versions v join quotes q on q.id = v.quote_id
        where q.title = $1`,
      [`Cobertura do lançamento ${tag}`],
    );
    return rows[0];
  });
  expect(frozen).toEqual({ status: 'sent', total: '240000', plan: '240000' });
});
