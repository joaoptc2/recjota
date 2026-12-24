import type { Page, Route } from '@playwright/test';
import {
  DEMO,
  E2E_USERS,
  expect,
  expectNoServiceWorker,
  isMobile,
  login,
  test,
  waitForHydration,
} from './fixtures';
import {
  expectNoHorizontalOverflow,
  futureYear,
  insertTask,
  mouseDrag,
  planningClient,
  suffix,
  touchDrag,
  userId,
  withDatabase,
} from './planning-helpers';

/**
 * Quadro de tarefas (Fase B, passo C3) no celular (390 px) e no desktop:
 * criar uma tarefa, movê-la arrastando (mouse no desktop, toque no celular) e
 * pelo menu "Mover tarefa" (teclado), "Só as minhas", o erro do título vazio,
 * as permissões e o título longo sem espaço que não alarga a tela. Cada teste
 * usa um cliente próprio e confere o resultado na tela e no banco.
 */

async function signIn(page: Page, email: string): Promise<void> {
  await login(page, email);
  await page.waitForURL(/\/painel$/);
}

async function savedTask(where: { ulid: string } | { title: string }): Promise<{
  ulid: string;
  status: string;
  priority: string;
  completed: boolean;
  assignee: string | null;
  dueAt: Date | null;
}> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{
      ulid: string;
      status: string;
      priority: string;
      completed_at: Date | null;
      assignee: string | null;
      due_at: Date | null;
    }>(
      `select t.ulid, t.status, t.priority, t.completed_at, u.email as assignee, t.due_at
       from tasks t left join users u on u.id = t.assignee_id
       where ${'ulid' in where ? 't.ulid' : 't.title'} = $1`,
      ['ulid' in where ? where.ulid : where.title],
    );
    const row = rows[0];
    if (row === undefined) {
      throw new Error('tarefa não encontrada no banco');
    }
    return {
      ulid: row.ulid,
      status: row.status,
      priority: row.priority,
      completed: row.completed_at !== null,
      assignee: row.assignee,
      dueAt: row.due_at,
    };
  });
}

function column(page: Page, status: string) {
  return page.locator(`section[data-column="${status}"]`);
}

function card(page: Page, ulid: string) {
  return page.locator(`li[data-task="${ulid}"]`);
}

/** Leva o puxador da tarefa até a coluna (mouse no desktop, toque no celular). */
async function dragTaskTo(page: Page, ulid: string, status: string): Promise<void> {
  const handle = page.locator(`[data-move-task="${ulid}"]`);
  await waitForHydration(handle);
  if (isMobile(page)) {
    // Colunas empilhadas: a coluna de origem no topo, a de destino logo abaixo (os dois à vista).
    await handle.evaluate((element) => {
      const section = element.closest('section');
      const top = section?.getBoundingClientRect().top ?? 0;
      window.scrollTo(0, top + window.scrollY - 64);
    });
    await touchDrag(page, handle, column(page, status).getByRole('heading'));
  } else {
    await mouseDrag(page, handle, column(page, status));
  }
}

