import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { clientUser, expectFocusInside } from './approval-helpers';
import {
  agencyUser,
  browserStillSubscribed,
  expireSessionsOf,
  fakePushManager,
  pushToggle,
  subscriptionsOf,
} from './dashboard-helpers';
import { expect, login, test, waitForHydration } from './fixtures';
import { expectNoHorizontalOverflow, planningClient, suffix } from './planning-helpers';

/**
 * "Avisos neste aparelho" (Web Push, Fase B, passo D3) no painel inicial da
 * agência e no portal, no celular (390 px) e no desktop: ativar e desativar
 * com a permissão de notificação concedida pelo contexto do Playwright, a
 * inscrição gravada e apagada no banco (também ao sair), os estados "não
 * suportado" e "bloqueado" explicados na tela e o foco, que fica no botão
 * (nunca no `<body>`). A inscrição do navegador é imitada (o Chromium do e2e
 * não fala com o serviço de push do Google): nada sai para a rede.
 *
 * Navegador: o Chromium completo em modo headless, não o
 * chrome-headless-shell que o Playwright usa por padrão — no shell não há
 * notificações (`Notification.permission` é sempre "denied", mesmo com a
 * permissão concedida pelo contexto), e o botão ficaria em "bloqueado".
 */
function fullChromium(): string | null {
  if (process.env.E2E_CHROMIUM_PATH) {
    return process.env.E2E_CHROMIUM_PATH;
  }
  try {
    if (existsSync(chromium.executablePath())) {
      return chromium.executablePath();
    }
  } catch {
    // Sem caminho padrão: procura abaixo.
  }
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH;
  return (
    [base ? join(base, 'chromium') : null, '/usr/bin/chromium'].find(
      (candidate): candidate is string => candidate !== null && existsSync(candidate),
    ) ?? null
  );
}

const executablePath = fullChromium();
if (executablePath !== null) {
  test.use({ launchOptions: { executablePath } });
}

test('avisos neste aparelho no painel: ativar pelo teclado com a permissão concedida, "Sair" apaga a inscrição, e de volta: recarregar e desativar', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await context.grantPermissions(['notifications']);
  const endpoint = await fakePushManager(context);
  const client = await planningClient(`Avisos ${suffix()}`, []);
  const user = await agencyUser('gestor', [client.id]);

  await login(page, user.email);
  await expect(page).toHaveURL(/\/painel$/);
  const toggle = await pushToggle(page);
  await expect(toggle).toHaveAttribute('data-push-state', 'off');
  await expect(toggle).toContainText('quando um cliente decide um post que você acompanha');
  const enable = toggle.getByRole('button', { name: 'Ativar avisos' });
  await waitForHydration(enable);

  // Sem conexão (a Server Action não chega ao servidor): o aviso de conexão junto do botão,
  // nada de "Erro 500", o foco fica no botão e nada é gravado.
  await page.route(
    (url) => url.pathname === '/painel',
    (route) =>
      route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue(),
  );
  await enable.focus();
  await page.keyboard.press('Enter');
  await expect(toggle.getByTestId('push-feedback')).toHaveText(
    'Sem conexão com o servidor: não deu para confirmar a mudança. Confira a conexão e tente de novo.',
  );
  await expect(toggle).toHaveAttribute('data-push-state', 'off');
  await expect(enable).toBeFocused();
  await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
  expect(await subscriptionsOf(user.id)).toEqual([]);

  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('data-push-state', 'on');
  await expect(toggle.getByTestId('push-feedback')).toHaveText(
    'Pronto: os avisos chegam neste aparelho.',
  );
  // O mesmo botão, agora "Desativar avisos", continua com o foco.
  await expect(toggle.getByRole('button', { name: 'Desativar avisos' })).toBeFocused();
  await expect.poll(() => subscriptionsOf(user.id)).toEqual([endpoint]);

  // Sair logo depois de ativar (sem recarregar): o servidor esquece este aparelho para quem saiu.
  const logout = page.getByRole('button', { name: 'Sair' }).filter({ visible: true }).first();
  await waitForHydration(logout);
  await logout.click();
  await expect(page).toHaveURL(/\/entrar$/);
  await expect.poll(() => subscriptionsOf(user.id)).toEqual([]);

  // De volta no mesmo aparelho: o navegador ainda tem a inscrição, o servidor não → desativado.
  await login(page, user.email);
  await expect(page).toHaveURL(/\/painel$/);
  const back = await pushToggle(page);
  await expect(back).toHaveAttribute('data-push-state', 'off');
  const again = back.getByRole('button', { name: 'Ativar avisos' });
  await waitForHydration(again);
  await again.click();
  await expect(back).toHaveAttribute('data-push-state', 'on');
  await expect.poll(() => subscriptionsOf(user.id)).toEqual([endpoint]);

  // Recarregar confere com o servidor: continua ativado; desativar pelo teclado.
  await page.reload();
  const reloaded = await pushToggle(page);
  await expect(reloaded).toHaveAttribute('data-push-state', 'on');
  const disable = reloaded.getByRole('button', { name: 'Desativar avisos' });
  await waitForHydration(disable);
  await disable.focus();
  await page.keyboard.press('Enter');
  await expect(reloaded).toHaveAttribute('data-push-state', 'off');
  await expect(reloaded.getByTestId('push-feedback')).toHaveText(
    'Pronto: este aparelho não recebe mais avisos.',
  );
  await expect(reloaded.getByRole('button', { name: 'Ativar avisos' })).toBeFocused();
  await expectFocusInside(page);
  await expect.poll(() => subscriptionsOf(user.id)).toEqual([]);
  await expectNoHorizontalOverflow(page);
});

