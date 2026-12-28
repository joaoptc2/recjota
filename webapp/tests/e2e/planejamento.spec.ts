import type { Page, Route } from '@playwright/test';
import { ulid as newUlid } from 'ulid';
import { addDays, dayKey, isoWeekday } from '../../src/shared/rules/calendar';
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
  planningClient,
  suffix,
  withDatabase,
} from './planning-helpers';

/**
 * Campanhas, briefings e eventos do calendário (Fase B, passo C3; telas do
 * webapp — no Laravel essas tabelas não tinham tela) no celular (390 px) e no
 * desktop: criar e editar campanha, registrar briefing e mudar a situação,
 * criar um evento e vê-lo no calendário, editar e excluir; permissões por
 * papel (criador só vê; quem não alcança o cliente recebe 403); o menu sem
 * "em breve"; e nomes longos sem espaço que não alargam a tela.
 */

async function signIn(page: Page, email: string): Promise<void> {
  await login(page, email);
  await page.waitForURL(/\/painel$/);
}

async function campaignByName(name: string) {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{
      ulid: string;
      objective: string | null;
      starts_at: Date | null;
      ends_at: Date | null;
      color: string;
    }>('select ulid, objective, starts_at, ends_at, color from campaigns where name = $1', [name]);
    return rows[0] ?? null;
  });
}

async function briefByTitle(title: string) {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ ulid: string; status: string; body: string | null }>(
      'select ulid, status, body from briefs where title = $1',
      [title],
    );
    return rows[0] ?? null;
  });
}

async function eventByTitle(title: string) {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{
      ulid: string;
      starts_at: Date;
      ends_at: Date | null;
      all_day: boolean;
      deleted_at: Date | null;
    }>(
      'select ulid, starts_at, ends_at, all_day, deleted_at from calendar_events where title = $1',
      [title],
    );
    return rows[0] ?? null;
  });
}

/** O evento no dia: na grade larga (desktop) ou na lista do período (celular). */
function eventInDay(page: Page, ulid: string, dayKey: string) {
  return isMobile(page)
    ? page.locator(
        `[data-testid="calendar-narrow"] section[data-day="${dayKey}"] li[data-event="${ulid}"]`,
      )
    : page.locator(
        `[data-testid="calendar-wide"] li[data-day="${dayKey}"] li[data-event="${ulid}"]`,
      );
}

test('menu do painel com Calendário, Tarefas, Campanhas e Briefings, sem "em breve" (POSTS-284, TELAS-258)', async ({
  page,
}) => {
  await signIn(page, DEMO.gestor.email);
  let nav = page.getByRole('navigation', { name: 'Navegação principal' });
  if (isMobile(page)) {
    const open = page.getByRole('button', { name: 'Abrir menu' });
    await waitForHydration(open);
    await open.click();
    nav = page.getByRole('dialog').getByRole('navigation', { name: 'Menu' });
  }
  for (const [name, href] of [
    ['Calendário', '/painel/calendario'],
    ['Aprovações', '/painel/aprovacoes'],
    ['Biblioteca', '/painel/biblioteca'],
    ['Galerias', '/painel/galerias'],
    ['Tarefas', '/painel/tarefas'],
    ['Campanhas', '/painel/campanhas'],
    ['Briefings', '/painel/briefings'],
    ['Relatórios', '/painel/relatorios'],
  ] as const) {
    await expect(nav.getByRole('link', { name, exact: true })).toHaveAttribute('href', href);
  }
  await expect(page.getByText('em breve', { exact: false })).toHaveCount(0);
});

