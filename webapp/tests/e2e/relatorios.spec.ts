import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Locator, Page } from '@playwright/test';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { ulid as newUlid } from 'ulid';
import { encryptForApp } from './app-crypto';
import { clientUser, expectFocusInside } from './approval-helpers';
import { strokeContrast, textContrast } from './contrast-helpers';
import { agencyUser } from './dashboard-helpers';
import { expect, expectNoServiceWorker, isMobile, login, test, waitForHydration } from './fixtures';
import {
  expectNoHorizontalOverflow,
  planningClient,
  suffix,
  withDatabase,
} from './planning-helpers';
import { E2E_REDIS_URL, E2E_RUN_NAME } from './run-env';

/**
 * Relatórios de ponta a ponta (Fase D, passo D1; ARQUITETURA, seção 27), no celular (390 px) e
 * no desktop: a coleta roda no worker do e2e contra o servidor falso da Graph API
 * (scripts/e2e-fake-apis.mjs, fixtures reais), e as telas mostram o resultado — painel da
 * agência (período, indicadores, gráficos, melhores posts, CSV) e o portal enxuto com a união
 * dos clientes. Cada teste grava os próprios clientes e usuários; nada depende da data do dia
 * (os dias são relativos ao relógio do banco) nem de espera fixa.
 */

const DAY = 86_400_000;
const utcDay = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
/** Legenda longa sem espaço (dentro do corte de 70 caracteres da lista). */
const LONG_CAPTION = 'LegendaSemEspacoNenhumParaQuebrarDentroDaLinhaNoCelular_';

interface Seeded {
  first: { id: number; ulid: string; name: string };
  second: { id: number; ulid: string; name: string };
  accountId: number;
  username: string;
  postId: number;
}

/**
 * Dois clientes do teste ("Relatorios A" com conta e dados, "Relatorios B" vazio), com nomes
 * longos sem espaço. Em A: 7 dias de série gravados direto (seguidores 4000 → 4060, alcance
 * 100/dia, impressões ausentes), um post publicado com id do Instagram (a coleta pelo worker
 * mede) e outro já medido (taxa 4,5).
 */
async function seed(tag: string): Promise<Seeded> {
  const long = 'NomeDeClienteMuitoLongoSemEspaco'.repeat(3);
  const first = await planningClient(`Relatorios A ${tag} ${long}`, []);
  const second = await planningClient(`Relatorios B ${tag} ${long}`, []);
  const username = `metricas_${tag}`;
  return withDatabase(async (db) => {
    const account = await db.query<{ id: string }>(
      `insert into social_accounts (ulid, client_id, platform, external_id, username, display_name,
         account_type, connection_status, access_token, token_expires_at, token_refreshed_at)
       values ($1, $2, 'instagram', $3, $4, $4, 'business', 'connected', $5,
         now() + interval '40 days', now() - interval '2 days') returning id`,
      [
        newUlid(),
        first.id,
        `1784${randomInt(100_000_000, 999_999_999)}`,
        username,
        encryptForApp(`IGAAmet.${Buffer.from('{}').toString('base64url')}`),
      ],
    );
    const accountId = Number(account.rows[0]?.id);
    for (let k = 2; k <= 8; k += 1) {
      await db.query(
        `insert into metrics_account_daily (social_account_id, date, followers, reach, impressions,
           profile_views, website_clicks)
         values ($1, $2, $3, 100, null, 5, null)`,
        [accountId, utcDay(-k), 4000 + (8 - k) * 10],
      );
    }
    const post = await db.query<{ id: string }>(
      `insert into posts (ulid, client_id, type, caption, status, approval_status, approved_version,
         current_version, social_account_id, published_at, external_post_id, external_permalink)
       values ($1, $2, 'feed_image', $3, 'published', 'approved', 1, 1, $4,
         now() - interval '3 days', $5, $6) returning id`,
      [
        newUlid(),
        first.id,
        LONG_CAPTION,
        accountId,
        `1789${randomInt(100_000_000, 999_999_999)}`,
        'https://www.instagram.com/p/E2EMETRICAS/',
      ],
    );
    const measured = await db.query<{ id: string }>(
      `insert into posts (ulid, client_id, type, caption, status, approval_status, approved_version,
         current_version, social_account_id, published_at)
       values ($1, $2, 'feed_image', $3, 'published', 'approved', 1, 1, $4,
         now() - interval '4 days') returning id`,
      [newUlid(), first.id, `Post do mês ${tag}`, accountId],
    );
    await db.query(
      `insert into metrics_post (post_id, collected_at, reach, likes, comments, saves, shares,
         engagement_rate)
       values ($1, date_trunc('day', now() at time zone 'utc') at time zone 'utc', 1000, 40, 3, 1,
         1, 4.5)`,
      [Number(measured.rows[0]?.id)],
    );
    return { first, second, accountId, username, postId: Number(post.rows[0]?.id) };
  });
}