test('navegador compartilhado: a sessão de quem ativou vence e outra pessoa entra — o aparelho para de receber os avisos de quem saiu', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await context.grantPermissions(['notifications']);
  const endpoint = await fakePushManager(context);
  const client = await planningClient(`Compartilhado ${suffix()}`, []);
  const other = await planningClient(`Outro cliente ${suffix()}`, []);
  const first = await agencyUser('gestor', [client.id]);
  const second = await agencyUser('gestor', [other.id]);

  await login(page, first.email);
  await expect(page).toHaveURL(/\/painel$/);
  const toggle = await pushToggle(page);
  const enable = toggle.getByRole('button', { name: 'Ativar avisos' });
  await waitForHydration(enable);
  await enable.click();
  await expect(toggle).toHaveAttribute('data-push-state', 'on');
  await expect.poll(() => subscriptionsOf(first.id)).toEqual([endpoint]);

  // 30 dias sem uso: a sessão vence sem ninguém clicar em "Sair". Quem abre o navegador cai no
  // login, e a sessão vencida apagada leva a inscrição junto.
  await expireSessionsOf(first.id);
  await page.goto('/painel');
  await expect(page).toHaveURL(/\/entrar/);
  await expect.poll(() => subscriptionsOf(first.id)).toEqual([]);

  // Outra pessoa entra no mesmo navegador: o botão diz "desativado" e o navegador deixa de estar
  // inscrito (a inscrição antiga é cancelada aqui também).
  await login(page, second.email);
  await expect(page).toHaveURL(/\/painel$/);
  const back = await pushToggle(page);
  await expect(back).toHaveAttribute('data-push-state', 'off');
  await expect.poll(() => browserStillSubscribed(page)).toBe(false);
  expect(await subscriptionsOf(second.id)).toEqual([]);

  // Se ela quiser, ativa para si.
  const mine = back.getByRole('button', { name: 'Ativar avisos' });
  await waitForHydration(mine);
  await mine.focus();
  await page.keyboard.press('Enter');
  await expect(back).toHaveAttribute('data-push-state', 'on');
  await expect(back.getByRole('button', { name: 'Desativar avisos' })).toBeFocused();
  await expect.poll(() => subscriptionsOf(second.id)).toEqual([endpoint]);
  expect(await subscriptionsOf(first.id)).toEqual([]);
});

