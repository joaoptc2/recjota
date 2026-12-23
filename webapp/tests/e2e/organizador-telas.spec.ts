import { ulid as newUlid } from 'ulid';
import { FUTURE_YEAR } from './approval-helpers';
import { DEMO, expect, login, test, waitForHydration } from './fixtures';
import {
  expectNoHorizontalOverflow,
  ownerOfTest,
  planningClient,
  suffix,
  withDatabase,
} from './planning-helpers';

/**
 * Telas do modo organizador (Fase 1, publicação automática desligada; ARQUITETURA §34): a página
 * "Integrações" só com Google Drive e OneDrive, a do cliente sem a seção do Instagram, as rotas
 * do Instagram em 404, o composer sem conta, com "Data planejada", o painel com "Para publicar
 * hoje" e "Atrasados" e a Saúde com as rotinas do Instagram desligadas. Só roda com o servidor no
 * modo organizador (`E2E_INSTAGRAM_ENABLED=false npm run e2e`); com a flag ligada (o padrão do
 * e2e), as telas de sempre são as de `instagram.spec.ts` e `posts.spec.ts`.
 */
test.skip(
  process.env.E2E_INSTAGRAM_ENABLED !== 'false',
  'só no modo organizador (E2E_INSTAGRAM_ENABLED=false)',
);

test('integrações sem Instagram: só as nuvens, cliente sem a seção do Instagram e rotas do Instagram em 404', async ({
  page,
}) => {
  const client = await planningClient(`Organizador ${suffix()}`);
  await login(page, DEMO.gestor.email);
  await page.waitForURL('**/painel');

  await page.goto('/painel/integracoes');
  await expect(page.getByRole('heading', { level: 1, name: 'Integrações' })).toBeVisible();
  await expect(page.getByText('Google Drive e OneDrive conectados aos clientes')).toBeVisible();
  await expect(page.getByTestId('instagram-off-note')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Arquivos na nuvem' })).toBeVisible();
  await expect(page.getByText(/Token vence em/)).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Conectar Instagram/ })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  await page.goto(`/painel/clientes/${client.ulid}`);
  await expect(page.locator('#arquivos-na-nuvem')).toBeVisible();
  await expect(page.locator('#contas-conectadas')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Conectar Instagram/ })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  const connect = await page.goto(`/painel/integracoes/instagram/conectar/${client.ulid}`);
  expect(connect?.status()).toBe(404);
  await expect(page.getByText('Conexão com o Instagram desligada')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ir para Clientes' })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  const webhook = await page.request.get('/api/webhooks/instagram?hub.mode=subscribe');
  expect(webhook.status()).toBe(404);
});