/**
 * Põe na fila do worker do e2e a coleta da conta (o dia de ontem, UTC) e a do post — os jobs
 * que o agendador das 04:10/04:40 enfileiraria — e espera o banco mostrar o resultado.
 */
async function collect(seeded: Seeded): Promise<void> {
  const connection = new Redis(E2E_REDIS_URL, { maxRetriesPerRequest: null });
  const queue = new Queue('metrics', { connection, prefix: `${E2E_RUN_NAME}:bull` });
  try {
    const options = { attempts: 1, removeOnComplete: true, removeOnFail: true };
    await queue.add(
      'sync-account-metrics',
      { socialAccountId: seeded.accountId, date: utcDay(-1) },
      options,
    );
    await queue.add('sync-post-metrics', { postId: seeded.postId }, options);
    await expect
      .poll(
        () =>
          withDatabase(async (db) => {
            const daily = await db.query<{ followers: string; reach: string }>(
              'select followers, reach from metrics_account_daily where social_account_id = $1 and date = $2',
              [seeded.accountId, utcDay(-1)],
            );
            const post = await db.query<{ reach: string }>(
              'select reach from metrics_post where post_id = $1',
              [seeded.postId],
            );
            return [daily.rows[0]?.followers ?? null, post.rows[0]?.reach ?? null].map((value) =>
              value === null ? null : Number(value),
            );
          }),
        { timeout: 30_000, intervals: [250, 500, 1_000] },
      )
      .toEqual([4321, 3200]);
  } finally {
    await queue.close();
    await connection.quit();
  }
}

/** Nenhum texto da região vaza do próprio elemento nem passa da largura da janela. */
async function expectEveryTextFits(region: Locator): Promise<void> {
  await expect
    .poll(() =>
      region.evaluate((root) => {
        const width = document.documentElement.clientWidth;
        const elements = [root, ...Array.from(root.querySelectorAll('p, a, div, li, h2'))];
        return elements
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            return element.scrollWidth - element.clientWidth > 0 || Math.round(rect.right) > width;
          })
          .map((element) => (element.textContent ?? '').slice(0, 40));
      }),
    )
    .toEqual([]);
}

/** O foco nunca cai no `<body>` depois da ação (WCAG 2.4.3). */
async function expectFocused(page: Page, locator: Locator): Promise<void> {
  await expect(locator).toBeFocused();
  await expectFocusInside(page);
}

async function expectContrast(locator: Locator, minimum: number, what: string): Promise<void> {
  const ratio = await textContrast(locator);
  expect(ratio, `contraste de ${what}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(minimum);
}

/** A linha dos dois gráficos contra o fundo do cartão: 3:1 (WCAG 1.4.11, objeto gráfico). */
async function checkChartLinesContrast(page: Page): Promise<void> {
  for (const [testId, what] of [
    ['metrics-reach', 'linha do alcance'],
    ['metrics-followers', 'linha dos seguidores'],
  ] as const) {
    const line = page.getByTestId(testId).locator('polyline').first();
    await expect(line).toBeVisible();
    const ratio = await strokeContrast(line);
    expect(ratio, `contraste da ${what}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(3);
  }
}