test('criar uma tarefa e movê-la arrastando e pelo menu "Mover tarefa"', async ({ page }) => {
  const tag = suffix();
  const client = await planningClient(`Tarefas e2e ${tag}`);
  const year = futureYear();
  const title = `Roteiro do Reel ${tag}`;
  await signIn(page, DEMO.gestor.email);
  await page.goto(`/painel/tarefas?cliente=${client.ulid}`);
  await expect(page.getByText(client.name, { exact: true }).first()).toBeVisible();

  const toggle = page.getByRole('button', { name: 'Nova tarefa' });
  await waitForHydration(toggle);
  await toggle.click();
  await expect(page.getByRole('button', { name: 'Cancelar' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(page.getByLabel('Título')).toBeFocused();
  await page.getByLabel('Título').fill(title);
  await page.getByLabel('Responsável').selectOption({ label: DEMO.criador.name });
  await page.getByLabel('Prazo').fill(`${year}-03-12T18:30`);
  await page.getByLabel('Prioridade').selectOption('urgent');
  await page.getByRole('button', { name: 'Criar tarefa' }).click();

  // Retorno na tela (no Laravel nada aparecia), formulário fechado e o foco em "Nova tarefa".
  await expect(page.getByTestId('task-success')).toHaveText(`Tarefa “${title}” criada em A fazer.`);
  await expect(page.getByRole('button', { name: 'Nova tarefa' })).toBeFocused();
  const created = await savedTask({ title });
  expect(created).toMatchObject({
    status: 'todo',
    priority: 'urgent',
    assignee: DEMO.criador.email,
    completed: false,
  });
  // Reaberto, o formulário vem com título, responsável e prazo vazios e a prioridade escolhida
  // (POSTS-109, TELAS-148: a prioridade fica para a próxima tarefa).
  await page.getByRole('button', { name: 'Nova tarefa' }).click();
  await expect(page.getByLabel('Título')).toHaveValue('');
  await expect(page.getByLabel('Responsável')).toHaveValue('');
  await expect(page.getByLabel('Prazo')).toHaveValue('');
  await expect(page.getByLabel('Prioridade')).toHaveValue('urgent');
  // "Cancelar" descarta o que foi digitado (no Laravel o texto voltava ao reabrir; divergência
  // registrada no TELAS-148); a prioridade continua.
  await page.getByLabel('Título').fill(`Descartado ${tag}`);
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await page.getByRole('button', { name: 'Nova tarefa' }).click();
  await expect(page.getByLabel('Título')).toHaveValue('');
  await expect(page.getByLabel('Prioridade')).toHaveValue('urgent');
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByLabel('Título')).toHaveCount(0);
  // 18:30 em São Paulo = 21:30 UTC.
  expect(created.dueAt?.toISOString()).toBe(`${year}-03-12T21:30:00.000Z`);
  const todo = column(page, 'todo');
  await expect(card(page, created.ulid)).toBeVisible();
  await expect(todo.locator(`li[data-task="${created.ulid}"]`)).toContainText(
    `${client.name} · ${DEMO.criador.name}`,
  );
  await expect(todo.locator(`li[data-task="${created.ulid}"]`)).toContainText(`12/03/${year}`);
  await expect(page.getByTestId('count-todo')).toHaveText('1');
  // O nome de cada coluna (região) separa o rótulo da contagem: "A fazer 1", não "A fazer1".
  await expect(todo).toHaveAccessibleName('A fazer 1');
  await expect(column(page, 'doing')).toHaveAccessibleName('Em andamento 0');

  // Arrastar para "Em andamento".
  await dragTaskTo(page, created.ulid, 'doing');
  await expect(column(page, 'doing').locator(`li[data-task="${created.ulid}"]`)).toBeVisible();
  await expect(page.getByTestId('task-success')).toHaveText(`“${title}” foi para Em andamento.`);
  await expect.poll(async () => (await savedTask({ ulid: created.ulid })).status).toBe('doing');
  await expect(page.getByTestId('count-doing')).toHaveText('1');
  await expect(column(page, 'todo').getByText('vazio')).toBeVisible();

  // Menu "Mover tarefa" (a alternativa ao arrastar): clique no puxador.
  const handle = page.locator(`[data-move-task="${created.ulid}"]`);
  await waitForHydration(handle);
  await handle.click();
  const dialog = page.getByRole('dialog', { name: 'Mover tarefa' });
  await expect(dialog).toContainText(`“${title}” está em Em andamento.`);
  await expect(dialog.getByRole('button', { name: 'Em andamento (coluna atual)' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Mover para Concluída' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(column(page, 'done').locator(`li[data-task="${created.ulid}"]`)).toBeVisible();
  await expect(page.getByTestId('task-success')).toHaveText(`“${title}” foi para Concluída.`);
  // O cartão foi para outra coluna: o foco vai para o retorno, não para o <body>.
  await expect(page.getByTestId('task-feedback')).toBeFocused();
  const done = await savedTask({ ulid: created.ulid });
  expect(done).toMatchObject({ status: 'done', completed: true });
  // Concluída continua com o puxador: dá para tirá-la de lá (POSTS-252).
  await expect(column(page, 'done').locator(`[data-move-task="${created.ulid}"]`)).toBeVisible();
  await expect(column(page, 'done')).toHaveAccessibleName('Concluída 1');
  await expectNoHorizontalOverflow(page);
});

test('teclado: Enter no puxador abre o menu, Esc devolve o foco; "Só as minhas"', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Tarefas e2e ${tag}`);
  const gestorId = await userId(DEMO.gestor.email);
  const criadorId = await userId(DEMO.criador.email);
  const mine = await insertTask({
    clientId: client.id,
    title: `Minha ${tag}`,
    assigneeId: gestorId,
  });
  const theirs = await insertTask({
    clientId: client.id,
    title: `Da Carla ${tag}`,
    assigneeId: criadorId,
  });
  await signIn(page, DEMO.gestor.email);
  await page.goto(`/painel/tarefas?cliente=${client.ulid}`);
  await expect(card(page, mine)).toBeVisible();
  await expect(card(page, theirs)).toBeVisible();

  const handle = page.locator(`[data-move-task="${mine}"]`);
  await waitForHydration(handle);
  await handle.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Mover tarefa' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(handle).toBeFocused();
  expect((await savedTask({ ulid: mine })).status).toBe('todo');

  await page.keyboard.press('Space');
  await expect(dialog).toBeVisible();
  const review = dialog.getByRole('button', { name: 'Mover para Em revisão' });
  await review.focus();
  await page.keyboard.press('Enter');
  await expect(column(page, 'review').locator(`li[data-task="${mine}"]`)).toBeVisible();
  await expect.poll(async () => (await savedTask({ ulid: mine })).status).toBe('review');

  // "Só as minhas": link com aria-current, endereço com mine=1, só a do gestor.
  const filter = page.getByRole('navigation', { name: 'Filtro das tarefas' });
  await filter.getByRole('link', { name: 'Só as minhas' }).click();
  await expect(page).toHaveURL(/mine=1/);
  await expect(filter.getByRole('link', { name: 'Só as minhas' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(card(page, mine)).toBeVisible();
  await expect(card(page, theirs)).toHaveCount(0);
  await filter.getByRole('link', { name: 'Todas as tarefas' }).click();
  await expect(card(page, theirs)).toBeVisible();
});

test('menu "Mover tarefa" recusado (a tarefa foi excluída por fora): o foco fica no menu e, ao fechar, vai para o alerta do quadro com a recusa', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Tarefas e2e ${tag}`);
  const ulid = await insertTask({ clientId: client.id, title: `Excluída por fora ${tag}` });
  await signIn(page, DEMO.gestor.email);
  await page.goto(`/painel/tarefas?cliente=${client.ulid}`);
  const handle = page.locator(`[data-move-task="${ulid}"]`);
  await waitForHydration(handle);
  await handle.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Mover tarefa' });
  await expect(dialog).toBeVisible();

  // Com o menu aberto, outra pessoa exclui a tarefa.
  await withDatabase((db) =>
    db.query('update tasks set deleted_at = now() where ulid = $1', [ulid]),
  );
  const review = dialog.getByRole('button', { name: /^(Mover para Em revisão|Movendo…)$/ });
  await review.focus();
  await page.keyboard.press('Enter');
  const error = dialog.getByTestId('move-task-error');
  await expect(error).toContainText('não existe mais');
  const refusal = (await error.textContent()) ?? '';
  // O botão ficou indisponível durante o envio sem largar o foco: ele continua focado, dentro
  // do diálogo (com `disabled`, o foco caía no <body> e a recusa chegava sem ninguém no menu).
  await expect(review).toHaveText('Mover para Em revisão');
  await expect(review).toBeFocused();
  expect(
    await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))),
  ).toBe(true);
  // A tela relida tirou a tarefa (e o puxador que abriu o menu).
  await expect(card(page, ulid)).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('task-error')).toHaveText(refusal);
  await expect(page.getByTestId('task-feedback')).toBeFocused();
});

