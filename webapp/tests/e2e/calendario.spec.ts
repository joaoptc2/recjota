import { randomBytes, randomInt } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import pg from 'pg';
import sharp from 'sharp';
import { ulid as newUlid } from 'ulid';
import { PostStatus } from '../../src/shared/enums/post-status';
import {
  CALENDAR_FILTER_ALL,
  CALENDAR_MESSAGES,
  type CivilDate,
  isoWeekday,
  listDayHeading,
  periodLabel,
  todayIn,
} from '../../src/shared/rules/calendar';
import {
  DEMO,
  expect,
  expectNoServiceWorker,
  isMobile,
  login,
  test,
  waitForHydration,
} from './fixtures';
import { E2E_OWNER_DATABASE_URL, E2E_STORAGE_PATH } from './run-env';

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
  const client = new pg.Client({ connectionString: E2E_OWNER_DATABASE_URL });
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

/** Onde está o foco: no <body> (perdido) e dentro de um diálogo aberto. */
async function focusSummary(page: Page): Promise<{ body: boolean; inDialog: boolean }> {
  return page.evaluate(() => {
    const active = document.activeElement;
    return {
      body: active === null || active === document.body,
      inDialog: Boolean(active?.closest('[role="dialog"]')),
    };
  });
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

/**
 * O rótulo da opção escolhida cabe inteiro na lista, sem o navegador cortá-lo
 * ("Todos os statu"): uma cópia da lista só com essa opção, com a largura
 * natural (texto + seta + espaçamento, o que o navegador precisa), não pode
 * ser mais larga que a lista na tela.
 */
async function expectSelectedLabelFits(select: Locator): Promise<void> {
  const { label, needed, actual } = await select.evaluate((element: HTMLSelectElement) => {
    const text = element.selectedOptions[0]?.text ?? '';
    const probe = element.cloneNode(false) as HTMLSelectElement;
    probe.removeAttribute('id');
    probe.removeAttribute('name');
    probe.append(new Option(text));
    Object.assign(probe.style, {
      position: 'absolute',
      visibility: 'hidden',
      width: 'auto',
      minWidth: '0',
      maxWidth: 'none',
    });
    element.closest('form')?.append(probe);
    const width = probe.getBoundingClientRect().width;
    probe.remove();
    return { label: text, needed: width, actual: element.getBoundingClientRect().width };
  });
  expect(needed, `"${label}" precisa de ${needed}px e a lista tem ${actual}px`).toBeLessThanOrEqual(
    actual + 0.5,
  );
}

/**
 * Contraste (WCAG) entre a cor do texto do elemento e o primeiro fundo opaco
 * dele ou de um ancestral. As cores do Tailwind 4 chegam em `oklch()`: o
 * canvas as converte para sRGB.
 */
async function contrastRatio(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (context === null) {
      throw new Error('sem canvas');
    }
    const rgba = (color: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = '#000';
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
      return { r, g, b, a };
    };
    let background = { r: 255, g: 255, b: 255, a: 255 };
    for (let node: Element | null = element; node !== null; node = node.parentElement) {
      const color = getComputedStyle(node).backgroundColor;
      if (color !== 'transparent' && rgba(color).a === 255) {
        background = rgba(color);
        break;
      }
    }
    const luminance = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const channel = (value: number) => {
        const s = value / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const text = luminance(rgba(getComputedStyle(element).color));
    const back = luminance(background);
    return (Math.max(text, back) + 0.05) / (Math.min(text, back) + 0.05);
  });
}

/**
 * Elemento gráfico que carrega informação (o ponto de status da grade compacta, WCAG
 * 1.4.11): a opacidade da cor de fundo dele e o contraste dessa cor com o primeiro fundo
 * opaco de um ancestral (a célula do dia, o cartão ou a página).
 */
