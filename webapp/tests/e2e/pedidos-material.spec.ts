import type { Locator, Page } from '@playwright/test';
import { ulid as newUlid } from 'ulid';
import { MATERIAL_MESSAGES } from '../../src/shared/rules/material-requests';
import { clientUser } from './approval-helpers';
import { expect, expectNoServiceWorker, isMobile, login, test, waitForHydration } from './fixtures';
import { expectFitsPhone, uniquePng } from './gallery-helpers';
import { ownerOfTest, planningClient, suffix, withDatabase } from './planning-helpers';

/**
 * Pedidos de material ao cliente (ESPEC-FASE-5, FA.5 e FA.8; trilha A2), no celular (390 px e
 * 320 px) e no desktop: a agência monta o checklist e envia; o cliente, pelo portal, manda a foto
 * pelo próprio cartão do item (o progresso fica no cartão), escreve o texto e marca cada item; a
 * agência confere e o pedido fecha sozinho quando o último item obrigatório é aceito. No celular,
 * os botões do item ficam em coluna, com alvos de 44 px, e a queda de conexão no meio do envio diz
 * o que aconteceu e o que fazer, sem perder o que já subiu.
 */

/** Pedido já enviado ao cliente, gravado direto no banco (como o "Enviar ao cliente" deixaria). */
async function seedOpenRequest(seed: {
  clientId: number;
  title: string;
  items: Array<{ label: string; kind: 'media' | 'text' }>;
}): Promise<string> {
  const ulid = newUlid();
  await withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into material_requests (ulid, client_id, title, status, sent_at)
       values ($1, $2, $3, 'open', now()) returning id`,
      [ulid, seed.clientId, seed.title],
    );
    const requestId = Number(rows[0]?.id);
    for (const [position, item] of seed.items.entries()) {
      await db.query(
        `insert into material_request_items (ulid, client_id, request_id, position, label, kind)
         values ($1, $2, $3, $4, $5, $6)`,
        [newUlid(), seed.clientId, requestId, position, item.label, item.kind],
      );
    }
  });
  return ulid;
}

function itemCard(page: Page, label: string): Locator {
  return page.locator('[data-material-item]').filter({
    has: page.getByRole('heading', { name: label }),
  });
}

/** Alvo de toque de pelo menos 44 px de altura (ESPEC-FASE-5, FA.5). */
async function expectTouchTarget(locator: Locator): Promise<void> {
  const box = await locator.boundingBox();
  expect(box, 'o elemento aparece na tela').not.toBeNull();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
}

async function switchUser(page: Page, email: string): Promise<void> {
  await page.context().clearCookies();
  await login(page, email);
}

test('pedido de material: a agência monta e envia, o cliente manda a foto e o texto pelo portal e a agência confere até o pedido fechar', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const tag = suffix();
  const client = await planningClient(`Pedidos ${tag}`, []);
  const admin = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Marina ${tag}`,
    tag,
  });
  const owner = await ownerOfTest('pedidos');
  const title = `Material de março ${tag}`;
  const photo = 'Fotos da fachada';
  const hours = 'Horário de funcionamento';

  // --- Agência: monta o checklist. ---
  await login(page, owner);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/pedidos?cliente=${client.ulid}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Pedidos' })).toBeVisible();
  // O estado vazio diz o próximo passo, com o botão ali mesmo.
  const empty = page.getByTestId('materials-empty');
  await expect(empty).toBeVisible();
  await empty.getByRole('link', { name: 'Novo pedido' }).click();
  await expect(page).toHaveURL(/\/painel\/pedidos\/novo/);
  await expect(page.getByRole('heading', { level: 1, name: 'Novo pedido' })).toBeVisible();

  // Salvar sem título: o erro aparece no campo, com o que fazer, e o foco vai para ele.
  const save = page.getByRole('button', { name: 'Salvar rascunho' });
  await waitForHydration(save);
  await page.getByLabel('Cliente', { exact: true }).selectOption({ label: client.name });
  await page.getByLabel('O que mandar', { exact: true }).nth(0).fill(photo);
  await save.click();
  const titleField = page.getByLabel('Título', { exact: true });
  await expect(titleField).toBeFocused();
  await expect(titleField).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText(MATERIAL_MESSAGES.titleRequired)).toBeVisible();
  // O que já foi digitado continua no formulário.
  await expect(page.getByLabel('O que mandar', { exact: true }).nth(0)).toHaveValue(photo);

  await titleField.fill(title);
  await page
    .getByLabel('Mensagem para o cliente (opcional)')
    .fill('Precisamos das fotos e do horário para os posts de março.');
  await page.getByLabel('Dica para o cliente (opcional)').nth(0).fill('De dia, com a placa');
  await page.getByLabel('O que mandar', { exact: true }).nth(1).fill(hours);
  await page.getByLabel('Tipo', { exact: true }).nth(1).selectOption({ label: 'Texto' });
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
  await save.click();

  // Rascunho salvo: o detalhe com o aviso, quem recebe e o botão de enviar.
  await expect(page).toHaveURL(/\/painel\/pedidos\/[0-9A-HJKMNP-TV-Z]{26}$/);
  const requestUlid = page.url().split('/').pop() ?? '';
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(page.getByTestId('page-feedback')).toContainText(MATERIAL_MESSAGES.savedNotice);
  await expect(page.getByTestId('material-recipients')).toContainText(admin.name);
  const send = page.getByRole('button', { name: 'Enviar ao cliente' });
  await waitForHydration(send);
  await send.click();
  await expect(page.getByTestId('page-success')).toHaveText(MATERIAL_MESSAGES.sent(title));
  await expect(page.getByTestId('material-progress')).toHaveText('0 de 2 respondidos');
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }

  // --- Cliente: responde pelo portal. ---
  await switchUser(page, admin.email);
  await expect(page).toHaveURL(/\/portal$/);
  if (isMobile(page)) {
    // No celular, Pedidos não cabe na barra inferior: fica no menu do cabeçalho (LENTE-04 da
    // revisão das ondas 1 a 4), com alvo de 44 px; o menu cabe na tela e fecha quando a página
    // nova chega.
    await expect(
      page.getByRole('navigation', { name: 'Navegação inferior' }).getByRole('link', {
        name: 'Pedidos',
      }),
    ).toHaveCount(0);
    const menu = page.getByTestId('portal-menu-button');
    await waitForHydration(menu);
    await expectTouchTarget(menu);
    await menu.click();
    const drawer = page.getByRole('navigation', { name: 'Menu do portal' });
    const briefsLink = drawer.getByRole('link', { name: 'Pedidos' });
    await expect(briefsLink).toHaveAttribute('href', '/portal/pedidos');
    await expectTouchTarget(briefsLink);
    await expectFitsPhone(page);
    await briefsLink.click();
    await expect(drawer).toBeHidden();
  } else {
    const nav = page.getByRole('navigation', { name: 'Navegação do portal' });
    await expect(nav.getByRole('link', { name: 'Pedidos' })).toHaveAttribute(
      'href',
      '/portal/pedidos',
    );
    await nav.getByRole('link', { name: 'Pedidos' }).click();
  }
  await expect(page).toHaveURL(/\/portal\/pedidos$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Pedidos' })).toBeVisible();
  const card = page.getByTestId('portal-materials').getByRole('link', { name: new RegExp(title) });
  await expect(card).toContainText('Faltam 2 de 2');
  await card.click();
  await expect(page).toHaveURL(new RegExp(`/portal/pedidos/${requestUlid}$`));
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(page.getByTestId('portal-material-progress')).toHaveText('Faltam 2 de 2');
  await expect(page.getByText('Precisamos das fotos e do horário')).toBeVisible();

  const photoCard = itemCard(page, photo);
  await expect(photoCard).toContainText('De dia, com a placa');
  await expect(photoCard).toContainText('Aguardando você');
  const markPhoto = photoCard.getByRole('button', { name: 'Marcar como enviado' });
  const unavailable = photoCard.getByRole('button', { name: 'Não tenho isso' });
  const pick = photoCard.locator('label', { hasText: 'Enviar fotos' });
  if (isMobile(page)) {
    // Cartão pensado para o dedo: alvos de 44 px e os dois botões um embaixo do outro.
    await expectTouchTarget(pick);
    await expectTouchTarget(markPhoto);
    await expectTouchTarget(unavailable);
    const first = await markPhoto.boundingBox();
    const second = await unavailable.boundingBox();
    expect(first !== null && second !== null && second.y >= first.y + first.height).toBe(true);
  }

  // Marcar sem arquivo: o erro diz o que fazer.
  await waitForHydration(markPhoto);
  await markPhoto.click();
  await expect(page.getByTestId('page-error')).toHaveText(MATERIAL_MESSAGES.needsFile);

  // A foto sobe pelo próprio cartão, com o resultado ali mesmo.
  const input = photoCard.locator('input[type="file"]');
  await waitForHydration(input);
  await input.setInputFiles({
    name: `fachada-${tag}.png`,
    mimeType: 'image/png',
    buffer: await uniquePng(),
  });
  await expect(photoCard.getByTestId('material-upload-ok')).toBeVisible({ timeout: 30_000 });
  await expect(photoCard.getByRole('list', { name: 'Arquivos enviados' })).toContainText(
    `fachada-${tag}.png`,
  );
  await markPhoto.click();
  await expect(page.getByTestId('page-success')).toHaveText(MATERIAL_MESSAGES.markedSent(photo));
  await expect(photoCard).toContainText('Enviado');
  await expect(page.getByTestId('portal-material-progress')).toHaveText('Falta 1 de 2');

  const hoursCard = itemCard(page, hours);
  await hoursCard.getByLabel('Sua resposta').fill('Segunda a sexta, das 8h às 18h');
  await hoursCard.getByRole('button', { name: 'Marcar como enviado' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(MATERIAL_MESSAGES.markedSent(hours));
  await expect(page.getByTestId('portal-material-progress')).toHaveText('Tudo respondido');
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }

  // --- Agência: confere; o último aceite fecha o pedido. ---
  await switchUser(page, owner);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/pedidos/${requestUlid}`);
  await expect(page.getByTestId('material-progress')).toHaveText(
    '2 de 2 respondidos · 2 para conferir',
  );
  const agencyPhoto = itemCard(page, photo);
  await expect(agencyPhoto.getByRole('list', { name: 'Arquivos enviados' })).toContainText(
    `fachada-${tag}.png`,
  );
  await expect(itemCard(page, hours)).toContainText('Segunda a sexta, das 8h às 18h');
  const acceptPhoto = agencyPhoto.getByRole('button', { name: 'Aceitar' });
  await waitForHydration(acceptPhoto);
  await acceptPhoto.click();
  await expect(page.getByTestId('page-success')).toHaveText(MATERIAL_MESSAGES.accepted(photo));
  await itemCard(page, hours).getByRole('button', { name: 'Aceitar' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(
    MATERIAL_MESSAGES.autoCompleted(hours, title),
  );
  await expect(page.getByRole('button', { name: 'Enviar ao cliente' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Concluir pedido' })).toHaveCount(0);
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }

  // Na lista, entre os concluídos do cliente.
  await page.goto(`/painel/pedidos?cliente=${client.ulid}&situacao=concluidos`);
  const row = page.getByTestId('material-list').locator(`[data-material-request="${requestUlid}"]`);
  await expect(row).toContainText(title);
  await expect(row).toContainText('Concluído');
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
});

test.describe('envio do cliente com a conexão caindo', () => {
  // O `page.route` só vê a requisição sem service worker no meio (tests/e2e/fixtures.ts).
  test.use({ serviceWorkers: 'block' });

  test('a queda no meio do envio para o resto, diz o que fazer e guarda o que já subiu', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tag = suffix();
    const client = await planningClient(`Pedidos queda ${tag}`, []);
    const admin = await clientUser({
      clientId: client.id,
      role: 'client_admin',
      name: `Rafael ${tag}`,
      tag,
    });
    const title = `Fotos do consultório ${tag}`;
    const label = 'Fotos da recepção';
    const requestUlid = await seedOpenRequest({
      clientId: client.id,
      title,
      items: [{ label, kind: 'media' }],
    });

    await login(page, admin.email);
    await expect(page).toHaveURL(/\/portal$/);
    await page.goto(`/portal/pedidos/${requestUlid}`);
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    await expectNoServiceWorker(page);

    // O primeiro arquivo sobe; o segundo cai como se o sinal tivesse sumido.
    let calls = 0;
    await page.route('**/api/midia/enviar**', async (route) => {
      calls++;
      if (calls === 1) {
        await route.continue();
      } else {
        await route.abort('internetdisconnected');
      }
    });
    const card = itemCard(page, label);
    const input = card.locator('input[type="file"]');
    await waitForHydration(input);
    try {
      await input.setInputFiles([
        { name: `recepcao-1-${tag}.png`, mimeType: 'image/png', buffer: await uniquePng() },
        { name: `recepcao-2-${tag}.png`, mimeType: 'image/png', buffer: await uniquePng() },
        { name: `recepcao-3-${tag}.png`, mimeType: 'image/png', buffer: await uniquePng() },
      ]);
      await expect(card.getByTestId('material-upload-stopped')).toHaveText(
        MATERIAL_MESSAGES.connectionDropped,
        { timeout: 30_000 },
      );
    } finally {
      await page.unrouteAll({ behavior: 'wait' });
    }
    // O terceiro nem saiu (o resto para na queda) e o primeiro ficou salvo no item.
    expect(calls).toBe(2);
    await expect(card.getByText('Não enviado.')).toBeVisible();
    const files = card.getByRole('list', { name: 'Arquivos enviados' });
    await expect(files).toContainText(`recepcao-1-${tag}.png`);
    await expect(files).not.toContainText(`recepcao-2-${tag}.png`);
    if (isMobile(page)) {
      await expectFitsPhone(page);
    }

    // Tocar de novo em "Enviar fotos" manda o resto.
    await input.setInputFiles({
      name: `recepcao-2-${tag}.png`,
      mimeType: 'image/png',
      buffer: await uniquePng(),
    });
    await expect(card.getByTestId('material-upload-ok')).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId('material-upload-stopped')).toHaveCount(0);
    await expect(files).toContainText(`recepcao-2-${tag}.png`);
  });
});
