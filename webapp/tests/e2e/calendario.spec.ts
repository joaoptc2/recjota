import { randomBytes, randomInt } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import pg from 'pg';
import sharp from 'sharp';
import { ulid as newUlid } from 'ulid';
import {
  type CivilDate,
  isoWeekday,
  listDayHeading,
  periodLabel,
  todayIn,
} from '../../src/shared/rules/calendar';
import { DEMO, expect, isMobile, login, test, waitForHydration } from './fixtures';
import { E2E_DATABASE_URL, E2E_STORAGE_PATH } from './run-env';

/**
 * Calendário editorial (Fase B, passo C2) no celular (390 px) e no desktop:
 * navegar entre visões e períodos, filtrar, arrastar um post para outro dia
 * (mouse no desktop, toque no celular) e conferir a data nova, reagendar pelo
 * teclado (menu "Reagendar"), a recusa do post publicado como erro, estados
 * vazios, miniaturas pela rota autenticada e nomes longos sem espaço que não
 * alargam a tela.
 *
 * Cada teste prepara os próprios posts direto no banco do e2e, num **cliente
 * próprio** (vinculado ao gestor) e num **ano sorteado** bem no futuro (o mês
 * só tem os posts do teste, e os dois projetos rodam ao mesmo tempo sem se
 * ver), com legendas de sufixo aleatório. Nada depende da data do dia: "Hoje" é conferido contra a data
 * calculada na hora.
 */

const SAO_PAULO = 'America/Sao_Paulo';

/** Ano dos testes com posts (os vazios usam 9000–9998, sem colisão). */
function postYear(): number {
  return randomInt(2200, 9000);
}

function suffix(): string {
  return randomBytes(3).toString('hex');
}

async function withDatabase<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/**
 * Cliente próprio do teste, vinculado ao gestor do seed: os posts do
 * calendário (em anos bem no futuro) não entram nos "Últimos posts" do Acme
 * Café, que outros specs conferem (o mais recente primeiro). O nome começa
 * depois de "Acme" e "Bonsai": o cliente padrão das outras telas não muda.
 */
async function calendarClient(): Promise<{ id: number; ulid: string; name: string }> {
  const name = `Calendário e2e ${suffix()}`;
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string; ulid: string }>(
      `insert into clients (ulid, name, timezone, status) values ($1, $2, $3, 'active')
       returning id, ulid`,
      [newUlid(), name, SAO_PAULO],
    );
    const client = { id: Number(rows[0]?.id), ulid: String(rows[0]?.ulid), name };
    await db.query(
      `insert into client_user (client_id, user_id, role)
       select $1, id, 'gestor' from users where email = $2`,
      [client.id, DEMO.gestor.email],
    );
    return client;
  });
}

interface PostSeed {
  clientId: number;
  caption: string;
  scheduledAt: string;
  status?: string;
  approvalStatus?: string;
  type?: string;
  publishedAt?: string | null;
  socialAccountId?: number | null;
}

async function insertPost(seed: PostSeed): Promise<{ id: number; ulid: string }> {
  const ulid = newUlid();
  const id = await withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into posts (ulid, client_id, type, caption, scheduled_at, published_at, status,
         approval_status, current_version, social_account_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 1, $9) returning id`,
      [
        ulid,
        seed.clientId,
        seed.type ?? 'feed_image',
        seed.caption,
        seed.scheduledAt,
        seed.publishedAt ?? null,
        seed.status ?? 'draft',
        seed.approvalStatus ?? 'pending',
        seed.socialAccountId ?? null,
      ],
    );
    return Number(rows[0]?.id);
  });
  return { id, ulid };
}

/** Mídia com miniatura de verdade no disco do e2e (a rota autenticada a entrega). */
async function attachThumbnail(clientId: number, postId: number): Promise<string> {
  const ulid = newUlid();
  const relative = `clients/${clientId}/derivados/${ulid}-thumb.webp`;
  const file = join(E2E_STORAGE_PATH, relative);
  await mkdir(dirname(file), { recursive: true });
  const seed = randomInt(0, 2 ** 24);
  await writeFile(
    file,
    await sharp({
      create: {
        width: 320,
        height: 320,
        channels: 3,
        background: { r: seed & 0xff, g: (seed >> 8) & 0xff, b: (seed >> 16) & 0xff },
      },
    })
      .webp()
      .toBuffer(),
  );
  await withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into media_assets (ulid, client_id, source, filename, mime_type, size_bytes, width,
         height, checksum, local_thumb_path, processing_status)
       values ($1, $2, 'upload', $3, 'image/jpeg', 1000, 1080, 1350, $4, $5, 'ready') returning id`,
      [ulid, clientId, `capa-${ulid}.jpg`, randomBytes(32).toString('hex'), relative],
    );
    await db.query(
      'insert into post_media (post_id, media_asset_id, position) values ($1, $2, 0)',
      [postId, Number(rows[0]?.id)],
    );
  });
  return ulid;
}