test('criar e editar uma campanha; ela leva ao calendário filtrado', async ({ page }) => {
  const tag = suffix();
  const client = await planningClient(`Planejamento e2e ${tag}`);
  const year = futureYear();
  const name = `Lançamento ${tag}`;
  await signIn(page, DEMO.gestor.email);
  await page.goto(`/painel/campanhas?cliente=${client.ulid}`);
  await expect(page.getByText('Nenhuma campanha ainda')).toBeVisible();
  await page.getByRole('link', { name: 'Nova campanha' }).first().click();
  await expect(page).toHaveURL(new RegExp(`/painel/campanhas/nova\\?cliente=${client.ulid}`));
  await expect(page.getByLabel('Cliente')).toHaveValue(client.ulid);
  const nameField = page.getByLabel('Nome');
  await waitForHydration(nameField);
  await nameField.fill(name);
  await page.getByLabel('Objetivo (opcional)').fill('Apresentar a linha nova');
  await page.getByLabel('Início (opcional)').fill(`${year}-06-01`);
  await page.getByLabel('Fim (opcional)').fill(`${year}-05-30`);
  await page.getByRole('button', { name: 'Criar campanha' }).click();
  // O fim antes do início é recusado no campo, com o que foi digitado de volta.
  await expect(
    page.getByText('O fim não pode ser antes do início.', { exact: false }),
  ).toBeVisible();
  await expect(page.getByLabel('Nome')).toHaveValue(name);
  // Os campos são recriados com o que foi enviado, e o foco vai ao campo recusado, lido com o
  // erro (TELAS-ERRO-DE-CAMPO-SEM-AVISO); o botão continua montado.
  await expect(page.getByLabel('Fim (opcional)')).toBeFocused();
  await expect(page.getByLabel('Fim (opcional)')).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('Fim (opcional)').fill(`${year}-06-30`);
  await page.getByRole('button', { name: 'Criar campanha' }).click();

  await expect(page).toHaveURL(new RegExp(`/painel/campanhas\\?cliente=${client.ulid}`));
  await expect(page.getByTestId('page-success')).toContainText('Campanha criada.');
  const item = page.locator('[data-testid="campaign-list"] li').filter({ hasText: name });
  await expect(item).toContainText('Programada');
  await expect(item).toContainText(`01/06/${year} a 30/06/${year} · Nenhum post ainda`);
  const saved = await campaignByName(name);
  expect(saved?.starts_at?.toISOString()).toBe(`${year}-06-01T03:00:00.000Z`);
  expect(saved?.ends_at?.toISOString()).toBe(`${year}-07-01T02:59:00.000Z`);
  expect(saved?.color).toBe('#6366F1');

  await item.getByRole('link', { name: /^Editar/ }).click();
  const renamed = `${name} (revisado)`;
  const editName = page.getByLabel('Nome');
  await waitForHydration(editName);
  await expect(editName).toHaveValue(name);
  await editName.fill(renamed);
  await page.getByRole('button', { name: 'Salvar campanha' }).click();
  await expect(page.getByTestId('page-success')).toContainText('Campanha salva.');
  await expect(page.locator('[data-testid="campaign-list"]')).toContainText(renamed);

  await page.getByRole('link', { name: 'Ver no calendário' }).click();
  await expect(page).toHaveURL(new RegExp(`campaignId=${saved?.ulid}`));
  await expect(page.getByLabel('Filtrar por campanha')).toHaveValue(saved?.ulid ?? '');
  await expectNoHorizontalOverflow(page);
});

