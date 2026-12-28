import { expect, isMobile, login, test, waitForHydration } from './fixtures';
import { expectFitsPhone, seedGallery } from './gallery-helpers';
import { ownerOfTest, planningClient, suffix, withDatabase } from './planning-helpers';

/**
 * Tempo de guarda e fotos extras (ESPEC-FASE-5, G.5; revisão LENTE-01), no celular (390 e 320 px)
 * e no desktop: Configurações › Galerias com o padrão "Até eu excluir", a prévia com a contagem, a
 * caixa "Entendi que as fotos apagadas não voltam." exigida, "Salvar tempo de guarda" e a volta ao
 * padrão; o vencimento das extras; e, na galeria encerrada, o quadro "Tempo de guarda" com
 * "Guardar até eu excluir" e "Apagar fotos agora" (título digitado, sem volta), o aviso no topo e
 * "Arquivo apagado" na grade. A regra é global: o teste volta tudo ao padrão no fim.
 */

test.describe.configure({ mode: 'serial' });

test.afterAll(async () => {
  await withDatabase((db) =>
    db.query(
      `delete from settings where key in ('galleries.retention', 'galleries.extras_billing')`,
    ),
  );
});

test('Configurações › Galerias: prévia, caixa exigida, salvar e voltar ao padrão; vencimento das extras', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const owner = await ownerOfTest('guarda-config');
  await login(page, owner);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/configuracoes');
  const section = page.getByTestId('settings-retention');
  await expect(section).toContainText('Pacotes de fotos ficam em Comercial › Catálogo.');
  await expect(page.getByTestId('settings-retention-rule')).toContainText(
    'As fotos ficam guardadas até você excluir. Para liberar espaço, escolha um tempo de guarda ou apague as fotos de uma galeria encerrada.',
  );
  await expect(page.getByTestId('settings-upcoming-purges')).toBeVisible();

  // Vencimento das extras: o número salvo e de volta ao padrão (7).
  const extras = page.getByTestId('settings-extras-billing');
  const due = extras.getByLabel('Vencimento da cobrança (dias depois da escolha)');
  await waitForHydration(due);
  await expect(due).toHaveValue('7');
  await due.fill('99');
  await extras.getByRole('button', { name: 'Salvar vencimento' }).click();
  await expect(extras).toContainText('Informe de 0 a 60 dias');
  await due.fill('10');
  await extras.getByRole('button', { name: 'Salvar vencimento' }).click();
  await expect(page.getByTestId('page-success')).toContainText(
    'Vencimento salvo: a cobrança das extras vence 10 dias depois da escolha.',
  );
  await due.fill('7');
  await extras.getByRole('button', { name: 'Salvar vencimento' }).click();
  await expect(page.getByTestId('page-success')).toContainText(
    'Vencimento salvo: a cobrança das extras vence 7 dias depois da escolha.',
  );

  // Tempo de guarda: a prévia aparece ao trocar; sem a caixa, o erro fica junto dela.
  const form = page.getByTestId('retention-form');
  const raw = form.getByLabel('Fotos que não foram entregues (brutos e não escolhidas)');
  const delivered = form.getByLabel('Fotos entregues ao cliente');
  await waitForHydration(raw);
  await raw.selectOption({ label: '24 meses' });
  await delivered.selectOption({ label: '24 meses' });
  await expect(form.getByTestId('retention-preview')).toContainText(/Com esta regra, /);
  await expect(form.getByTestId('retention-preview')).not.toContainText('Conferindo');
  if (isMobile(page)) {
    await expectFitsPhone(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await expectFitsPhone(page);
    await page.setViewportSize({ width: 390, height: 844 });
  }
  await form.getByRole('button', { name: 'Salvar tempo de guarda' }).click();
  await expect(form).toContainText(
    "Marque 'Entendi que as fotos apagadas não voltam.' para salvar um tempo de guarda.",
  );
  await form.getByLabel('Entendi que as fotos apagadas não voltam.').check();
  await form.getByRole('button', { name: 'Salvar tempo de guarda' }).click();
  await expect(page.getByTestId('page-success')).toContainText('Tempo de guarda salvo.');
  await expect(page.getByTestId('settings-retention-rule')).not.toContainText(
    'As fotos ficam guardadas até você excluir.',
  );

  // De volta ao padrão: sem caixa, nenhuma galeria fica na fila.
  await raw.selectOption({ label: 'Até eu excluir' });
  await delivered.selectOption({ label: 'Até eu excluir' });
  await expect(form.getByTestId('retention-preview')).toContainText(
    'Com esta regra, nenhuma galeria encerrada entra na fila agora.',
  );
  await form.getByRole('button', { name: 'Salvar tempo de guarda' }).click();
  await expect(page.getByTestId('page-success')).toContainText(
    'Tempo de guarda salvo: as fotos ficam guardadas até você excluir. Nenhuma galeria está na fila.',
  );
  await expect(page.getByTestId('settings-retention-rule')).toContainText(
    'As fotos ficam guardadas até você excluir.',
  );
});