/** Contraste dos estados novos do painel (WCAG AA: 4,5:1; o número grande, 3:1). */
async function checkDashboardContrast(page: Page): Promise<void> {
  const stats = page.getByTestId('metrics-stats');
  const followers = stats.locator('.card').filter({ hasText: 'Seguidores' });
  // O número grande (24 px, texto grande) em verde: 3:1.
  await expectContrast(followers.locator('p').nth(1), 3, 'seguidores (verde)');
  await expectContrast(followers.locator('p').nth(2), 4.5, 'variação dos seguidores');
  const impressions = stats.locator('.card').filter({ hasText: 'Impressões' });
  await expectContrast(impressions.locator('p').nth(1), 4.5, '"indisponível"');
  await expectContrast(page.getByTestId('metrics-range'), 4.5, 'intervalo do período');
  const periods = page.getByTestId('metrics-periods');
  await expectContrast(periods.locator('[aria-current="page"]'), 4.5, 'período escolhido');
  await expectContrast(periods.locator('a:not([aria-current])').first(), 4.5, 'outro período');
  await expectContrast(
    page.getByTestId('metrics-reach').locator('p span').first(),
    4.5,
    'data sob o gráfico',
  );
  const topPost = page.getByTestId('metrics-top-post').first();
  await expectContrast(topPost.locator('p').nth(1), 4.5, 'data e tipo do post');
  await expectContrast(topPost.locator('dt').first(), 4.5, 'rótulo "alcance"');
  await checkChartLinesContrast(page);
}