async function fillContrast(locator: Locator): Promise<{ alpha: number; ratio: number }> {
  return locator.evaluate((element) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (context === null) {
      throw new Error('sem canvas');
    }
    const rgba = (color: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = '#000';
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
      return { r, g, b, a };
    };
    let background = { r: 255, g: 255, b: 255, a: 255 };
    for (let node = element.parentElement; node !== null; node = node.parentElement) {
      const color = getComputedStyle(node).backgroundColor;
      if (color !== 'transparent' && rgba(color).a === 255) {
        background = rgba(color);
        break;
      }
    }
    const luminance = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const channel = (value: number) => {
        const s = value / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const own = getComputedStyle(element).backgroundColor;
    const alpha = rgba(own).a;
    // O que se vê: a cor do elemento composta sobre o fundo (mesmo se semitransparente).
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = `rgb(${background.r}, ${background.g}, ${background.b})`;
    context.fillRect(0, 0, 1, 1);
    context.fillStyle = own;
    context.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
    const fill = luminance({ r, g, b });
    const back = luminance(background);
    return { alpha, ratio: (Math.max(fill, back) + 0.05) / (Math.min(fill, back) + 0.05) };
  });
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

test('Voltar do navegador desfaz a troca de mês e de visão (TELAS-422)', async ({ page }) => {
  const year = postYear();
  const acme = await calendarClient();
  const post = await insertPost({
    clientId: acme.id,
    caption: `Voltar ${suffix()}`,
    scheduledAt: `${year}-03-10T21:00:00Z`,
  });
  await signIn(page, DEMO.gestor.email);
  await page.goto(calendarUrl({ cliente: acme.ulid, anchor: `${year}-03-10` }));
  const label = page.getByTestId('period-label');
  await expect(label).toHaveText(`Março de ${year}`);
  const views = page.getByRole('navigation', { name: 'Visões do calendário' });
  const next = page.getByRole('link', { name: 'Próximo período' });
  await waitForHydration(next);

  // Setas e visões são links: cada troca cria entrada no histórico (no Laravel, o #[Url]
  // trocava a URL sem empilhar e o Voltar saía do calendário).
  await next.click();
  await expect(label).toHaveText(`Abril de ${year}`);
  await views.getByRole('link', { name: 'Lista' }).click();
  await expect(page).toHaveURL(/view=lista/);
  await expect(views.getByRole('link', { name: 'Lista' })).toHaveAttribute('aria-current', 'page');

  await page.goBack();
  await expect(page).not.toHaveURL(/view=lista/);
  await expect(views.getByRole('link', { name: 'Mês' })).toHaveAttribute('aria-current', 'page');
  await expect(label).toHaveText(`Abril de ${year}`);
  await expect.poll(() => focusSummary(page)).toMatchObject({ body: false });
  await page.goBack();
  await expect(label).toHaveText(`Março de ${year}`);
  await expect(postInDay(page, post.ulid, `${year}-03-10`)).toBeVisible();
  await expect.poll(() => focusSummary(page)).toMatchObject({ body: false });
  await page.goForward();
  await expect(label).toHaveText(`Abril de ${year}`);
  await expectNoHorizontalOverflow(page);
});

test('teclado: a seta que chega ao fim da faixa (9998) fica indisponível sem largar o foco no <body>', async ({
  page,
}) => {
  const acme = await calendarClient();
  await signIn(page, DEMO.gestor.email);
  await page.goto(calendarUrl({ cliente: acme.ulid, anchor: '9998-11-15' }));
  const label = page.getByTestId('period-label');
  await expect(label).toHaveText('Novembro de 9998');
  const next = page.getByRole('link', { name: 'Próximo período' });
  await waitForHydration(next);
  await next.focus();
  await page.keyboard.press('Enter');
  await expect(label).toHaveText('Dezembro de 9998');
  // Depois de dezembro de 9998 não há para onde ir: a seta vira texto indisponível, no mesmo
  // lugar, e o foco fica nela.
  await expect(next).toHaveAttribute('aria-disabled', 'true');
  await expect(next).not.toHaveAttribute('href');
  await expect(next).toBeFocused();
  expect(await focusSummary(page)).toEqual({ body: false, inDialog: false });
  // A seta do outro lado continua funcionando (e o foco fica nela).
  const previous = page.getByRole('link', { name: 'Período anterior' });
  await previous.focus();
  await page.keyboard.press('Enter');
  await expect(label).toHaveText('Novembro de 9998');
  await expect(previous).toBeFocused();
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
  // O rótulo padrão das listas cabe inteiro (a 390 px, em duas colunas, saía "Todos os statu").
  await expectSelectedLabelFits(page.getByLabel('Filtrar por status'));
  await expectSelectedLabelFits(page.getByLabel('Filtrar por tipo'));

  await page.getByLabel('Filtrar por status').selectOption('published');
  await page.getByRole('button', { name: 'Filtrar' }).click();
  await expect(page).toHaveURL(/status=published/);
  await expect(page).toHaveURL(/view=lista/);
  await expect(list.locator(`[data-post="${published.ulid}"]`)).toBeVisible();
  await expect(list.locator(`[data-post="${draft.ulid}"]`)).toHaveCount(0);
  await expect(list.locator(`[data-post="${reel.ulid}"]`)).toHaveCount(0);

  // "Limpar filtros" pelo teclado: o link some com os filtros e o foco vai para a primeira
  // lista (que agora diz "Todos os status"), não para o <body> da tela nova.
  const clear = page.getByRole('link', { name: 'Limpar filtros' });
  await waitForHydration(clear);
  await clear.focus();
  await page.keyboard.press('Enter');
  await expect(page).not.toHaveURL(/status=/);
  await expect(list.locator(`[data-post="${draft.ulid}"]`)).toBeVisible();
  await expect(page.getByLabel('Filtrar por status')).toBeFocused();
  await expect(page.getByLabel('Filtrar por status')).toHaveValue(CALENDAR_FILTER_ALL);
  await expect(page.getByRole('link', { name: 'Limpar filtros' })).toHaveCount(0);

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

test('menu "Reagendar": o erro de uma abertura não volta na seguinte, depois de mover ou de cancelar', async ({
  page,
}) => {
  const year = postYear();
  const acme = await calendarClient();
  const first = await insertPost({
    clientId: acme.id,
    caption: `Menu A ${suffix()}`,
    scheduledAt: `${year}-03-10T21:00:00Z`,
  });
  const second = await insertPost({
    clientId: acme.id,
    caption: `Menu B ${suffix()}`,
    scheduledAt: `${year}-03-11T21:00:00Z`,
  });
  await signIn(page, DEMO.gestor.email);
  await page.goto(calendarUrl({ cliente: acme.ulid, anchor: `${year}-03-10`, view: 'lista' }));
  const list = page.getByTestId('calendar-list');
  const dialog = page.getByRole('dialog', { name: 'Reagendar post' });
  const field = dialog.getByLabel('Novo dia');
  const invalid = dialog.getByText(CALENDAR_MESSAGES.invalidDay);
  async function openMenu(ulid: string): Promise<void> {
    const handle = list.locator(`[data-move-handle="${ulid}"]`);
    await waitForHydration(handle);
    await handle.click();
    await expect(dialog).toBeVisible();
  }

  // Sem recarregar a página entre os passos: erro, correção e o post movido (o menu fecha).
  await openMenu(first.ulid);
  await field.fill('');
  await field.press('Enter');
  await expect(invalid).toBeVisible();
  await field.fill(`${year}-03-20`);
  await field.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('calendar-success')).toBeVisible();

  // O menu de outro post abre limpo: sem a mensagem antiga e sem o campo marcado como inválido.
  await openMenu(second.ulid);
  await expect(field).toHaveValue(`${year}-03-11`);
  await expect(invalid).toHaveCount(0);
  await expect(field).not.toHaveAttribute('aria-invalid');

  // Erro e "Cancelar": a abertura seguinte também vem limpa.
  await field.fill('');
  await field.press('Enter');
  await expect(invalid).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialog).toHaveCount(0);
  await openMenu(second.ulid);
  await expect(invalid).toHaveCount(0);
  await expect(field).not.toHaveAttribute('aria-invalid');
  await page.keyboard.press('Escape');
  expect((await savedPost(second.ulid)).version).toBe(1);
});

test.describe('mover sem conexão', () => {
  // Sem o service worker: o `page.route` que derruba a Server Action não pode ser contornado por
  // ele; o teste confere com `expectNoServiceWorker`.
  test.use({ serviceWorkers: 'block' });

  test('sem conexão ao mover (arrastar ou menu): o aviso diz o que houve e o que fazer, sem página de erro', async ({
    page,
  }) => {
    const year = postYear();
    const acme = await calendarClient();
    const caption = `Sem rede ${suffix()}`;
    const post = await insertPost({
      clientId: acme.id,
      caption,
      scheduledAt: `${year}-03-10T21:00:00Z`,
    });
    await signIn(page, DEMO.gestor.email);
    await page.goto(calendarUrl({ cliente: acme.ulid, anchor: `${year}-03-10` }));

    await expectNoServiceWorker(page);
    // A Server Action (POST na própria página) falha na rede, como no celular sem sinal.
    await page.route(
      (url) => url.pathname === '/painel/calendario',
      async (route) => {
        if (route.request().method() === 'POST') {
          await route.abort('internetdisconnected');
        } else {
          await route.fallback();
        }
      },
    );

    // Pelo menu: o aviso aparece no diálogo, que continua aberto. O dia digitado é válido: o
    // campo não é marcado como inválido (o leitor de tela não o anuncia com erro).
    const handle = board(page).locator(`[data-move-handle="${post.ulid}"]`);
    await waitForHydration(handle);
    await handle.click();
    const dialog = page.getByRole('dialog', { name: 'Reagendar post' });
    await expect(dialog).toBeVisible();
    const field = dialog.getByLabel('Novo dia');
    await field.fill(`${year}-03-18`);
    // Enviado pelo teclado no botão: ele fica indisponível durante o envio sem largar o foco
    // (com `disabled`, o foco caía no <body> com o diálogo aberto).
    const submit = dialog.getByRole('button', { name: 'Mover para este dia' });
    await submit.focus();
    await page.keyboard.press('Enter');
    await expect(dialog.getByText(CALENDAR_MESSAGES.offline)).toBeVisible();
    await expect(field).not.toHaveAttribute('aria-invalid');
    await expect(field).toHaveAttribute('aria-describedby', 'reagendar-dia-dica');
    await expect(dialog.getByTestId('reschedule-error')).toHaveText(CALENDAR_MESSAGES.offline);
    // A recusa entra numa região viva que já estava no menu (é anunciada) e o foco continua
    // no botão, dentro do diálogo.
    await expect(dialog.getByTestId('reschedule-error-region')).toHaveAttribute(
      'aria-live',
      'polite',
    );
    await expect(submit).toBeFocused();
    expect(await focusSummary(page)).toEqual({ body: false, inDialog: true });
    await expect(dialog).toBeVisible();
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // Arrastando: o aviso no alerta vermelho, e o post volta para onde estava (a tela não
    // recebeu nada do servidor).
    await dragPostToDay(page, post.ulid, `${year}-03-17`);
    await expect(page.getByTestId('calendar-error')).toHaveText(CALENDAR_MESSAGES.offline);
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await expect(postInDay(page, post.ulid, `${year}-03-10`)).toBeVisible();
    expect((await savedPost(post.ulid)).version).toBe(1);

    // Com a conexão de volta, o mesmo gesto move o post.
    await page.unrouteAll({ behavior: 'wait' });
    await dragPostToDay(page, post.ulid, `${year}-03-17`);
    await expect(page.getByTestId('calendar-success')).toHaveText(
      `“${caption}” foi para ${dmy(year, 3, 17)} 18:00.`,
    );
    await expect(postInDay(page, post.ulid, `${year}-03-17`)).toBeVisible();
    expect((await savedPost(post.ulid)).scheduledAt.toISOString()).toBe(
      `${year}-03-17T21:00:00.000Z`,
    );
  });
});

test('menu "Reagendar" recusado (o post foi publicado por fora): o foco fica no menu e, ao fechar, vai para o alerta do calendário com a recusa', async ({
  page,
}) => {
  const year = postYear();
  const acme = await calendarClient();
  const caption = `Publicado por fora ${suffix()}`;
  const post = await insertPost({
    clientId: acme.id,
    caption,
    scheduledAt: `${year}-03-10T21:00:00Z`,
  });
  await signIn(page, DEMO.gestor.email);
  await page.goto(calendarUrl({ cliente: acme.ulid, anchor: `${year}-03-10`, view: 'lista' }));
  const handle = page.getByTestId('calendar-list').locator(`[data-move-handle="${post.ulid}"]`);
  await waitForHydration(handle);
  await handle.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Reagendar post' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Novo dia').fill(`${year}-03-18`);

  // Com o menu aberto, o post é publicado (outra pessoa, o motor da Fase C).
  await withDatabase((db) =>
    db.query(
      "update posts set status = 'published', approval_status = 'approved', approved_version = 1, published_at = scheduled_at where ulid = $1",
      [post.ulid],
    ),
  );
  const submit = dialog.getByRole('button', { name: 'Mover para este dia' });
  await submit.focus();
  await page.keyboard.press('Enter');
  const refusal = 'Um post publicado não pode ser reagendado.';
  await expect(dialog.getByTestId('reschedule-error')).toHaveText(refusal);
  await expect(submit).toBeFocused();
  expect(await focusSummary(page)).toEqual({ body: false, inDialog: true });
  // A tela relida tirou o puxador (o post está publicado).
  await expect(page.locator(`[data-move-handle="${post.ulid}"]`)).toHaveCount(0);

  // Fechar: sem o puxador para voltar, o foco vai para o alerta do calendário, que repete a
  // recusa (antes caía no <body> e nada aparecia na página).
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('calendar-error')).toHaveText(refusal);
  await expect(page.getByTestId('calendar-feedback')).toBeFocused();
  expect(await focusSummary(page)).toEqual({ body: false, inDialog: false });
  expect((await savedPost(post.ulid)).scheduledAt.toISOString()).toBe(
    `${year}-03-10T21:00:00.000Z`,
  );
});