test('título vazio: erro em pt-BR abaixo do campo; o criador também cria e move', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Tarefas e2e ${tag}`);
  await signIn(page, DEMO.criador.email);
  await page.goto(`/painel/tarefas?cliente=${client.ulid}`);
  const toggle = page.getByRole('button', { name: 'Nova tarefa' });
  await waitForHydration(toggle);
  await toggle.click();
  await page.getByLabel('Título').fill('   ');
  await page.getByRole('button', { name: 'Criar tarefa' }).click();
  await expect(page.getByText('Informe o título da tarefa.')).toBeVisible();
  await expect(page.getByLabel('Título')).toHaveAttribute('aria-invalid', 'true');
  // Os campos são recriados com o erro e o foco vai para o título (o campo marcado), não para o
  // <body>.
  await expect(page.getByLabel('Título')).toBeFocused();

  const title = `Do criador ${tag}`;
  await page.getByLabel('Título').fill(title);
  await page.getByRole('button', { name: 'Criar tarefa' }).click();
  await expect(page.getByTestId('task-success')).toHaveText(`Tarefa “${title}” criada em A fazer.`);
  const created = await savedTask({ title });
  await dragTaskTo(page, created.ulid, 'doing');
  await expect.poll(async () => (await savedTask({ ulid: created.ulid })).status).toBe('doing');
});

test('sem cliente escolhido não há "Nova tarefa"; quem não alcança o cliente recebe 403', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Tarefas e2e ${tag}`);
  const ulid = await insertTask({ clientId: client.id, title: `Do cliente ${tag}` });
  await signIn(page, DEMO.gestor.email);
  // O gestor do seed tem vários clientes: sem ?cliente= é a visão agregada.
  await page.goto('/painel/tarefas');
  await expect(page.getByText('Todos os clientes').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Nova tarefa' })).toHaveCount(0);
  await expect(page.getByTestId('task-create-hint')).toHaveText(
    'Para criar uma tarefa, escolha o cliente no seletor acima.',
  );
  await expect(card(page, ulid)).toBeVisible();
  await expect(page.getByText('chega na Fase')).toHaveCount(0);

  // Criador sem nenhum cliente: estado vazio; e o ?cliente= de outro cliente → 403.
  await page.context().clearCookies();
  await signIn(page, E2E_USERS.noClient.email);
  await page.goto('/painel/tarefas');
  await expect(page.getByText('Nenhum cliente atribuído a você')).toBeVisible();
  const response = await page.goto(`/painel/tarefas?cliente=${client.ulid}`);
  expect(response?.status()).toBe(403);
});