test('composer sem conta do Instagram: "Data planejada", sem "Conta" nem "Publicar também em", e o rascunho salva', async ({
  page,
}) => {
  const client = await planningClient(`Composer organizador ${suffix()}`);
  await login(page, DEMO.gestor.email);
  await page.waitForURL('**/painel');

  await page.goto(`/painel/posts/novo?cliente=${client.ulid}`);
  await waitForHydration(page.getByLabel('Legenda'));
  await expect(page.getByLabel('Conta', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Publicar também em' })).toHaveCount(0);
  await expect(page.getByLabel('Agendar para')).toHaveCount(0);
  await expect(page.getByTestId('best-hours')).toHaveCount(0);
  await expect(page.getByText(/não tem conta do Instagram conectada/)).toHaveCount(0);

  const caption = `Planejado sem conta ${suffix()}`;
  await page.getByLabel('Legenda').fill(caption);
  await page.getByLabel('Data planejada', { exact: true }).fill(`${FUTURE_YEAR}-03-15T18:00`);
  await expectNoHorizontalOverflow(page);
  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  await expect(page).toHaveURL(/\/painel\/posts\/[0-9A-HJKMNP-TV-Z]{26}\/editar/);
  await expect(page.getByTestId('page-success')).toContainText('Rascunho salvo.');
  await waitForHydration(page.getByLabel('Legenda'));
  await expect(page.getByLabel('Legenda')).toHaveValue(caption);
  await expect(page.getByLabel('Data planejada', { exact: true })).toHaveValue(
    `${FUTURE_YEAR}-03-15T18:00`,
  );
  await expectNoHorizontalOverflow(page);
});

/** Gestor só do teste (a senha é a do seed): o painel dele mostra só o cliente do teste. */
async function gestorOfTest(label: string): Promise<string> {
  const email = `gestor-${label}-${suffix()}@agencia-e2e.test`;
  await withDatabase((db) =>
    db.query(
      `insert into users (ulid, name, email, email_verified_at, password, type, role, timezone,
         locale, is_active)
       select $1, $2, $3, now(), password, 'agency', 'gestor', 'America/Sao_Paulo', 'pt_BR', true
         from users where email = $4`,
      [newUlid(), `Gestor ${label} ${suffix()}`, email, DEMO.owner.email],
    ),
  );
  return email;
}

async function approvedPostAt(
  clientId: number,
  caption: string,
  status: 'approved' | 'scheduled',
  offsetMinutes: number,
): Promise<string> {
  const ulid = newUlid();
  await withDatabase((db) =>
    db.query(
      `insert into posts (ulid, client_id, type, caption, status, approval_status, current_version,
         approved_version, scheduled_at, created_at, updated_at)
       values ($1, $2, 'feed_image', $3, $4, 'approved', 1, 1,
         now() + make_interval(mins => $5), now(), now())`,
      [ulid, clientId, caption, status, offsetMinutes],
    ),
  );
  return ulid;
}

/** O dia civil em São Paulo (o fuso do cliente do teste) de agora + `minutes`. */
function saoPauloDay(minutes = 0): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(
    new Date(Date.now() + minutes * 60_000),
  );
}

test('painel do organizador: "Para publicar hoje" e "Atrasados" no lugar dos blocos do Instagram; o atrasado leva ao post, que é marcado como publicado e sai da lista', async ({
  page,
}) => {
  // "Hoje" no fuso do cliente: perto da meia-noite o post de daqui a 20 min já é de amanhã.
  test.skip(saoPauloDay() !== saoPauloDay(30), 'perto da meia-noite em São Paulo');
  const email = await gestorOfTest('painel');
  const client = await planningClient(`Painel organizador ${suffix()}`, [
    { email, role: 'gestor' },
  ]);
  const todayCaption = `Sai hoje ${suffix()}`;
  const lateCaption = `Passou da hora ${suffix()}`;
  await approvedPostAt(client.id, todayCaption, 'approved', 20);
  const lateUlid = await approvedPostAt(client.id, lateCaption, 'scheduled', -120);

  await login(page, email);
  await page.waitForURL('**/painel');
  const stats = page.getByTestId('dashboard-stats');
  await expect(stats.getByText('Para publicar hoje')).toBeVisible();
  await expect(stats.getByText('Atrasados')).toBeVisible();
  await expect(page.getByText('Publicações com falha')).toHaveCount(0);
  await expect(page.getByText('Tokens expirando')).toHaveCount(0);
  await expect(page.getByTestId('dashboard-failed')).toHaveCount(0);
  await expect(page.getByTestId('dashboard-tokens')).toHaveCount(0);

  const today = page.getByTestId('dashboard-today');
  const overdue = page.getByTestId('dashboard-overdue');
  await expect(today.getByRole('link', { name: new RegExp(todayCaption) })).toBeVisible();
  await expect(today.getByText(lateCaption)).toHaveCount(0);
  const lateLink = overdue.getByRole('link', { name: new RegExp(lateCaption) });
  await expect(lateLink).toBeVisible();
  await expect(lateLink).toContainText('passou da hora: marque como publicado ou reagende');
  await expect(overdue.getByText(todayCaption)).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  await lateLink.click();
  await page.waitForURL(`**/painel/posts/${lateUlid}`);
  const section = page.getByTestId('post-mark-published');
  const button = section.getByRole('button', { name: 'Marcar como publicado' });
  await waitForHydration(button);
  await button.click();
  await expect(page.getByText('Post marcado como publicado.')).toBeVisible();
  await expect(page.getByTestId('published-line')).toContainText(
    /Publicado em \d{2}\/\d{2}\/\d{4}/,
  );

  await page.goto('/painel');
  await expect(
    page.getByTestId('dashboard-overdue').getByText('Nenhum post atrasado'),
  ).toBeVisible();
  await expect(page.getByTestId('dashboard-overdue').getByText(lateCaption)).toHaveCount(0);
  await expect(page.getByTestId('dashboard-today').getByText(todayCaption)).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test('Saúde do sistema no modo organizador: as rotinas do Instagram aparecem desligadas de propósito e "Tokens vencendo" diz "Desligada"', async ({
  page,
}) => {
  const email = await ownerOfTest('saude-organizador');
  await login(page, email);
  await page.waitForURL('**/painel');
  await page.goto('/painel/configuracoes');
  const health = page.getByTestId('system-health');
  await expect(health.getByRole('heading', { name: 'Saúde do sistema' })).toBeVisible();
  await expect(health.getByTestId('tokens-stat-off')).toContainText('Desligada');
  const routines = health.getByTestId('instagram-routine-off');
  await expect(routines).toHaveCount(6);
  for (const label of [
    'Despachar publicações',
    'Checar containers do Instagram',
    'Renovar tokens do Instagram',
    'Coletar métricas das contas',
    'Coletar métricas dos posts',
    'Relatório mensal por e-mail',
  ]) {
    await expect(routines.filter({ hasText: label })).toContainText(
      'Desligada (publicação automática desligada)',
    );
  }
  await expect(health.getByText(/Tokens que vencem em/)).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});
