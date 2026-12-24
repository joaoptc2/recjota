import type { Locator, Page } from '@playwright/test';
import {
  clientUser,
  connectedAccount,
  magicLink,
  pendingApproval,
  readyPost,
} from './approval-helpers';
import { textContrast } from './contrast-helpers';
import {
  DEMO,
  expect,
  expectNoServiceWorker,
  isMobile,
  login,
  test,
  waitForHydration,
} from './fixtures';
import { planningClient, suffix } from './planning-helpers';

/**
 * Recusa com erro de campo (Fase E, passo E3; ARQUITETURA §15, "Erro de campo depois do
 * envio"): quando o servidor recusa um campo, o erro aparecia só embaixo dele, fora de qualquer
 * região viva, com o foco no botão de envio. No celular, nos formulários longos, o campo ficava
 * acima da área visível e quem tocou o botão não via nada mudar; o leitor de tela não ouvia nada.
 * Agora o foco vai ao primeiro campo inválido, que o leitor lê com o erro (`aria-describedby`), e
 * o rótulo, o campo e o erro ficam à vista, entre o cabeçalho fixo e a barra inferior.
 */

/** O elemento está inteiro entre o cabeçalho fixo (sticky) do painel e a barra inferior. */
async function expectClearOfBars(locator: Locator): Promise<void> {
  await expect(locator).toBeInViewport();
  const box = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const header = document.querySelector('header');
    const sticky = header !== null && getComputedStyle(header).position === 'sticky';
    const nav = document.querySelector('[data-testid="bottom-nav"]')?.getBoundingClientRect();
    return {
      top: rect.top,
      bottom: rect.bottom,
      limitTop: sticky ? (header?.getBoundingClientRect().bottom ?? 0) : 0,
      limitBottom: nav !== undefined && nav.height > 0 ? nav.top : window.innerHeight,
    };
  });
  expect(box.top, 'atrás do cabeçalho').toBeGreaterThanOrEqual(box.limitTop - 0.5);
  expect(box.bottom, 'atrás da barra inferior').toBeLessThanOrEqual(box.limitBottom + 0.5);
}

/**
 * Depois da recusa: o campo tem o foco, está marcado como inválido, o leitor de tela lê o erro
 * junto (descrição acessível) e o rótulo e o erro estão à vista.
 */
async function expectFieldErrorAnnounced(
  page: Page,
  field: Locator,
  message: string,
): Promise<void> {
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAccessibleDescription(message);
  const error = page.getByText(message, { exact: true });
  await expectClearOfBars(error);
  await expectClearOfBars(field);
  expect(await textContrast(error), 'contraste do erro do campo').toBeGreaterThanOrEqual(4.5);
}

/** Rola até o fim e toca o botão (no celular, o campo inválido fica bem acima). */
async function submitFromBottom(page: Page, button: Locator): Promise<void> {
  await waitForHydration(button);
  await button.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await button.click();
}

for (const scheme of ['light', 'dark'] as const) {
  test(`recusa com erro de campo (${scheme}): o foco vai ao campo, o erro fica à vista e é lido junto — Novo cliente, Editar cliente, campanha, briefing, evento e convite; o sucesso de Editar cliente aparece junto do botão`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ colorScheme: scheme });
    const client = await planningClient(`Zz Erro de campo ${suffix()}`);
    await login(page, DEMO.owner.email);
    await expect(page).toHaveURL(/\/painel$/);

    // Novo cliente: o nome vazio.
    await page.goto('/painel/clientes/novo');
    const name = page.getByLabel('Nome do cliente');
    await submitFromBottom(page, page.getByRole('button', { name: 'Cadastrar cliente' }));
    await expectFieldErrorAnnounced(page, name, 'Informe o nome do cliente.');
    await expect(page).toHaveURL(/\/painel\/clientes\/novo$/);

    // Editar cliente: o nome apagado; depois, o sucesso fica junto do botão (à vista no celular).
    await page.goto(`/painel/clientes/${client.ulid}/editar`);
    const editName = page.getByLabel('Nome do cliente');
    const save = page.getByRole('button', { name: 'Salvar dados do cliente' });
    await waitForHydration(save);
    await editName.fill('');
    await submitFromBottom(page, save);
    await expectFieldErrorAnnounced(page, editName, 'Informe o nome do cliente.');
    await editName.fill(client.name);
    await submitFromBottom(page, save);
    const saved = page.getByText('Dados do cliente salvos.', { exact: true });
    await expectClearOfBars(saved);
    // Sem erro de campo, o foco fica no botão (ARQUITETURA §15, "Recriar só os campos").
    await expect(save).toBeFocused();
    expect(await textContrast(saved)).toBeGreaterThanOrEqual(4.5);

    // Campanha, briefing e evento: o nome ou o título vazio.
    for (const [path, label, button, message] of [
      [
        `/painel/campanhas/nova?cliente=${client.ulid}`,
        'Nome',
        'Criar campanha',
        'Informe o nome da campanha.',
      ],
      [
        `/painel/briefings/novo?cliente=${client.ulid}`,
        'Título',
        'Registrar briefing',
        'Informe o título do briefing.',
      ],
      [
        `/painel/calendario/eventos/novo?cliente=${client.ulid}`,
        'Título',
        'Criar evento',
        'Informe o título do evento.',
      ],
    ] as const) {
      await page.goto(path);
      const field = page.getByLabel(label, { exact: true });
      await submitFromBottom(page, page.getByRole('button', { name: button }));
      await expectFieldErrorAnnounced(page, field, message);
    }

    // Convite da equipe (Configurações): o e-mail vazio.
    await page.goto('/painel/configuracoes');
    const invite = page.getByTestId('invite-form');
    await submitFromBottom(page, invite.getByRole('button', { name: 'Enviar convite' }));
    await expectFieldErrorAnnounced(
      page,
      invite.getByLabel('E-mail', { exact: true }),
      'Informe o e-mail de quem vai receber o convite.',
    );

    // Convite do cliente (página do cliente, no fim da página): o e-mail vazio.
    await page.goto(`/painel/clientes/${client.ulid}`);
    const clientInvite = page.getByTestId('client-invite-form');
    await submitFromBottom(page, clientInvite.getByRole('button', { name: 'Enviar convite' }));
    await expectFieldErrorAnnounced(
      page,
      clientInvite.getByLabel('E-mail', { exact: true }),
      'Informe o e-mail de quem vai receber o convite.',
    );
  });
}