test('registrar um briefing e mudar a situação', async ({ page }) => {
  const tag = suffix();
  const client = await planningClient(`Planejamento e2e ${tag}`);
  const title = `Campanha de inverno ${tag}`;
  await signIn(page, DEMO.gestor.email);
  await page.goto(`/painel/briefings?cliente=${client.ulid}`);
  await expect(page.getByText('Nenhum briefing aberto')).toBeVisible();
  await page.getByRole('link', { name: 'Novo briefing' }).first().click();
  const titleField = page.getByLabel('Título');
  await waitForHydration(titleField);
  await titleField.fill(title);
  await page
    .getByLabel('Briefing (opcional)')
    .fill('Objetivo: vender a linha de inverno.\nPúblico: 25 a 40 anos.');
  await page.getByRole('button', { name: 'Registrar briefing' }).click();

  await expect(page.getByTestId('page-success')).toContainText(
    'Briefing registrado como "Enviado".',
  );
  const item = page.locator('[data-testid="brief-list"] li').filter({ hasText: title });
  await expect(item).toContainText('Enviado');
  await expect(item).toContainText(`Enviado por ${DEMO.gestor.name} em`);
  await expect(item).toContainText('Público: 25 a 40 anos.');
  expect(await briefByTitle(title)).toMatchObject({ status: 'submitted' });

  const select = item.getByLabel(`Situação do briefing ${title}`);
  await waitForHydration(select);
  await select.selectOption('in_progress');
  // Mudar a lista não envia nada (WCAG 3.2.2): só o botão.
  expect((await briefByTitle(title))?.status).toBe('submitted');
  // Pelo teclado: o botão fica indisponível durante o envio sem largar o foco; o briefing
  // continua em "Abertos" e o foco continua nele.
  const change = item.getByRole('button', { name: /^(Mudar situação|Mudando…)$/ });
  await change.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('page-success')).toHaveText(`“${title}” agora está Em produção.`);
  await expect(item.locator('.badge')).toHaveText('Em produção');
  expect((await briefByTitle(title))?.status).toBe('in_progress');
  await expect(change).toHaveText('Mudar situação');
  await expect(change).toBeFocused();

  await item.getByLabel(`Situação do briefing ${title}`).selectOption('done');
  await change.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('page-success')).toHaveText(`“${title}” agora está Atendido.`);
  // Saiu de "Abertos" (com o botão que tinha o foco); aparece em "Atendidos". O foco vai
  // para o retorno no topo, não para o <body>.
  await expect(
    page.locator('[data-testid="brief-list"] li').filter({ hasText: title }),
  ).toHaveCount(0);
  await expect(page.getByTestId('page-feedback')).toBeFocused();
  expect(
    await page.evaluate(() => document.activeElement === document.body),
    'o foco não caiu no <body>',
  ).toBe(false);
  await page
    .getByRole('navigation', { name: 'Situação dos briefings' })
    .getByRole('link', { name: 'Atendidos' })
    .click();
  await expect(page).toHaveURL(/situacao=atendidos/);
  await expect(
    page.locator('[data-testid="brief-list"] li').filter({ hasText: title }),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test('criar um evento e vê-lo no calendário; editar e excluir', async ({ page }) => {
  const tag = suffix();
  const client = await planningClient(`Planejamento e2e ${tag}`);
  const year = futureYear();
  const title = `Reunião de pauta ${tag}`;
  await signIn(page, DEMO.gestor.email);
  await page.goto(`/painel/calendario?cliente=${client.ulid}&anchor=${year}-03-10`);
  await page.getByRole('link', { name: 'Novo evento' }).click();
  await expect(page).toHaveURL(/\/painel\/calendario\/eventos\/novo/);
  const titleField = page.getByLabel('Título');
  await waitForHydration(titleField);
  await titleField.fill(title);
  await page.getByLabel('Tipo').selectOption('meeting');
  await page.getByLabel('Dia').fill(`${year}-03-12`);
  await page.getByLabel('Começa às (opcional)').fill('14:00');
  await page.getByLabel('Termina às (opcional)').fill('13:00');
  await page.getByRole('button', { name: 'Criar evento' }).click();
  await expect(
    page.getByText('A hora de término precisa ser depois da hora de início.', { exact: false }),
  ).toBeVisible();
  await page.getByLabel('Termina às (opcional)').fill('15:30');
  await page.getByRole('button', { name: 'Criar evento' }).click();

  // Volta ao calendário no dia do evento, com o aviso; o evento aparece no dia 12.
  await expect(page).toHaveURL(
    new RegExp(`/painel/calendario\\?cliente=${client.ulid}&anchor=${year}-03-12`),
  );
  await expect(page.getByTestId('page-success')).toContainText('Evento criado.');
  const saved = await eventByTitle(title);
  expect(saved?.starts_at.toISOString()).toBe(`${year}-03-12T17:00:00.000Z`);
  expect(saved?.ends_at?.toISOString()).toBe(`${year}-03-12T18:30:00.000Z`);
  const chip = eventInDay(page, saved?.ulid ?? '', `${year}-03-12`);
  await expect(chip).toBeVisible();
  await expect(chip).toContainText(title.slice(0, 10));
  // O aviso sai do endereço depois de mostrado.
  await expect(page).not.toHaveURL(/aviso=/);

  await chip.getByRole('link').click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expect(page.getByTestId('event-when')).toHaveText(
    `12/03/${year}, 14:00–15:30 (horário de Brasília)`,
  );
  const editTitle = page.getByLabel('Título');
  await waitForHydration(editTitle);
  await page.getByLabel('Começa às (opcional)').fill('');
  await page.getByLabel('Termina às (opcional)').fill('');
  await page.getByRole('button', { name: 'Salvar evento' }).click();
  await expect(page.getByTestId('page-success')).toContainText('Evento salvo.');
  expect((await eventByTitle(title))?.all_day).toBe(true);
  await expect(eventInDay(page, saved?.ulid ?? '', `${year}-03-12`)).toBeVisible();

  await eventInDay(page, saved?.ulid ?? '', `${year}-03-12`)
    .getByRole('link')
    .click();
  const remove = page.getByRole('button', { name: 'Excluir evento' });
  await waitForHydration(remove);
  await remove.click();
  const dialog = page.getByRole('dialog', { name: /^Excluir o evento/ });
  await dialog.getByRole('button', { name: 'Excluir evento' }).click();
  await expect(page.getByTestId('page-success')).toContainText('Evento excluído do calendário.');
  await expect(page.locator(`li[data-event="${saved?.ulid}"]`)).toHaveCount(0);
  expect((await eventByTitle(title))?.deleted_at).not.toBeNull();
});

test('permissões por papel: o criador vê sem criar; quem não alcança o cliente recebe 403', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Planejamento e2e ${tag}`);
  const year = futureYear();
  const ids = await withDatabase(async (db) => {
    const campaign = await db.query<{ ulid: string }>(
      `insert into campaigns (ulid, client_id, name, color) values ($1, $2, $3, '#6366F1') returning ulid`,
      [newUlid(), client.id, `Campanha ${tag}`],
    );
    const event = await db.query<{ ulid: string }>(
      `insert into calendar_events (ulid, client_id, title, type, starts_at, all_day)
       values ($1, $2, $3, 'deadline', $4, true) returning ulid`,
      [newUlid(), client.id, `Prazo ${tag}`, `${year}-04-10T03:00:00Z`],
    );
    await db.query(
      `insert into briefs (ulid, client_id, title, status, submitted_at)
       values ($1, $2, $3, 'submitted', now())`,
      [newUlid(), client.id, `Briefing ${tag}`],
    );
    return { campaign: campaign.rows[0]?.ulid ?? '', event: event.rows[0]?.ulid ?? '' };
  });

  await signIn(page, DEMO.criador.email);
  await page.goto(`/painel/campanhas?cliente=${client.ulid}`);
  await expect(page.getByText(`Campanha ${tag}`)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Nova campanha' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^Editar/ })).toHaveCount(0);
  expect((await page.goto(`/painel/campanhas/${ids.campaign}/editar`))?.status()).toBe(403);
  expect((await page.goto('/painel/campanhas/nova'))?.status()).toBe(403);

  await page.goto(`/painel/briefings?cliente=${client.ulid}`);
  await expect(page.getByText(`Briefing ${tag}`)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Novo briefing' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Mudar situação' })).toHaveCount(0);

  await page.goto(`/painel/calendario?cliente=${client.ulid}&anchor=${year}-04-10&view=lista`);
  await expect(page.locator(`li[data-event="${ids.event}"]`).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Novo evento' })).toHaveCount(0);
  await page.goto(`/painel/calendario/eventos/${ids.event}`);
  await expect(
    page.getByText('Seu papel vê os eventos do calendário, mas não os cria nem muda'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Salvar evento' })).toHaveCount(0);
  expect((await page.goto('/painel/calendario/eventos/novo'))?.status()).toBe(403);

  // Quem não alcança o cliente: 403 por ULID (não 404), em todas as telas de registro.
  await page.context().clearCookies();
  await signIn(page, E2E_USERS.noClient.email);
  for (const path of [
    `/painel/calendario/eventos/${ids.event}`,
    `/painel/campanhas/${ids.campaign}/editar`,
  ]) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(403);
    await expect(page.getByText('Você não tem acesso', { exact: false }).first()).toBeVisible();
  }
});

test('nomes longos sem espaço não alargam a tela (campanha, briefing e evento)', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Zz_${tag}_${'p'.repeat(240)}`);
  const year = futureYear();
  const long = (prefix: string) => `${prefix}_${tag}_${'w'.repeat(240)}`;
  // O primeiro domingo de março do ano sorteado: a coluna da borda direita da grade do mês.
  const firstOfMarch = { year, month: 3, day: 1 };
  const sunday = dayKey(addDays(firstOfMarch, (7 - isoWeekday(firstOfMarch)) % 7));
  const eventUlid = await withDatabase(async (db) => {
    await db.query(
      `insert into campaigns (ulid, client_id, name, objective, color)
       values ($1, $2, $3, $4, '#6366F1')`,
      [newUlid(), client.id, long('Campanha'), long('Objetivo')],
    );
    await db.query(
      `insert into briefs (ulid, client_id, title, body, status, submitted_at)
       values ($1, $2, $3, $4, 'submitted', now())`,
      [newUlid(), client.id, long('Briefing'), long('Texto')],
    );
    const { rows } = await db.query<{ ulid: string }>(
      `insert into calendar_events (ulid, client_id, title, type, starts_at, location, description)
       values ($1, $2, $3, 'meeting', $4, $5, $6) returning ulid`,
      [
        newUlid(),
        client.id,
        long('Evento'),
        // 14:00 em São Paulo, no domingo.
        `${sunday}T17:00:00Z`,
        long('Local'),
        long('Descricao'),
      ],
    );
    return rows[0]?.ulid ?? '';
  });
  await signIn(page, DEMO.gestor.email);
  for (const path of [
    `/painel/campanhas?cliente=${client.ulid}`,
    `/painel/campanhas`,
    `/painel/briefings?cliente=${client.ulid}`,
    `/painel/calendario?cliente=${client.ulid}&anchor=${sunday}`,
    `/painel/calendario?cliente=${client.ulid}&anchor=${sunday}&view=semana`,
    `/painel/calendario?cliente=${client.ulid}&anchor=${sunday}&view=lista`,
    `/painel/calendario/eventos/${eventUlid}`,
    `/painel/campanhas/nova?cliente=${client.ulid}`,
    `/painel/briefings/novo?cliente=${client.ulid}`,
    `/painel/calendario/eventos/novo?cliente=${client.ulid}`,
  ]) {
    await page.goto(path);
    await expect(page.locator('main')).toBeVisible();
    if (path.startsWith('/painel/calendario?')) {
      // O evento de nome longo está na tela (no domingo), não só na página.
      // (no celular a grade larga fica escondida: o da grade compacta + lista é o visível).
      await expect(page.locator(`li[data-event="${eventUlid}"]:visible`).first()).toBeVisible();
    }
    await expectNoHorizontalOverflow(page);
  }
  await expect(page.getByLabel('Cliente')).toHaveValue(client.ulid);
});