test('o seletor de cliente acompanha a navegação sem recarregar: o menu "Calendário" volta a "Todos os clientes"', async ({
  page,
}) => {
  const year = postYear();
  const acme = await calendarClient();
  await signIn(page, DEMO.gestor.email);
  await page.goto(calendarUrl({ cliente: acme.ulid, anchor: `${year}-03-10` }));
  const selector = page.locator('#seletor-cliente');
  const subtitle = page.locator('h1:has-text("Calendário") + p');
  await expect(selector).toHaveValue(acme.ulid);
  await expect(subtitle).toHaveText(acme.name);

  // O link do menu é uma navegação do Next (sem recarregar): a tela volta à visão agregada.
  const nav = page.getByRole('navigation', {
    name: isMobile(page) ? 'Navegação inferior' : 'Navegação principal',
  });
  const link = nav.getByRole('link', { name: 'Calendário', exact: true });
  await waitForHydration(link);
  await link.click();
  await expect(page).toHaveURL(/\/painel\/calendario$/);
  await expect(subtitle).toHaveText('Todos os clientes');
  await expect(selector).toHaveValue('');

  // "Ver" sem mexer na lista fica na visão que a tela mostra: o envio de fato aconteceu (o
  // endereço ganhou `cliente=` vazio) e não levou de volta ao cliente anterior.
  await page.getByRole('button', { name: 'Ver', exact: true }).click();
  await expect(page).toHaveURL(/\/painel\/calendario\?(.*&)?cliente=(&|$)/);
  await expect(page).not.toHaveURL(new RegExp(acme.ulid));
  await expect(subtitle).toHaveText('Todos os clientes');
  await expect(selector).toHaveValue('');
});