test('título e nome de cliente longos sem espaço não alargam a tela (quadro e menu)', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Zz_${tag}_${'n'.repeat(240)}`);
  const title = `Tarefa_${tag}_${'x'.repeat(240)}`;
  const ulid = await insertTask({ clientId: client.id, title, dueAt: '2000-01-10T15:00:00Z' });
  await signIn(page, DEMO.gestor.email);
  await page.goto(`/painel/tarefas?cliente=${client.ulid}`);
  await expect(card(page, ulid)).toContainText('atrasada · 10/01/2000');
  await expectNoHorizontalOverflow(page);
  const handle = page.locator(`[data-move-task="${ulid}"]`);
  await waitForHydration(handle);
  await handle.click();
  await expect(page.getByRole('dialog', { name: 'Mover tarefa' })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.keyboard.press('Escape');
  // O formulário aberto, com o nome do cliente no rótulo acessível.
  await page.getByRole('button', { name: 'Nova tarefa' }).click();
  await expect(page.getByRole('form', { name: /^Nova tarefa para Zz_/ })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test.describe('tarefa sem conexão', () => {
  // Sem o service worker: o `page.route` que derruba a Server Action não pode ser contornado por
  // ele; o teste confere com `expectNoServiceWorker`.
  test.use({ serviceWorkers: 'block' });

  test('sem conexão: "Criar tarefa" volta com o que foi preenchido e o aviso junto do botão, com o foco; com a rede de volta, cria (B-19)', async ({
    page,
  }) => {
    const tag = suffix();
    const client = await planningClient(`Tarefas sem rede e2e ${tag}`);
    const year = futureYear();
    const title = `Tarefa sem rede ${tag}`;
    await signIn(page, DEMO.gestor.email);
    await page.goto(`/painel/tarefas?cliente=${client.ulid}`);
    const toggle = page.getByRole('button', { name: 'Nova tarefa' });
    await waitForHydration(toggle);
    await toggle.click();
    await page.getByLabel('Título').fill(title);
    await page.getByLabel('Prazo').fill(`${year}-03-12T18:30`);
    await page.getByLabel('Prioridade').selectOption('high');

    const offline = (route: Route) =>
      route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue();
    await expectNoServiceWorker(page);
    await page.route((url) => url.pathname === '/painel/tarefas', offline);
    await page.getByRole('button', { name: 'Criar tarefa' }).click();
    const lost = page.getByTestId('action-connection-lost');
    await expect(lost).toContainText(
      'Sem conexão com o servidor: não deu para confirmar se o cadastro foi feito. O que você preencheu continua aqui.',
    );
    await expect(lost).toBeFocused();
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await expect(page.getByLabel('Título')).toHaveValue(title);
    await expect(page.getByLabel('Prazo')).toHaveValue(`${year}-03-12T18:30`);
    await expect(page.getByLabel('Prioridade')).toHaveValue('high');
    await expectNoHorizontalOverflow(page);
    expect(
      await withDatabase(async (db) => {
        const { rows } = await db.query('select 1 from tasks where title = $1', [title]);
        return rows.length;
      }),
    ).toBe(0);
    await page.unrouteAll({ behavior: 'wait' });

    await page.getByRole('button', { name: 'Criar tarefa' }).click();
    await expect(page.getByTestId('task-success')).toHaveText(
      `Tarefa “${title}” criada em A fazer.`,
    );
    await expect(page.getByRole('button', { name: 'Nova tarefa' })).toBeFocused();
    expect((await savedTask({ title })).priority).toBe('high');
  });
});

test('"Todas as tarefas"/"Só as minhas" pelo teclado: o link escolhido continua com o foco (o filtro fica fora do trecho recriado, B-24)', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Tarefas filtro e2e ${tag}`);
  const gestorId = await userId(DEMO.gestor.email);
  const mine = await insertTask({
    clientId: client.id,
    title: `Minha ${tag}`,
    assigneeId: gestorId,
  });
  const theirs = await insertTask({ clientId: client.id, title: `Da equipe ${tag}` });
  await signIn(page, DEMO.gestor.email);
  await page.goto(`/painel/tarefas?cliente=${client.ulid}`);
  const filter = page.getByRole('navigation', { name: 'Filtro das tarefas' });
  const onlyMine = filter.getByRole('link', { name: 'Só as minhas' });
  const all = filter.getByRole('link', { name: 'Todas as tarefas' });
  await waitForHydration(onlyMine);
  await expect(card(page, theirs)).toBeVisible();

  await onlyMine.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/mine=1/);
  await expect(onlyMine).toHaveAttribute('aria-current', 'page');
  await expect(card(page, theirs)).toHaveCount(0);
  await expect(card(page, mine)).toBeVisible();
  await expect(onlyMine).toBeFocused();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);

  await all.focus();
  await page.keyboard.press('Enter');
  await expect(page).not.toHaveURL(/mine=1/);
  await expect(card(page, theirs)).toBeVisible();
  await expect(all).toHaveAttribute('aria-current', 'page');
  await expect(all).toBeFocused();
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
});