/** Server Action que não chega ao servidor (a rede caiu no meio). */
const offline = (route: Route) =>
  route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue();

async function insertEvent(clientId: number, title: string, startsAt: string): Promise<string> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ ulid: string }>(
      `insert into calendar_events (ulid, client_id, title, type, starts_at, all_day)
       values ($1, $2, $3, 'meeting', $4, true) returning ulid`,
      [newUlid(), clientId, title, startsAt],
    );
    return rows[0]?.ulid ?? '';
  });
}

test.describe('campanha e evento sem conexão', () => {
  // Sem o service worker: o `page.route` que derruba a Server Action não pode ser contornado por
  // ele; o teste confere com `expectNoServiceWorker`.
  test.use({ serviceWorkers: 'block' });

  test('sem conexão: "Criar campanha" e "Excluir evento" mostram o aviso junto do botão, com o que foi preenchido e o foco; com a rede de volta, o aviso que chega pela URL recebe o foco (B-19, B-22)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tag = suffix();
    const client = await planningClient(`Sem conexão planejamento e2e ${tag}`);
    const year = futureYear();
    const name = `Campanha sem rede ${tag}`;
    await signIn(page, DEMO.gestor.email);
    await page.goto(`/painel/campanhas/nova?cliente=${client.ulid}`);
    const nameField = page.getByLabel('Nome');
    await waitForHydration(nameField);
    await nameField.fill(name);
    await page.getByLabel('Objetivo (opcional)').fill('Objetivo digitado sem rede');
    await page.getByLabel('Início (opcional)').fill(`${year}-06-01`);

    await expectNoServiceWorker(page);
    await page.route((url) => url.pathname === '/painel/campanhas/nova', offline);
    const create = page.getByRole('button', { name: 'Criar campanha' });
    await create.click();
    const lost = page.getByTestId('action-connection-lost');
    await expect(lost).toContainText(
      'Sem conexão com o servidor: não deu para confirmar se o cadastro foi feito. O que você preencheu continua aqui.',
    );
    await expect(lost).toBeFocused();
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await expect(page.getByLabel('Nome')).toHaveValue(name);
    await expect(page.getByLabel('Objetivo (opcional)')).toHaveValue('Objetivo digitado sem rede');
    await expect(page.getByLabel('Início (opcional)')).toHaveValue(`${year}-06-01`);
    await expect(page.getByLabel('Cliente')).toHaveValue(client.ulid);
    await expectNoHorizontalOverflow(page);
    expect(await campaignByName(name)).toBeNull();
    await page.unrouteAll({ behavior: 'wait' });

    // Com a rede de volta, pelo teclado: a lista chega com o aviso, que recebe o foco.
    await create.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/painel/campanhas\\?cliente=${client.ulid}`));
    await expect(page.getByTestId('page-success')).toContainText('Campanha criada.');
    await expect(page.getByTestId('page-feedback')).toBeFocused();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
    expect(await campaignByName(name)).not.toBeNull();

    // "Excluir evento" sem conexão: o diálogo continua aberto com o aviso, que recebe o foco.
    const title = `Evento sem rede ${tag}`;
    const eventUlid = await insertEvent(client.id, title, `${year}-03-12T03:00:00Z`);
    const eventPath = `/painel/calendario/eventos/${eventUlid}`;
    await page.goto(eventPath);
    const remove = page.getByRole('button', { name: 'Excluir evento' });
    await waitForHydration(remove);
    await remove.click();
    const dialog = page.getByRole('dialog', { name: /^Excluir o evento/ });
    await page.route((url) => url.pathname === eventPath, offline);
    await dialog.getByRole('button', { name: 'Excluir evento' }).click();
    const dialogLost = dialog.getByTestId('action-connection-lost');
    await expect(dialogLost).toContainText(
      'Sem conexão com o servidor: não deu para confirmar se o evento foi excluído.',
    );
    await expect(dialogLost).toBeFocused();
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    expect((await eventByTitle(title))?.deleted_at).toBeNull();
    await page.unrouteAll({ behavior: 'wait' });

    const confirm = dialog.getByRole('button', { name: 'Excluir evento' });
    await confirm.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('page-success')).toContainText('Evento excluído do calendário.');
    await expect(page.getByTestId('page-feedback')).toBeFocused();
    expect((await eventByTitle(title))?.deleted_at).not.toBeNull();
  });
});

test('o aviso que chega pela URL (salvar campanha, registrar briefing, criar e salvar evento) recebe o foco, em vez de o foco cair no <body> (B-22)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Foco do aviso e2e ${tag}`);
  const year = futureYear();
  const campaignUlid = await withDatabase(async (db) => {
    const { rows } = await db.query<{ ulid: string }>(
      `insert into campaigns (ulid, client_id, name, color) values ($1, $2, $3, '#6366F1') returning ulid`,
      [newUlid(), client.id, `Campanha ${tag}`],
    );
    return rows[0]?.ulid ?? '';
  });
  const feedback = page.getByTestId('page-feedback');
  const focusIsLost = () => page.evaluate(() => document.activeElement === document.body);
  await signIn(page, DEMO.gestor.email);

  // Salvar campanha (volta para a lista com o aviso).
  await page.goto(`/painel/campanhas/${campaignUlid}/editar`);
  const campaignName = page.getByLabel('Nome');
  await waitForHydration(campaignName);
  await campaignName.fill(`Campanha revisada ${tag}`);
  const saveCampaign = page.getByRole('button', { name: 'Salvar campanha' });
  await saveCampaign.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('page-success')).toContainText('Campanha salva.');
  await expect(feedback).toBeFocused();
  expect(await focusIsLost()).toBe(false);

  // Registrar briefing.
  await page.goto(`/painel/briefings/novo?cliente=${client.ulid}`);
  const briefTitle = page.getByLabel('Título');
  await waitForHydration(briefTitle);
  await briefTitle.fill(`Briefing ${tag}`);
  const register = page.getByRole('button', { name: 'Registrar briefing' });
  await register.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('page-success')).toContainText(
    'Briefing registrado como "Enviado".',
  );
  await expect(feedback).toBeFocused();
  expect(await focusIsLost()).toBe(false);

  // Criar evento (volta ao calendário no dia do evento).
  const title = `Evento do foco ${tag}`;
  await page.goto(`/painel/calendario?cliente=${client.ulid}&anchor=${year}-03-10`);
  await page.getByRole('link', { name: 'Novo evento' }).click();
  await expect(page).toHaveURL(/\/painel\/calendario\/eventos\/novo/);
  const eventTitle = page.getByLabel('Título');
  await waitForHydration(eventTitle);
  await eventTitle.fill(title);
  await page.getByLabel('Dia').fill(`${year}-03-12`);
  const createEvent = page.getByRole('button', { name: 'Criar evento' });
  await createEvent.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('page-success')).toContainText('Evento criado.');
  await expect(feedback).toBeFocused();
  expect(await focusIsLost()).toBe(false);

  // Salvar evento.
  const saved = await eventByTitle(title);
  await page.goto(`/painel/calendario/eventos/${saved?.ulid}`);
  const editTitle = page.getByLabel('Título');
  await waitForHydration(editTitle);
  await editTitle.fill(`${title} (revisado)`);
  const saveEvent = page.getByRole('button', { name: 'Salvar evento' });
  await saveEvent.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('page-success')).toContainText('Evento salvo.');
  await expect(feedback).toBeFocused();
  expect(await focusIsLost()).toBe(false);
});