test.describe('Relatórios', () => {
  test.setTimeout(120_000);
  // Sem o service worker: o `page.route` que segura a troca de período (RSC) não pode ser
  // contornado por ele; o teste que a segura confere com `expectNoServiceWorker`.
  test.use({ serviceWorkers: 'block' });

  test('agência: a coleta do worker vira números, o período muda pelo teclado sem perder o foco, o CSV baixa e a troca de cliente mostra o vazio', async ({
    page,
  }) => {
    const tag = suffix();
    const seeded = await seed(tag);
    await collect(seeded);
    const user = await agencyUser('gestor', [seeded.first.id, seeded.second.id]);
    await login(page, user.email);
    await expect(page).toHaveURL(/\/painel$/);

    await page.goto('/painel/relatorios');
    await expect(page).toHaveTitle(/^Relatórios — /);
    const dashboard = page.getByTestId('metrics-dashboard');
    const stats = page.getByTestId('metrics-stats');
    // Padrão: o primeiro cliente por nome (A, o que tem dados).
    await expect(stats).toContainText('4.321');
    await expect(stats).toContainText('+321 no período');
    await expect(stats).toContainText('2.230');
    await expect(stats).toContainText('sem base de comparação');
    await expect(stats.locator('.card').filter({ hasText: 'Impressões' })).toContainText(
      'indisponível',
    );
    await expect(stats).toContainText('7,1%');
    await expect(stats).toContainText('2 de 2 posts medidos');
    await expect(page.getByRole('img', { name: /Alcance por dia/ })).toBeVisible();
    await expect(page.getByRole('img', { name: /Seguidores por dia/ })).toBeVisible();
    const top = page.getByTestId('metrics-top-posts');
    await expect(top.getByTestId('metrics-top-post').first()).toContainText(LONG_CAPTION);
    await expect(top.getByTestId('metrics-top-post').first()).toContainText('9,8%');
    await expect(top.getByRole('link', { name: 'ver no Instagram' })).toHaveAttribute(
      'href',
      'https://www.instagram.com/p/E2EMETRICAS/',
    );
    // A seção do PDF (passo D2) no lugar do "em breve": o fluxo dela está em relatorios-pdf.spec.ts.
    await expect(page.getByRole('heading', { name: 'Relatórios em PDF' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Gerar PDF' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectEveryTextFits(dashboard);

    // Valores legíveis sem o gráfico: a tabela por dia (o dia sem dado diz "indisponível").
    const reach = page.getByTestId('metrics-reach');
    await reach.getByText('Ver os valores por dia').click();
    await expect(reach.getByRole('table')).toContainText('indisponível');
    await expect(reach.getByRole('table')).toContainText('1.530');

    // Período pelo teclado: "Calculando…" enquanto a tela nova não chega; o foco fica no link.
    const periods = page.getByTestId('metrics-periods');
    const ninety = periods.getByRole('link', { name: '90 dias' });
    await waitForHydration(ninety);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let arrived = () => {};
    const requested = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    await expectNoServiceWorker(page);
    await page.route(
      (url) => url.pathname === '/painel/relatorios' && url.searchParams.get('periodo') === '90',
      async (route) => {
        const headers = route.request().headers();
        if (headers.rsc === undefined || headers['next-router-prefetch'] !== undefined) {
          await route.fallback();
          return;
        }
        arrived();
        await held;
        await route.continue();
      },
    );
    try {
      await ninety.focus();
      await page.keyboard.press('Enter');
      await requested;
      await expect(page.getByTestId('metrics-calculating')).toHaveText('Calculando…');
      release();
      await expect(page).toHaveURL((url) => url.searchParams.get('periodo') === '90');
    } finally {
      release();
      await page.unrouteAll({ behavior: 'wait' });
    }
    await expect(ninety).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('metrics-calculating')).toHaveText('');
    await expectFocused(page, ninety);

    const seven = periods.getByRole('link', { name: '7 dias' });
    await seven.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL((url) => url.searchParams.get('periodo') === '7');
    await expect(seven).toHaveAttribute('aria-current', 'page');
    await expectFocused(page, seven);
    await expect(stats).toContainText('4.321');

    // "Voltar" desfaz a troca de período (o link cria entrada no histórico, TELAS-422) e
    // "Avançar" refaz; os links continuam montados e o foco não cai no <body>.
    await page.goBack();
    await expect(page).toHaveURL((url) => url.searchParams.get('periodo') === '90');
    await expect(ninety).toHaveAttribute('aria-current', 'page');
    await expect(seven).not.toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('metrics-range')).toBeVisible();
    await expectFocusInside(page);
    await page.goForward();
    await expect(page).toHaveURL((url) => url.searchParams.get('periodo') === '7');
    await expect(seven).toHaveAttribute('aria-current', 'page');
    await expectFocusInside(page);

    await checkDashboardContrast(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await expect(stats).toContainText('4.321');
    await checkDashboardContrast(page);
    // Cor do cliente quase branca: a linha do alcance escurece no tema claro e fica no escuro.
    await withDatabase((db) =>
      db.query(`update clients set brand_colors = '{"primary": "#FEFEFE"}' where id = $1`, [
        seeded.first.id,
      ]),
    );
    await page.reload();
    await expect(page.getByTestId('metrics-reach').locator('svg')).toHaveAttribute(
      'style',
      /--linha-grafico-escuro:\s*#FEFEFE/i,
    );
    await checkChartLinesContrast(page);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.reload();
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
    await expect(stats).toContainText('4.321');
    await checkChartLinesContrast(page);

    // CSV do período: download com o nome do Laravel, BOM e as duas seções.
    const csv = page.getByTestId('metrics-csv');
    await expect(csv).toHaveAttribute('href', /\/exportar\.csv\?dias=7$/);
    const downloading = page.waitForEvent('download');
    await csv.click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(
      new RegExp(
        `^metricas-relatorios-a-${tag}-nomedeclientemuitolongosemespaco.*-a-\\d{4}-\\d{2}-\\d{2}\\.csv$`,
      ),
    );
    const file = await download.path();
    const bytes = await readFile(file);
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = bytes.toString('utf8');
    expect(text).toContain(
      'data;conta;seguidores;alcance;impressoes;visitas_ao_perfil;cliques_no_site',
    );
    expect(text).toContain(`${utcDay(-1)};'@${seeded.username};4321;1530;;87;12`);
    expect(text).not.toContain('IGAAmet');

    // Troca de cliente sem recarregar: o "Ver" continua com o foco; B ainda não tem coleta.
    const selector = page.locator('#seletor-cliente');
    await waitForHydration(selector);
    await selector.selectOption(seeded.second.ulid);
    const ver = page.getByRole('button', { name: 'Ver', exact: true });
    await ver.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL((url) => url.searchParams.get('cliente') === seeded.second.ulid);
    await expect(page.getByTestId('metrics-empty')).toContainText(
      'A coleta roda diariamente às 04:10 UTC para contas conectadas.',
    );
    // O período escolhido vai junto.
    await expect(periods.getByRole('link', { name: '7 dias' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(selector).toHaveValue(seeded.second.ulid);
    await expectFocused(page, ver);
    await expectNoHorizontalOverflow(page);
    await expectContrast(
      page.getByTestId('metrics-empty').locator('p').first(),
      4.5,
      'título do vazio',
    );
    await expect(dashboard).toBeVisible();

    // "Voltar" desfaz a troca de cliente (formulário GET, TELAS-422): A volta com os números, a
    // lista acompanha o cliente da tela e o período continua o mesmo.
    await page.goBack();
    await expect(page).toHaveURL((url) => url.searchParams.get('cliente') !== seeded.second.ulid);
    await expect(stats).toContainText('4.321');
    await expect(selector).toHaveValue(seeded.first.ulid);
    await expect(periods.getByRole('link', { name: '7 dias' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expectFocusInside(page);
  });

  test('portal: o painel enxuto do primeiro vínculo, a troca para o outro cliente e nada técnico na tela', async ({
    page,
  }) => {
    const tag = suffix();
    const seeded = await seed(tag);
    await collect(seeded);
    const viewer = await clientUser({
      clientId: seeded.first.id,
      role: 'client_viewer',
      name: `Leitora ${tag}`,
      tag,
    });
    await withDatabase((db) =>
      db.query(
        `insert into client_user (client_id, user_id, role) values ($1, $2, 'client_viewer')`,
        [seeded.second.id, viewer.id],
      ),
    );
    await login(page, viewer.email);
    await expect(page).toHaveURL(/\/portal$/);
    await page.goto('/portal/relatorios');
    await expect(page.getByRole('heading', { name: 'Relatórios', exact: true })).toBeVisible();
    await expect(page.getByText('Como o perfil está indo')).toBeVisible();
    const stats = page.getByTestId('metrics-stats');
    await expect(stats).toContainText('4.321');
    await expect(page.getByTestId('metrics-range')).toContainText('horário de Brasília');
    await expect(page.getByTestId('metrics-top-posts')).toContainText(LONG_CAPTION);
    const body = page.locator('body');
    for (const technical of ['Exportar CSV', 'UTC', 'Gerar PDF', 'exportar.csv']) {
      await expect(body).not.toContainText(technical);
    }
    await expectNoHorizontalOverflow(page);
    await expectEveryTextFits(page.getByTestId('metrics-dashboard'));
    await checkDashboardContrast(page);

    const periods = page.getByTestId('metrics-periods');
    const month = periods.getByRole('link', { name: 'Mês atual' });
    await waitForHydration(month);
    await month.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL((url) => url.searchParams.get('periodo') === 'mes');
    await expect(month).toHaveAttribute('aria-current', 'page');
    await expectFocused(page, month);

    const selector = page.locator('#seletor-cliente');
    await waitForHydration(selector);
    await selector.selectOption(seeded.second.ulid);
    const ver = page.getByRole('button', { name: 'Ver', exact: true });
    await ver.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL((url) => url.searchParams.get('cliente') === seeded.second.ulid);
    await expect(page.getByTestId('portal-reports-client')).toContainText(`Relatorios B ${tag}`);
    await expect(page.getByTestId('metrics-empty')).toContainText(
      'Os números do Instagram chegam aqui todo dia de madrugada',
    );
    await expect(body).not.toContainText('UTC');
    await expectFocused(page, ver);
    await expectNoHorizontalOverflow(page);
    if (isMobile(page)) {
      await expectEveryTextFits(page.getByTestId('portal-reports-client'));
    }
  });
});