test('galeria encerrada: "Guardar até eu excluir", "Apagar fotos agora" com o título e "Arquivo apagado" na grade', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const owner = await ownerOfTest('guarda-galeria');
  const client = await planningClient(`Guarda galeria ${tag}`, []);
  const gallery = await seedGallery({
    clientId: client.id,
    tag,
    status: 'closed',
    reviewers: [{ name: `Dra. Ana ${tag}` }],
  });

  await login(page, owner);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/galerias/${gallery.ulid}?aba=configuracoes`);
  const card = page.getByTestId('gallery-retention');
  await expect(card.getByTestId('gallery-retention-line')).toHaveText(
    'Fotos não entregues: até você excluir. Entregues: até você excluir.',
  );

  // Ligar e desligar "Guardar até eu excluir".
  const hold = card.getByRole('button', { name: 'Guardar até eu excluir' });
  await waitForHydration(hold);
  await hold.click();
  await expect(page.getByTestId('page-success')).toContainText(
    'Guardar até eu excluir ligado. Nenhuma foto desta galeria sai do servidor sozinha.',
  );
  await expect(card.getByTestId('gallery-retention-line')).toHaveText(
    'Guardar até eu excluir: ligado. Nenhuma foto desta galeria sai do servidor sozinha.',
  );
  await card.getByRole('button', { name: 'Desligar Guardar até eu excluir' }).click();
  await expect(page.getByTestId('page-success')).toContainText('Guardar até eu excluir desligado.');

  // A caixa de apagar as fotos no "Excluir galeria" (só para quem pode apagar).
  await page.getByRole('button', { name: 'Excluir galeria' }).click();
  const deleteDialog = page.getByRole('dialog', { name: 'Excluir galeria' });
  await expect(
    deleteDialog.getByLabel('Apagar também da biblioteca as fotos que não estão em post'),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(deleteDialog).toHaveCount(0);

  // "Apagar fotos agora": o aviso, o título errado recusado, o certo apaga.
  await card.getByRole('button', { name: 'Apagar fotos agora' }).click();
  const dialog = page.getByRole('dialog', { name: 'Apagar fotos agora' });
  await expect(dialog).toContainText(
    'Apagar tira as fotos do servidor e não tem volta. A escolha e o comprovante continuam aqui.',
  );
  await expect(dialog.getByLabel('O que apagar')).toHaveValue('all');
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
  const confirm = dialog.getByLabel(`Digite o título da galeria para confirmar: ${gallery.title}`);
  await confirm.fill('outro título');
  await dialog.getByRole('button', { name: 'Apagar fotos' }).click();
  // A recusa volta com o erro junto do campo (e o campo com o que foi digitado).
  await expect(confirm).toHaveAttribute('aria-invalid', 'true');
  await expect(
    dialog.getByText('Digite o título da galeria para confirmar.', { exact: true }),
  ).toBeVisible();
  await confirm.fill(gallery.title);
  await dialog.getByRole('button', { name: 'Apagar fotos' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('page-success')).toContainText('3 fotos apagadas do servidor.');

  // O aviso no topo e a grade com "Arquivo apagado"; sem botões de guardar ou apagar de novo.
  const notice = page.getByTestId('gallery-purged-notice');
  await expect(notice).toContainText(
    /As fotos desta galeria foram apagadas em \d{2}\/\d{2}\. A escolha e o comprovante continuam aqui\./,
  );
  await expect(card.getByRole('button', { name: 'Apagar fotos agora' })).toHaveCount(0);
  await page.goto(`/painel/galerias/${gallery.ulid}`);
  await expect(page.getByTestId('gallery-item-deleted')).toHaveCount(3);
  await expect(page.getByTestId('gallery-item-deleted').first()).toHaveText('Arquivo apagado');
  if (isMobile(page)) {
    await expectFitsPhone(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await expectFitsPhone(page);
  }
});
