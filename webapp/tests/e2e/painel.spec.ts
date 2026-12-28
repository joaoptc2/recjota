import { ulid as newUlid } from 'ulid';
import { connectedAccount } from './approval-helpers';
import { agencyUser } from './dashboard-helpers';
import { expect, isMobile, login, test } from './fixtures';
import {
  expectNoHorizontalOverflow,
  planningClient,
  suffix,
  withDatabase,
} from './planning-helpers';

/**
 * Painel inicial da agência (Fase B, passo D3) no celular (390 px) e no
 * desktop: indicadores, seções e atalhos com os dados do teste, os vazios
 * que dizem o próximo passo, e textos longos sem espaço (nome do cliente,
 * legenda, erro, conta, tarefa) sem rolagem lateral. Cada teste usa um
 * usuário e um cliente próprios (sufixo aleatório): o painel dele só mostra
 * o que o teste gravou. Os avisos neste aparelho estão em avisos.spec.ts.
 */

async function insertPost(seed: {
  clientId: number;
  caption: string;
  status: string;
  accountId?: number | null;
  scheduledSql?: string;
  lastError?: string | null;
  publishedSql?: string | null;
}): Promise<{ id: number; ulid: string }> {
  const ulid = newUlid();
  const id = await withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into posts (ulid, client_id, type, caption, scheduled_at, status, approval_status,
         current_version, social_account_id, last_error, published_at)
       values ($1, $2, 'feed_image', $3, ${seed.scheduledSql ?? 'null'}, $4, 'pending', 1, $5, $6,
         ${seed.publishedSql ?? 'null'})
       returning id`,
      [
        ulid,
        seed.clientId,
        seed.caption,
        seed.status,
        seed.accountId ?? null,
        seed.lastError ?? null,
      ],
    );
    return Number(rows[0]?.id);
  });
  return { id, ulid };
}

test('painel com dados: indicadores, seções, prazo de decisão, atalhos e textos longos sem rolagem lateral', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const longName = `Cliente${tag}${'X'.repeat(113)}`;
  const client = await planningClient(longName, []);
  const user = await agencyUser('gestor', [client.id]);
  const accountId = await connectedAccount(client.id, `conta_${tag}_${'u'.repeat(60)}`);
  await withDatabase((db) =>
    db.query(
      `update social_accounts set token_expires_at = now() + interval '3 days' where id = $1`,
      [accountId],
    ),
  );
  const longCaption = `Legenda${tag}${'L'.repeat(173)}`;
  const awaiting = await insertPost({
    clientId: client.id,
    caption: longCaption,
    status: 'awaiting_client',
    accountId,
    scheduledSql: "now() + interval '5 days'",
  });
  await withDatabase((db) =>
    db.query(
      `insert into approvals (client_id, post_id, post_version, requested_at, due_at, status)
       values ($1, $2, 1, now(), now() + interval '20 hours', 'pending')`,
      [client.id, awaiting.id],
    ),
  );
  const noRequest = await insertPost({
    clientId: client.id,
    caption: `Sem pedido ${tag}`,
    status: 'awaiting_client',
  });
  const failed = await insertPost({
    clientId: client.id,
    caption: `Falhou ${tag}`,
    status: 'failed',
    accountId,
    lastError: `Erro${tag}${'E'.repeat(120)}`,
  });
  await insertPost({
    clientId: client.id,
    caption: `Agendado ${tag}`,
    status: 'scheduled',
    accountId,
    scheduledSql: "now() + interval '2 days'",
  });
  await insertPost({
    clientId: client.id,
    caption: `Publicado ${tag}`,
    status: 'published',
    accountId,
    scheduledSql: 'now()',
    publishedSql: 'now()',
  });
  const longTask = `Tarefa${tag}${'T'.repeat(150)}`;
  await withDatabase((db) =>
    db.query(
      `insert into tasks (ulid, client_id, title, status, priority, assignee_id, due_at)
       values ($1, $2, $3, 'todo', 'normal', $4, now() - interval '1 day'),
              ($5, $2, $6, 'doing', 'normal', $4, null)`,
      [newUlid(), client.id, longTask, user.id, newUlid(), `Sem prazo ${tag}`],
    ),
  );

  await login(page, user.email);
  await expect(page).toHaveURL(/\/painel$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Painel' })).toBeAttached();

  const stats = page.getByTestId('dashboard-stats');
  await expect(stats.getByRole('link', { name: /Aguardando cliente\s*2/ })).toBeVisible();
  await expect(stats.getByRole('link', { name: /Vence em 24h\s*1/ })).toBeVisible();
  await expect(stats).toContainText(/Publicações com falha\s*1/);
  await expect(stats).toContainText(/Tokens expirando\s*1/);

  const stuck = page.getByTestId('dashboard-stuck');
  await expect(stuck.getByRole('link', { name: new RegExp(`Legenda${tag}`) })).toHaveAttribute(
    'href',
    `/painel/posts/${awaiting.ulid}`,
  );
  await expect(stuck).toContainText(`${longCaption.slice(0, 60)}...`);
  await expect(stuck).toContainText(/responder até \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/);
  await expect(stuck.getByRole('link', { name: new RegExp(`Sem pedido ${tag}`) })).toContainText(
    'sem conta · sem data',
  );
  await expect(stuck).toContainText('sem pedido aberto: reenvie o link pela fila de aprovação');
  await expect(stuck.locator(`a[href="/painel/posts/${noRequest.ulid}"]`)).toBeVisible();

  const failedSection = page.getByTestId('dashboard-failed');
  const failedRow = failedSection.locator(`a[href="/painel/posts/${failed.ulid}"]`);
  await expect(failedRow).toContainText(`Erro${tag}`);
  // A linha do Blade: legenda e erro, sem o nome do cliente (TELAS-114, CLIENTES-161).
  await expect(failedRow).toContainText(`Falhou ${tag}`);
  await expect(failedRow).not.toContainText(`Cliente${tag}`);
  await expect(page.getByTestId('dashboard-tokens')).toContainText(/expira \d{2}\/\d{2}\/\d{4}/);
  const tasks = page.getByTestId('dashboard-tasks');
  await expect(tasks.getByRole('link', { name: new RegExp(`Tarefa${tag}`) })).toHaveAttribute(
    'href',
    `/painel/tarefas?cliente=${client.ulid}&mine=1`,
  );
  await expect(tasks).toContainText(/atrasada · \d{2}\/\d{2}\/\d{4}/);
  await expect(tasks).toContainText('sem prazo');
  await expect(page.getByTestId('dashboard-upcoming')).toContainText(`Agendado ${tag}`);
  const volume = page.getByTestId('dashboard-volume');
  await expect(volume.getByRole('link', { name: longName })).toHaveAttribute(
    'href',
    `/painel/clientes/${client.ulid}`,
  );
  await expect(volume.locator('li')).toContainText(/1$/);

  const shortcuts = page.getByRole('navigation', { name: 'Atalhos' });
  await expect(shortcuts.getByRole('link', { name: 'Novo post' })).toHaveAttribute(
    'href',
    '/painel/posts/novo',
  );
  await expect(shortcuts.getByRole('link', { name: 'Aprovações' })).toBeVisible();

  // Disposição do Blade (TELAS-117): as quatro seções do Laravel em 2 colunas a partir de
  // 1024 px; "Próximas publicações" e "Volume publicado no mês" em largura inteira, abaixo.
  const box = async (testId: string) => {
    const found = await page.getByTestId(testId).boundingBox();
    if (found === null) {
      throw new Error(`${testId} sem caixa`);
    }
    return found;
  };
  const statsBox = await box('dashboard-stats');
  const stuckBox = await box('dashboard-stuck');
  const failedBox = await box('dashboard-failed');
  const tasksBox = await box('dashboard-tasks');
  const upcomingBox = await box('dashboard-upcoming');
  const volumeBox = await box('dashboard-volume');
  if (isMobile(page)) {
    expect(Math.abs(stuckBox.width - statsBox.width)).toBeLessThan(2);
  } else {
    expect(Math.abs(failedBox.y - stuckBox.y)).toBeLessThan(2);
    expect(stuckBox.width).toBeLessThan(statsBox.width * 0.6);
  }
  for (const wide of [upcomingBox, volumeBox]) {
    expect(Math.abs(wide.width - statsBox.width)).toBeLessThan(2);
    expect(wide.y).toBeGreaterThanOrEqual(tasksBox.y + tasksBox.height);
  }
  expect(volumeBox.y).toBeGreaterThan(upcomingBox.y);

  // Nome do cliente, legenda, erro, conta e título da tarefa sem espaço não alargam a tela.
  await expectNoHorizontalOverflow(page);

  // O indicador leva à fila (no Laravel não era link).
  await stats.getByRole('link', { name: /Aguardando cliente/ }).click();
  await expect(page).toHaveURL(/\/painel\/aprovacoes$/);
});

test('painel vazio: sem cliente, o próximo passo; com cliente sem nada, cada seção diz o que vem', async ({
  page,
}) => {
  const lonely = await agencyUser('gestor', []);
  await login(page, lonely.email);
  await expect(page).toHaveURL(/\/painel$/);
  const noClient = page.getByTestId('dashboard-no-client');
  await expect(noClient).toContainText('Nenhum cliente atribuído a você');
  await expect(noClient).toContainText('Peça a um administrador para vincular você a um cliente.');
  await expect(page.getByTestId('dashboard-stats')).toHaveCount(0);
  await expect(page.getByTestId('push-toggle')).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  await page.context().clearCookies();
  const client = await planningClient(`Painel vazio ${suffix()}`, []);
  const user = await agencyUser('criador', [client.id]);
  await login(page, user.email);
  await expect(page).toHaveURL(/\/painel$/);
  await expect(page.getByTestId('dashboard-stuck')).toContainText('Nada travado com o cliente');
  await expect(page.getByTestId('dashboard-stuck')).toContainText(
    'Quando um post for enviado para aprovação ele aparece aqui, com o prazo de decisão.',
  );
  await expect(page.getByTestId('dashboard-failed')).toContainText('Nenhuma falha de publicação');
  await expect(page.getByTestId('dashboard-tokens')).toContainText('Todos os tokens em dia');
  await expect(page.getByTestId('dashboard-tasks')).toContainText('Sem tarefas abertas para você');
  await expect(page.getByTestId('dashboard-upcoming')).toContainText('Nada agendado por enquanto');
  await expect(page.getByTestId('dashboard-volume')).toContainText(client.name);
  await expect(page.getByTestId('dashboard-stats')).toContainText(/Aguardando cliente\s*0/);
  await expectNoHorizontalOverflow(page);
});