test.describe('decisão do portal com a resposta segurada', () => {
  // Sem o service worker: o `page.route` que segura a Server Action não pode ser contornado por
  // ele; o teste confere com `expectNoServiceWorker`.
  test.use({ serviceWorkers: 'block' });

  test('decisão do cliente sem a nota obrigatória: no link mágico e na fila do portal, o foco vai ao campo da nota, que o leitor de tela lê com o erro; quem já foi para outro campo enquanto o servidor respondia continua onde está', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tag = suffix();
    const client = await planningClient(`Zz Nota obrigatória ${tag}`, []);
    const accountId = await connectedAccount(client.id, `conta_${tag}`);
    const linked = await readyPost({
      clientId: client.id,
      accountId,
      caption: `Pelo link ${tag}`,
      status: 'awaiting_client',
    });
    const queued = await readyPost({
      clientId: client.id,
      accountId,
      caption: `Pela fila ${tag}`,
      status: 'awaiting_client',
    });
    await pendingApproval(client.id, linked.id);
    await pendingApproval(client.id, queued.id);
    const token = await magicLink({ clientId: client.id, postId: linked.id });

    // Link mágico: "Enviar pedido de ajuste" sem o texto.
    await page.goto(`/aprovar/${token}`);
    const summary = page.locator('summary', { hasText: 'Solicitar ajustes' });
    await waitForHydration(summary);
    await summary.click();
    const changes = page.getByTestId('decision-changes');
    await changes.getByRole('button', { name: 'Enviar pedido de ajuste' }).click();
    await expectFieldErrorAnnounced(
      page,
      changes.getByLabel('O que precisa mudar?'),
      'Descreva o ajuste desejado.',
    );

    // Fila do portal: "Solicitar ajustes" sem o comentário da decisão.
    const approver = await clientUser({
      clientId: client.id,
      role: 'client_admin',
      name: `Aprovador ${tag}`,
      tag,
    });
    await login(page, approver.email);
    await expect(page).toHaveURL(/\/portal$/);
    await page.goto('/portal/aprovacoes');
    const card = page.locator(`[data-testid="queue-card"][data-post="${queued.ulid}"]`);
    const toggle = card.getByTestId('queue-toggle');
    await waitForHydration(toggle);
    await toggle.click();
    const panel = card.getByTestId('queue-panel');
    const note = panel.getByLabel('Comentário da decisão');
    await panel.getByRole('button', { name: 'Solicitar ajustes' }).click();
    await expectFieldErrorAnnounced(page, note, 'Descreva o ajuste desejado.');

    // A resposta demora e a pessoa vai para o comentário da conversa: o foco fica lá.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let arrived = () => {};
    const requested = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    await expectNoServiceWorker(page);
    await page.route('**/portal/aprovacoes**', async (route) => {
      if (route.request().method() === 'POST') {
        arrived();
        await held;
      }
      await route.continue();
    });
    try {
      const response = page.waitForResponse(
        (candidate) =>
          candidate.request().method() === 'POST' && candidate.url().includes('/portal/aprovacoes'),
      );
      await panel.getByRole('button', { name: 'Reprovar' }).click();
      await requested;
      const comment = panel.getByLabel('Novo comentário');
      await comment.focus();
      await comment.pressSequentially('digitando');
      release();
      await response;
      await expect(
        panel.getByText('Diga o motivo da reprovação: sem isso a equipe não sabe o que corrigir.'),
      ).toBeVisible();
      await expect(comment).toBeFocused();
      await expect(comment).toHaveValue('digitando');
    } finally {
      release();
      await page.unrouteAll({ behavior: 'wait' });
    }
  });
});

test('celular: a mensagem de erro de campo não fica atrás do cabeçalho fixo nem da barra inferior no evento (o campo do título logo abaixo do cabeçalho)', async ({
  page,
}) => {
  test.skip(!isMobile(page), 'o cabeçalho fixo e a barra inferior são do celular');
  const client = await planningClient(`Zz Evento erro ${suffix()}`);
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/calendario/eventos/novo?cliente=${client.ulid}`);
  const title = page.getByLabel('Título', { exact: true });
  await submitFromBottom(page, page.getByRole('button', { name: 'Criar evento' }));
  await expectFieldErrorAnnounced(page, title, 'Informe o título do evento.');
  // O rótulo também fica à vista (subindo, ele vai para o topo da área livre).
  await expectClearOfBars(page.getByText('Título', { exact: true }).first());
});