async function savedPost(ulid: string): Promise<{ scheduledAt: Date; version: number }> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ scheduled_at: Date; current_version: number }>(
      'select scheduled_at, current_version from posts where ulid = $1',
      [ulid],
    );
    const row = rows[0];
    if (row === undefined) {
      throw new Error('post sumiu');
    }
    return { scheduledAt: row.scheduled_at, version: row.current_version };
  });
}

function calendarUrl(params: Record<string, string>): string {
  return `/painel/calendario?${new URLSearchParams(params).toString()}`;
}

async function signIn(page: Page, email: string): Promise<void> {
  await login(page, email);
  await page.waitForURL(/\/painel$/);
}

/** Onde ficam o Mês e a Semana na tela: a grade larga no desktop, a compacta + lista no celular. */
function board(page: Page): Locator {
  return page.getByTestId(isMobile(page) ? 'calendar-narrow' : 'calendar-wide');
}

/** A página não ganhou rolagem lateral. */
async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBe(0);
}

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error('elemento sem caixa na tela');
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Arrastar com o mouse (desktop): pressiona o puxador, anda em passos, solta no dia. */
async function mouseDrag(page: Page, from: Locator, to: Locator): Promise<void> {
  await from.scrollIntoViewIfNeeded();
  const start = await center(from);
  const end = await center(to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 8, start.y + 8, { steps: 4 });
  await page.mouse.move(end.x, end.y, { steps: 16 });
  await page.mouse.up();
}

/** Arrastar com o dedo (celular): toques de verdade pelo protocolo do Chromium. */
async function touchDrag(page: Page, from: Locator, to: Locator): Promise<void> {
  const start = await center(from);
  const end = await center(to);
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    const steps = 16;
    for (let i = 1; i <= steps; i++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          {
            x: start.x + ((end.x - start.x) * i) / steps,
            y: start.y + ((end.y - start.y) * i) / steps,
          },
        ],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await cdp.detach();
  }
}

/**
 * Leva o puxador do post até o dia: no desktop, para a célula da grade larga;
 * no celular, para o dia da grade compacta, com o post na lista logo abaixo
 * (os dois à vista, acima da barra inferior).
 */
async function dragPostToDay(page: Page, postUlid: string, dayKey: string): Promise<void> {
  const scope = board(page);
  const handle = scope.locator(`[data-move-handle="${postUlid}"]`);
  await waitForHydration(handle);
  if (isMobile(page)) {
    await page.getByTestId('calendar-compact').evaluate((element) => {
      window.scrollTo(0, element.getBoundingClientRect().top + window.scrollY - 8);
    });
    const target = scope.locator(`[data-testid="calendar-compact"] li[data-day="${dayKey}"]`);
    await touchDrag(page, handle, target);
  } else {
    await mouseDrag(page, handle, scope.locator(`li[data-day="${dayKey}"]`));
  }
}

/** O post está no dia (na grade larga, ou na lista do período no celular). */
function postInDay(page: Page, postUlid: string, dayKey: string): Locator {
  const scope = board(page);
  return isMobile(page)
    ? scope.locator(`section[data-day="${dayKey}"] li[data-post="${postUlid}"]`)
    : scope.locator(`li[data-day="${dayKey}"] li[data-post="${postUlid}"]`);
}