test('Voltar do navegador desfaz o Só as minhas (TELAS-422)', async ({ page }) => {
  const tag = suffix();
  const client = await planningClient(`Tarefas voltar e2e ${tag}`);
  const gestorId = await userId(DEMO.gestor.email);
  const mine = await insertTask({
    clientId: client.id,
    title: `Minha ${tag}`,
    assigneeId: gestorId,
  });
  const theirs = await insertTask({ clientId: client.id, title: `Da equipe ${tag}` });
  await signIn(page, DEMO.gestor.email);
  await page.goto(`/painel/tarefas?cliente=${client.ulid}`);
  const filter = page.getByRole('navigation', { name: 'Filtro das tarefas' });
  const onlyMine = filter.getByRole('link', { name: 'Só as minhas' });
  const all = filter.getByRole('link', { name: 'Todas as tarefas' });
  await waitForHydration(onlyMine);
  await expect(card(page, theirs)).toBeVisible();

  // "Só as minhas" é link: cria entrada no histórico (no Laravel, o #[Url] trocava a URL sem
  // empilhar e o Voltar saía da tela).
  await onlyMine.click();
  await expect(page).toHaveURL(/mine=1/);
  await expect(card(page, theirs)).toHaveCount(0);

  await page.goBack();
  await expect(page).not.toHaveURL(/mine=1/);
  await expect(page).toHaveURL(new RegExp(`/painel/tarefas\\?cliente=${client.ulid}$`));
  await expect(all).toHaveAttribute('aria-current', 'page');
  await expect(card(page, theirs)).toBeVisible();
  await expect(card(page, mine)).toBeVisible();
  // O FocusAfterNavigation devolve o foco num requestAnimationFrame: a leitura espera por ele.
  await expect
    .poll(() => page.evaluate(() => document.activeElement === document.body))
    .toBe(false);

  await page.goForward();
  await expect(page).toHaveURL(/mine=1/);
  await expect(onlyMine).toHaveAttribute('aria-current', 'page');
  await expect(card(page, theirs)).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => document.activeElement === document.body))
    .toBe(false);
});