test('dias de fora do mês legíveis (contraste de 4,5:1, claro e escuro) e puxador com alvo de 24 px', async ({
  page,
}) => {
  const year = postYear();
  const acme = await calendarClient();
  const post = await insertPost({
    clientId: acme.id,
    caption: `Contraste ${suffix()}`,
    scheduledAt: `${year}-03-10T21:00:00Z`,
  });
  // Um post de cada status, um por dia a partir de 11/03: o ponto de cada cor na grade
  // compacta do celular.
  const dots: Array<{ status: string; ulid: string }> = [];
  for (const [index, status] of PostStatus.values.entries()) {
    const day = String(11 + index).padStart(2, '0');
    const seeded = await insertPost({
      clientId: acme.id,
      caption: `Ponto ${status} ${suffix()}`,
      scheduledAt: `${year}-03-${day}T21:00:00Z`,
      status,
      publishedAt: status === 'published' ? `${year}-03-${day}T21:00:00Z` : null,
    });
    dots.push({ status, ulid: seeded.ulid });
  }
  await signIn(page, DEMO.gestor.email);
  const grid = isMobile(page)
    ? page.getByTestId('calendar-compact')
    : page.getByTestId('calendar-wide');
  /** O número do dia: o `<p>` da grade larga, ou o primeiro `<span>` da compacta. */
  const dayNumber = (key: string) =>
    isMobile(page)
      ? grid.locator(`li[data-day="${key}"] span[aria-hidden="true"]`).first()
      : grid.locator(`li[data-day="${key}"] > p`);

  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(calendarUrl({ cliente: acme.ulid, anchor: `${year}-03-10` }));
    if (scheme === 'dark') {
      await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    } else {
      await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
    }
    // Todo mês tem dias de outro mês na grade (31 dias não fecham semanas inteiras).
    const keys = await grid
      .locator('li[data-day]')
      .evaluateAll((items) => items.map((item) => item.getAttribute('data-day') ?? ''));
    const outside = keys.find((key) => !key.startsWith(`${year}-03`));
    expect(outside, 'a grade tem dias de outro mês').toBeDefined();
    for (const key of [outside ?? '', `${year}-03-15`]) {
      const ratio = await contrastRatio(dayNumber(key));
      expect(
        ratio,
        `contraste do dia ${key} (${scheme}): ${ratio.toFixed(2)}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
    // O ponto de cada status na grade compacta é sólido e se destaca do fundo do dia
    // (3:1, WCAG 1.4.11): no escuro, a cor de fundo do selo (10% da cor) o apagava.
    if (isMobile(page)) {
      for (const { status, ulid } of dots) {
        const dot = grid.locator(`[data-dot="${ulid}"]`);
        await expect(dot).toBeVisible();
        const { alpha, ratio } = await fillContrast(dot);
        expect(alpha, `ponto "${status}" (${scheme}) opaco`).toBe(255);
        expect(
          ratio,
          `contraste do ponto "${status}" (${scheme}): ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  }

  // Alvo de toque/clique de pelo menos 24 × 24 px (WCAG 2.5.8) em todo puxador visível.
  const handles = board(page).locator(`[data-move-handle="${post.ulid}"]`);
  await expect(handles.first()).toBeVisible();
  for (const box of await handles.evaluateAll((items) =>
    items
      .map((item) => item.getBoundingClientRect())
      .map(({ width, height }) => ({ width, height })),
  )) {
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeGreaterThanOrEqual(24);
  }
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
  // O "Limpar filtros" do estado vazio também some: o foco vai para a primeira lista de filtros.
  const clear = page.getByTestId('calendar-list').getByRole('link', { name: 'Limpar filtros' });
  await waitForHydration(page.getByLabel('Filtrar por status'));
  await clear.focus();
  await page.keyboard.press('Enter');
  await expect(page).not.toHaveURL(/status=/);
  await expect(page.getByLabel('Filtrar por status')).toBeFocused();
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

  // Semana do domingo do post (a coluna da borda direita), com o nome e a legenda longos.
  await page.goto(calendarUrl({ anchor: sundayKey, view: 'semana' }));
  await expect(board(page).locator(`[data-post="${post.ulid}"]`)).toBeVisible();
  await expect(page.getByTestId('period-label')).toHaveText(
    periodLabel('semana', { year, month: 3, day: Number(sundayKey.slice(8)) }),
  );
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