const dmy = (year: number, month: number, day: number) =>
  `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;

test('navegar entre visões e períodos: setas, "Hoje", Mês, Semana, Lista e Grade', async ({
  page,
}) => {
  const year = postYear();
  const acme = await calendarClient();
  const caption = `Navegar ${suffix()}`;
  const post = await insertPost({
    clientId: acme.id,
    caption,
    scheduledAt: `${year}-03-10T21:00:00Z`,
  });
  await signIn(page, DEMO.gestor.email);
  await page.goto(calendarUrl({ cliente: acme.ulid, anchor: `${year}-03-10` }));

  const label = page.getByTestId('period-label');
  await expect(label).toHaveText(`Março de ${year}`);
  const views = page.getByRole('navigation', { name: 'Visões do calendário' });
  // As quatro visões aparecem também no celular, e a ativa é marcada (TELAS-227).
  for (const name of ['Mês', 'Semana', 'Lista', 'Grade']) {
    await expect(views.getByRole('link', { name, exact: true })).toBeVisible();
  }
  await expect(views.getByRole('link', { name: 'Mês' })).toHaveAttribute('aria-current', 'page');
  await expect(postInDay(page, post.ulid, `${year}-03-10`)).toBeVisible();

  await page.getByRole('link', { name: 'Próximo período' }).click();
  await expect(label).toHaveText(`Abril de ${year}`);
  await expect(page).toHaveURL(new RegExp(`anchor=${year}-04-10`));
  await expect(board(page).locator(`[data-post="${post.ulid}"]`)).toHaveCount(0);
  await page.getByRole('link', { name: 'Período anterior' }).click();
  await expect(label).toHaveText(`Março de ${year}`);

  await views.getByRole('link', { name: 'Semana' }).click();
  const anchor: CivilDate = { year, month: 3, day: 10 };
  await expect(label).toHaveText(periodLabel('semana', anchor));
  await expect(page).toHaveURL(/view=semana/);
  await expect(views.getByRole('link', { name: 'Semana' })).toHaveAttribute('aria-current', 'page');
  await expect(postInDay(page, post.ulid, `${year}-03-10`)).toBeVisible();
  await page.getByRole('link', { name: 'Próximo período' }).click();
  await expect(label).toHaveText(periodLabel('semana', { year, month: 3, day: 17 }));

  await views.getByRole('link', { name: 'Lista' }).click();
  await expect(label).toHaveText(`Março de ${year}`);
  const list = page.getByTestId('calendar-list');
  await expect(list.getByRole('heading', { name: listDayHeading(anchor) })).toBeVisible();
  await expect(list.getByRole('link', { name: new RegExp(caption) })).toBeVisible();
  await expect(list.getByText('18:00 · Imagem no feed · conta a definir')).toBeVisible();

  await views.getByRole('link', { name: 'Grade' }).click();
  await expect(label).toHaveText(periodLabel('grade', { year, month: 3, day: 17 }));
  await expect(page.getByText('Nada publicado ainda')).toBeVisible();

  // "Hoje" volta à data de hoje no fuso do cliente (calculada agora, não fixa).
  const before = periodLabel('grade', todayIn(SAO_PAULO, new Date()));
  await page.getByRole('link', { name: 'Hoje' }).click();
  await expect(page).not.toHaveURL(/anchor=/);
  const after = periodLabel('grade', todayIn(SAO_PAULO, new Date()));
  await expect(label).toHaveText(
    new Set([before, after]).size === 1 ? before : new RegExp(`${before}|${after}`),
  );
  await expectNoHorizontalOverflow(page);
});

test('filtrar por status e por tipo, e limpar os filtros', async ({ page }) => {
  const year = postYear();
  const acme = await calendarClient();
  const tag = suffix();
  const draft = await insertPost({
    clientId: acme.id,
    caption: `Rascunho ${tag}`,
    scheduledAt: `${year}-05-10T15:00:00Z`,
  });
  const published = await insertPost({
    clientId: acme.id,
    caption: `Publicado ${tag}`,
    scheduledAt: `${year}-05-12T15:00:00Z`,
    publishedAt: `${year}-05-12T15:00:00Z`,
    status: 'published',
    approvalStatus: 'approved',
  });
  const reel = await insertPost({
    clientId: acme.id,
    caption: `Reel ${tag}`,
    scheduledAt: `${year}-05-14T15:00:00Z`,
    type: 'reel',
  });
  await signIn(page, DEMO.gestor.email);
  await page.goto(calendarUrl({ cliente: acme.ulid, anchor: `${year}-05-01`, view: 'lista' }));
  const list = page.getByTestId('calendar-list');
  for (const post of [draft, published, reel]) {
    await expect(list.locator(`[data-post="${post.ulid}"]`)).toBeVisible();
  }

  await page.getByLabel('Filtrar por status').selectOption('published');
  await page.getByRole('button', { name: 'Filtrar' }).click();
  await expect(page).toHaveURL(/status=published/);
  await expect(page).toHaveURL(/view=lista/);
  await expect(list.locator(`[data-post="${published.ulid}"]`)).toBeVisible();
  await expect(list.locator(`[data-post="${draft.ulid}"]`)).toHaveCount(0);
  await expect(list.locator(`[data-post="${reel.ulid}"]`)).toHaveCount(0);

  await page.getByRole('link', { name: 'Limpar filtros' }).click();
  await expect(page).not.toHaveURL(/status=/);
  await expect(list.locator(`[data-post="${draft.ulid}"]`)).toBeVisible();

  await page.getByLabel('Filtrar por tipo').selectOption('reel');
  await page.getByRole('button', { name: 'Filtrar' }).click();
  await expect(list.locator(`[data-post="${reel.ulid}"]`)).toBeVisible();
  await expect(list.locator('[data-post]')).toHaveCount(1);
  // Trocar de visão mantém o filtro.
  await page
    .getByRole('navigation', { name: 'Visões do calendário' })
    .getByRole('link', { name: 'Mês' })
    .click();
  await expect(page).toHaveURL(/type=reel/);
  await expect(board(page).locator('[data-post]')).toHaveCount(1);
  await expect(board(page).locator(`[data-post="${reel.ulid}"]`)).toBeVisible();
});

test('arrastar um post para outro dia: a data muda e a hora fica no fuso do cliente; o publicado é recusado como erro', async ({
  page,
}) => {
  const year = postYear();
  const acme = await calendarClient();
  const caption = `Arrastar ${suffix()}`;
  const post = await insertPost({
    clientId: acme.id,
    caption,
    scheduledAt: `${year}-03-10T21:00:00Z`,
  });
  const late = await insertPost({
    clientId: acme.id,
    caption: `Vai publicar ${suffix()}`,
    scheduledAt: `${year}-03-11T21:00:00Z`,
  });
  await signIn(page, DEMO.gestor.email);
  await page.goto(calendarUrl({ cliente: acme.ulid, anchor: `${year}-03-10` }));

  await dragPostToDay(page, post.ulid, `${year}-03-17`);
  await expect(page.getByTestId('calendar-success')).toHaveText(
    `“${caption}” foi para ${dmy(year, 3, 17)} 18:00.`,
  );
  await expect(postInDay(page, post.ulid, `${year}-03-17`)).toBeVisible();
  await expect(board(page).locator(`[data-post="${post.ulid}"]`)).toHaveCount(1);
  const saved = await savedPost(post.ulid);
  expect(saved.scheduledAt.toISOString()).toBe(`${year}-03-17T21:00:00.000Z`);
  expect(saved.version).toBe(2);

  // Publicado por fora com a tela aberta: soltar é recusado, em vermelho, e a data fica.
  await withDatabase((db) =>
    db.query(
      "update posts set status = 'published', approval_status = 'approved', approved_version = 1, published_at = scheduled_at where ulid = $1",
      [late.ulid],
    ),
  );
  await dragPostToDay(page, late.ulid, `${year}-03-18`);
  await expect(page.getByTestId('calendar-error')).toHaveText(
    'Um post publicado não pode ser reagendado.',
  );
  await expect(page.getByTestId('calendar-success')).toHaveCount(0);
  // A tela relida mostra o post onde estava, já sem o puxador.
  await expect(postInDay(page, late.ulid, `${year}-03-11`)).toBeVisible();
  await expect(board(page).locator(`[data-move-handle="${late.ulid}"]`)).toHaveCount(0);
  expect((await savedPost(late.ulid)).scheduledAt.toISOString()).toBe(
    `${year}-03-11T21:00:00.000Z`,
  );

  // A página do post mostra a data nova, local e UTC.
  await page.goto(`/painel/posts/${post.ulid}`);
  await expect(
    page.getByText(
      `${dmy(year, 3, 17)} 18:00 (horário de Brasília) — ${dmy(year, 3, 17)} 21:00 UTC`,
    ),
  ).toBeVisible();
  await expect(
    page.getByText(`Reagendado de ${dmy(year, 3, 10)} 18:00 para ${dmy(year, 3, 17)} 18:00`),
  ).toBeVisible();
});

test('teclado: o puxador abre o menu "Reagendar", o dia inválido é explicado e o válido move o post', async ({
  page,
}) => {
  const year = postYear();
  const acme = await calendarClient();
  const caption = `Teclado ${suffix()}`;
  const post = await insertPost({
    clientId: acme.id,
    caption,
    scheduledAt: `${year}-03-10T21:00:00Z`,
  });
  await signIn(page, DEMO.gestor.email);
  await page.goto(calendarUrl({ cliente: acme.ulid, anchor: `${year}-03-10`, view: 'semana' }));

  const handle = board(page).locator(`[data-move-handle="${post.ulid}"]`);
  await waitForHydration(handle);
  await expect(handle).toHaveAccessibleName(`Reagendar “${caption}” (${dmy(year, 3, 10)} 18:00)`);
  await handle.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Reagendar post' });
  await expect(dialog).toBeVisible();
  const field = dialog.getByLabel('Novo dia');
  await expect(field).toHaveValue(`${year}-03-10`);
  await expect(dialog.getByText('O horário continua 18:00 (horário de Brasília).')).toBeVisible();

  await field.fill('');
  await page.keyboard.press('Enter');
  await expect(
    dialog.getByText('Escolha um dia válido (de 1900 a 9998) e tente de novo.'),
  ).toBeVisible();
  await expect(field).toHaveAttribute('aria-invalid', 'true');

  await field.fill(`${year}-04-20`);
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('calendar-success')).toHaveText(
    `“${caption}” foi para ${dmy(year, 4, 20)} 18:00.`,
  );
  // O post saiu da semana: o foco vai para o retorno, não cai no <body>.
  await expect(page.getByTestId('calendar-feedback')).toBeFocused();
  await expect(board(page).locator(`[data-post="${post.ulid}"]`)).toHaveCount(0);
  expect((await savedPost(post.ulid)).scheduledAt.toISOString()).toBe(
    `${year}-04-20T21:00:00.000Z`,
  );
  // "Fechar aviso" tira o retorno.
  await page.getByRole('button', { name: 'Fechar aviso' }).click();
  await expect(page.getByTestId('calendar-success')).toHaveCount(0);

  // Esc fecha o menu sem mudar nada.
  await page.goto(calendarUrl({ cliente: acme.ulid, anchor: `${year}-04-20`, view: 'lista' }));
  const listHandle = page.getByTestId('calendar-list').locator(`[data-move-handle="${post.ulid}"]`);
  await waitForHydration(listHandle);
  await listHandle.focus();
  await page.keyboard.press('Space');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(listHandle).toBeFocused();
  expect((await savedPost(post.ulid)).version).toBe(2);
});

test('estados vazios dizem o próximo passo (Mês, Lista, Grade e com filtro)', async ({ page }) => {
  const year = randomInt(9000, 9998);
  const acme = await calendarClient();
  await signIn(page, DEMO.gestor.email);
  await page.goto(calendarUrl({ cliente: acme.ulid, anchor: `${year}-06-15` }));
  const scope = board(page);
  await expect(scope.getByText('Nenhum post neste período')).toBeVisible();
  await expect(
    scope.getByText(
      'Use as setas para navegar, ou crie um post para o calendário começar a encher.',
    ),
  ).toBeVisible();
  await expect(scope.getByRole('link', { name: 'Novo post' })).toHaveAttribute(
    'href',
    `/painel/posts/novo?cliente=${acme.ulid}`,
  );

  await page.goto(calendarUrl({ cliente: acme.ulid, anchor: `${year}-06-15`, view: 'lista' }));
  await expect(
    page.getByTestId('calendar-list').getByText('Nenhum post neste período'),
  ).toBeVisible();

  await page.goto(calendarUrl({ cliente: acme.ulid, anchor: `${year}-06-15`, view: 'grade' }));
  await expect(page.getByText('Nada publicado ainda')).toBeVisible();

  await page.goto(
    calendarUrl({ cliente: acme.ulid, anchor: `${year}-06-15`, view: 'lista', status: 'failed' }),
  );
  await expect(page.getByText('Nenhum post com estes filtros neste período')).toBeVisible();
  await page.getByTestId('calendar-list').getByRole('link', { name: 'Limpar filtros' }).click();
  await expect(page).not.toHaveURL(/status=/);
  await expectNoHorizontalOverflow(page);
});

test('miniatura da mídia nos cartões (rota autenticada) e nome longo sem espaço que não alarga a tela', async ({
  page,
}) => {
  const year = postYear();
  const tag = suffix();
  const longName = `Zz_Cliente_${tag}_`.padEnd(180, 'x');
  const longWord = `Legenda_${tag}_`.padEnd(180, 'y');
  const client = await withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string; ulid: string }>(
      `insert into clients (ulid, name, timezone, status) values ($1, $2, 'America/Sao_Paulo', 'active')
       returning id, ulid`,
      [newUlid(), longName],
    );
    return { id: Number(rows[0]?.id), ulid: String(rows[0]?.ulid) };
  });
  const accountId = await withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into social_accounts (ulid, client_id, platform, external_id, display_name,
         account_type, connection_status)
       values ($1, $2, 'instagram', $3, $4, 'business', 'connected') returning id`,
      [newUlid(), client.id, `1784${randomInt(1e9, 9e9)}`, `Conta_${tag}_`.padEnd(120, 'z')],
    );
    return Number(rows[0]?.id);
  });
  // No domingo (a última coluna da grade, junto da borda direita): o texto só para o
  // leitor de tela dentro do chip cortado ficava fora da tela e alargava a página.
  const sunday = [8, 9, 10, 11, 12, 13, 14].find(
    (day) => isoWeekday({ year, month: 3, day }) === 7,
  );
  const sundayKey = `${year}-03-${String(sunday).padStart(2, '0')}`;
  const post = await insertPost({
    clientId: client.id,
    caption: longWord,
    scheduledAt: `${sundayKey}T21:00:00Z`,
    socialAccountId: accountId,
  });
  const media = await attachThumbnail(client.id, post.id);
  const published = await insertPost({
    clientId: client.id,
    caption: longWord,
    scheduledAt: `${year}-03-12T21:00:00Z`,
    publishedAt: `${year}-03-12T21:00:00Z`,
    status: 'published',
    approvalStatus: 'approved',
  });
  const publishedMedia = await attachThumbnail(client.id, published.id);

  // O owner vê todos os clientes: visão agregada, com o nome do cliente nas linhas.
  await signIn(page, DEMO.owner.email);
  await page.goto(calendarUrl({ anchor: `${year}-03-10` }));
  await expect(board(page).locator(`[data-post="${post.ulid}"]`)).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.goto(calendarUrl({ anchor: `${year}-03-10`, view: 'lista' }));
  const row = page.getByTestId('calendar-list').locator(`li[data-post="${post.ulid}"]`);
  await expect(row).toContainText(longName);
  await expect(row).toContainText(`Conta_${tag}_`);
  const thumb = row.locator(`img[src="/api/midia/${media}/miniatura"]`);
  await expect(thumb).toBeVisible();
  await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(320);
  await expectNoHorizontalOverflow(page);
  await expect
    .poll(() => row.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBe(0);

  // O menu "Reagendar" com a legenda longa também cabe.
  const handle = row.locator(`[data-move-handle="${post.ulid}"]`);
  await waitForHydration(handle);
  await handle.click();
  await expect(page.getByRole('dialog', { name: 'Reagendar post' })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.keyboard.press('Escape');

  await page.goto(calendarUrl({ anchor: `${year}-03-20`, view: 'grade' }));
  const square = page.getByRole('link', { name: new RegExp(`^Publicado em ${dmy(year, 3, 12)}`) });
  await expect(square).toBeVisible();
  const gridThumb = square.locator(`img[src="/api/midia/${publishedMedia}/miniatura"]`);
  await expect
    .poll(() => gridThumb.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(320);
  await expectNoHorizontalOverflow(page);

  // Com o cliente escolhido: o subtítulo e o seletor com o nome longo também cabem.
  await page.goto(calendarUrl({ cliente: client.ulid, anchor: `${year}-03-10` }));
  await expect(page.getByText(longName).first()).toBeVisible();
  await expectNoHorizontalOverflow(page);
});