test('avisos neste aparelho: navegador sem suporte explica o caminho (iPhone: Tela de Início) e o botão fica indisponível com foco', async ({
  page,
  context,
}) => {
  await context.addInitScript(() => {
    // Navegador sem Web Push (no iPhone, fora do app adicionado à Tela de Início).
    Reflect.deleteProperty(window, 'PushManager');
  });
  const client = await planningClient(`Sem suporte ${suffix()}`, []);
  const user = await agencyUser('gestor', [client.id]);
  await login(page, user.email);
  await expect(page).toHaveURL(/\/painel$/);
  const toggle = await pushToggle(page);
  await expect(toggle).toHaveAttribute('data-push-state', 'unsupported');
  await expect(toggle.getByTestId('push-state-text')).toContainText(
    'Este navegador não recebe avisos.',
  );
  await expect(toggle).toContainText('Adicionar à Tela de Início');
  const button = toggle.getByRole('button', { name: 'Ativar avisos' });
  await expect(button).toHaveAttribute('aria-disabled', 'true');
  await waitForHydration(button);
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toBeFocused();
  await expect(toggle).toHaveAttribute('data-push-state', 'unsupported');
  await expectNoHorizontalOverflow(page);
});

test('avisos neste aparelho: permissão bloqueada no navegador diz como liberar e nada é gravado', async ({
  page,
  context,
}) => {
  await context.addInitScript(() => {
    Object.defineProperty(Notification, 'permission', { get: () => 'denied' });
  });
  const client = await planningClient(`Bloqueado ${suffix()}`, []);
  const user = await agencyUser('gestor', [client.id]);
  await login(page, user.email);
  await expect(page).toHaveURL(/\/painel$/);
  const toggle = await pushToggle(page);
  await expect(toggle).toHaveAttribute('data-push-state', 'blocked');
  await expect(toggle.getByTestId('push-state-text')).toContainText(
    'Os avisos estão bloqueados para este site.',
  );
  await expect(toggle).toContainText('Notificações › Permitir');
  const button = toggle.getByRole('button', { name: 'Ativar avisos' });
  await expect(button).toHaveAttribute('aria-disabled', 'true');
  await waitForHydration(button);
  // Clicar no botão indisponível (Playwright não clica em aria-disabled sem `force`).
  await button.click({ force: true });
  await expect(button).toBeFocused();
  await expect(toggle).toHaveAttribute('data-push-state', 'blocked');
  expect(await subscriptionsOf(user.id)).toEqual([]);
  await expectNoHorizontalOverflow(page);
});

test('avisos neste aparelho no portal: o aprovador ativa e desativa, sem texto técnico; o visualizador não vê o botão', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  await context.grantPermissions(['notifications']);
  const endpoint = await fakePushManager(context);
  const client = await planningClient(`Portal avisos ${suffix()}`, []);
  const approver = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Aprovadora ${suffix()}`,
    tag: suffix(),
  });
  const viewer = await clientUser({
    clientId: client.id,
    role: 'client_viewer',
    name: `Visualizador ${suffix()}`,
    tag: suffix(),
  });

  await login(page, viewer.email);
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByTestId('push-toggle')).toHaveCount(0);

  await page.context().clearCookies();
  await login(page, approver.email);
  await expect(page).toHaveURL(/\/portal$/);
  const toggle = await pushToggle(page);
  await expect(toggle).toHaveAttribute('data-push-state', 'off');
  await expect(toggle).toContainText('quando um post precisar da sua aprovação');
  await expect(toggle).not.toContainText(/VAPID|chave|servidor/i);
  const enable = toggle.getByRole('button', { name: 'Ativar avisos' });
  await waitForHydration(enable);
  await enable.click();
  await expect(toggle).toHaveAttribute('data-push-state', 'on');
  await expect(toggle.getByRole('button', { name: 'Desativar avisos' })).toBeFocused();
  await expect.poll(() => subscriptionsOf(approver.id)).toEqual([endpoint]);
  await expectNoHorizontalOverflow(page);

  await toggle.getByRole('button', { name: 'Desativar avisos' }).click();
  await expect(toggle).toHaveAttribute('data-push-state', 'off');
  await expect(toggle.getByRole('button', { name: 'Ativar avisos' })).toBeFocused();
  await expect.poll(() => subscriptionsOf(approver.id)).toEqual([]);
});
