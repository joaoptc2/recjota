import { createHash, randomInt } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { Redis } from 'ioredis';
import { ulid as newUlid } from 'ulid';
import { encryptForApp } from './app-crypto';
import { clientUser, expectFocusInside } from './approval-helpers';
import { textContrast } from './contrast-helpers';
import { agencyUser } from './dashboard-helpers';
import { expect, expectNoServiceWorker, login, test, waitForHydration } from './fixtures';
import {
  expectNoHorizontalOverflow,
  planningClient,
  SAO_PAULO,
  suffix,
  withDatabase,
} from './planning-helpers';
import { E2E_REDIS_URL, E2E_RUN_NAME, E2E_STORAGE_PATH } from './run-env';

/**
 * Relatório mensal em PDF de ponta a ponta (Fase D, passo D2; ARQUITETURA §28), no celular
 * (390 px) e no desktop. A agência pede o PDF de um mês: a lista mostra "Gerando…" na hora e,
 * sem recarregar, o item pronto quando o worker do e2e termina de gerar o PDF de verdade pelo
 * Chromium; o download sai com o nome do Laravel. O portal só lista e baixa. Cada teste grava os
 * próprios clientes e usuários (nomes longos sem espaço); os meses saem do relógio do teste no
 * fuso do cliente.
 */

const LONG = 'NomeDeClienteMuitoLongoSemEspaco'.repeat(3);
const MONTH_NAMES = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];

/** Mês (AAAA-MM) de hoje em São Paulo, deslocado de `offset` meses. */
function localMonth(offset: number): string {
  const [year, month] = new Intl.DateTimeFormat('en-CA', {
    timeZone: SAO_PAULO,
    year: 'numeric',
    month: '2-digit',
  })
    .format(new Date())
    .split('-')
    .map(Number);
  const index = (year ?? 2026) * 12 + (month ?? 1) - 1 + offset;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

const monthLabel = (month: string) =>
  `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]}/${month.slice(0, 4)}`;

/** Cliente com conta conectada e alguns dias de métrica no mês pedido. */
async function clientWithData(name: string, month: string) {
  const client = await planningClient(name, []);
  await withDatabase(async (db) => {
    const account = await db.query<{ id: string }>(
      `insert into social_accounts (ulid, client_id, platform, external_id, username, display_name,
         account_type, connection_status, access_token, token_expires_at, token_refreshed_at)
       values ($1, $2, 'instagram', $3, $4, $4, 'business', 'connected', $5,
         now() + interval '40 days', now() - interval '2 days') returning id`,
      [
        newUlid(),
        client.id,
        `1785${randomInt(100_000_000, 999_999_999)}`,
        `pdf_${suffix()}`,
        encryptForApp(`IGAApdf.${Buffer.from('{}').toString('base64url')}`),
      ],
    );
    const accountId = Number(account.rows[0]?.id);
    for (let day = 1; day <= 10; day += 1) {
      await db.query(
        `insert into metrics_account_daily (social_account_id, date, followers, reach, impressions,
           profile_views, website_clicks)
         values ($1, $2, $3, $4, null, 5, null)`,
        [accountId, `${month}-${String(day).padStart(2, '0')}`, 4000 + day * 10, 100 + day],
      );
    }
  });
  return client;
}

/** Relatório pronto gravado direto (registro + arquivo na pasta do e2e), como o worker deixa. */
async function readyReport(clientId: number, month: string): Promise<string> {
  const path = `clients/${clientId}/relatorios/${month}-${suffix().toLowerCase().slice(0, 12).padEnd(12, '0')}.pdf`;
  const absolute = join(E2E_STORAGE_PATH, path);
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, `%PDF-1.4\n${'relatorio e2e '.repeat(200)}\n%%EOF`);
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0));
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ ulid: string }>(
      `insert into reports (ulid, client_id, period_start, period_end, path, size_bytes, generated_at)
       values ($1, $2, $3, $4, $5, 2814, now()) returning ulid`,
      [newUlid(), clientId, `${month}-01`, lastDay.toISOString().slice(0, 10), path],
    );
    return String(rows[0]?.ulid);
  });
}

/**
 * Enche o limite de pedidos de PDF da pessoa (10 em 10 min, `RATE_LIMITS.reportGenerate`) direto
 * no Redis do e2e, como se ela tivesse acabado de pedir 10; devolve a limpeza.
 */
async function fillReportRateLimit(userId: number): Promise<() => Promise<void>> {
  const key = `${E2E_RUN_NAME}:rl:report-generate:${createHash('sha256').update(`user:${userId}`).digest('hex')}`;
  const redis = new Redis(E2E_REDIS_URL, { maxRetriesPerRequest: null });
  const now = Date.now();
  await redis.zadd(key, ...Array.from({ length: 10 }, (_, i) => [now, `e2e-${i}`]).flat());
  await redis.pexpire(key, 10 * 60_000);
  return async () => {
    await redis.del(key);
    await redis.quit();
  };
}

async function expectContrast(locator: Locator, what: string): Promise<void> {
  const ratio = await textContrast(locator);
  expect(ratio, `contraste de ${what}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
}

async function downloadPdf(page: Page, link: Locator): Promise<{ name: string; head: string }> {
  const downloading = page.waitForEvent('download');
  await link.click();
  const download = await downloading;
  const bytes = await readFile(await download.path());
  return { name: download.suggestedFilename(), head: bytes.subarray(0, 4).toString('latin1') };
}

test.describe('Relatórios em PDF', () => {
  test.setTimeout(120_000);
  // Sem o service worker: o `page.route` que segura (ou responde 401 à) conferência da lista não
  // pode ser contornado por ele; os testes que a seguram conferem com `expectNoServiceWorker`.
  test.use({ serviceWorkers: 'block' });

  test('agência: "Gerar PDF" mostra "Gerando…" e, sem recarregar, o PDF pronto que baixa com o nome do relatório; o foco não cai no body e os estados têm contraste', async ({
    page,
  }) => {
    const tag = suffix();
    const month = localMonth(-1);
    const label = monthLabel(month);
    const client = await clientWithData(`PDF A ${tag} ${LONG}`, month);
    const failedMonth = localMonth(-2);
    await withDatabase((db) =>
      db.query(
        `insert into report_requests (client_id, period_start, status, error_message, created_at,
           updated_at, finished_at)
         values ($1, $2, 'failed', $3, now(), now(), now())`,
        [
          client.id,
          `${failedMonth}-01`,
          'Não foi possível gerar o PDF agora. Tente de novo; se persistir, fale com o suporte.',
        ],
      ),
    );
    const user = await agencyUser('gestor', [client.id]);
    await login(page, user.email);
    await expect(page).toHaveURL(/\/painel$/);
    await page.goto(`/painel/relatorios?cliente=${client.ulid}`);

    const section = page.getByTestId('report-pdfs');
    await expect(section.getByRole('heading', { name: 'Relatórios em PDF' })).toBeVisible();
    const failed = section.locator(`[data-testid="report-item"][data-month="${failedMonth}"]`);
    await expect(failed).toHaveAttribute('data-state', 'failed');
    await expect(failed.getByTestId('report-detail')).toContainText('Tente de novo');
    await expectContrast(failed.getByTestId('report-detail'), 'falha (claro)');

    const select = section.getByLabel('Mês do PDF');
    const generate = section.getByRole('button', { name: 'Gerar PDF' });
    await waitForHydration(select);
    await waitForHydration(generate);
    await select.selectOption(month);
    // Marca na janela: some se a página recarregar.
    await page.evaluate(() => {
      (window as unknown as { __semRecarregar: boolean }).__semRecarregar = true;
    });

    // A conferência da lista fica presa até o "Gerando…" ser conferido (sem corrida com o
    // worker); depois segue normalmente.
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await expectNoServiceWorker(page);
    await page.route(`**/painel/relatorios/${client.ulid}/pdfs`, async (route) => {
      await held;
      await route.continue();
    });
    const item = section.locator(`[data-testid="report-item"][data-month="${month}"]`);
    try {
      await generate.click();
      await expect(item).toHaveAttribute('data-state', 'generating');
      await expect(item.getByTestId('report-detail')).toHaveText('Gerando…');
      await expect(section).toHaveAttribute('data-pending', 'true');
      await expect(section.getByTestId('report-notice')).toContainText(
        `Gerando o PDF de ${label}.`,
      );
      await expectFocusInside(page);
      // O formulário se reinicia depois da ação: o "Mês do PDF" continua no mês pedido.
      await expect(select).toHaveValue(month);
      await expectContrast(item.getByTestId('report-detail'), '"Gerando…"');
      await expectNoHorizontalOverflow(page);
      release();
    } finally {
      release();
      await page.unrouteAll({ behavior: 'wait' });
    }

    await expect(item).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
    await expect(section).toHaveAttribute('data-pending', 'false');
    await expect(section.getByTestId('report-notice')).toContainText(
      new RegExp(`Relatório de ${label} gerado \\(\\d+ KB\\)\\.`),
    );
    expect(
      await page.evaluate(
        () => (window as unknown as { __semRecarregar?: boolean }).__semRecarregar,
      ),
    ).toBe(true);
    // O aviso aparece uma vez só (no Laravel saía duas, no layout e na página: METRICAS-216).
    await expect(page.getByText(new RegExp(`Relatório de ${label} gerado`))).toHaveCount(1);
    await expectFocusInside(page);
    await expect(select).toHaveValue(month);
    await expect(item.getByTestId('report-detail')).toContainText('gerado ');
    await expectContrast(item.getByTestId('report-detail'), 'gerado em (claro)');
    await expectNoHorizontalOverflow(page);

    const pdf = await downloadPdf(page, item.getByRole('link', { name: `Baixar PDF de ${label}` }));
    expect(pdf.name).toMatch(
      new RegExp(`^relatorio-${month}-pdf-a-${tag.toLowerCase()}-nomedeclientemuitolongo.*\\.pdf$`),
    );
    expect(pdf.head).toBe('%PDF');

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await expect(item).toHaveAttribute('data-state', 'ready');
    await expectContrast(item.getByTestId('report-detail'), 'gerado em (escuro)');
    await expectContrast(failed.getByTestId('report-detail'), 'falha (escuro)');
    await expectNoHorizontalOverflow(page);
  });

  test('agência: depois de um erro do servidor o mês pedido continua no seletor; com a sessão expirada a conferência para com o aviso de entrar de novo', async ({
    page,
  }) => {
    const tag = suffix();
    const limitedMonth = localMonth(-3);
    const month = localMonth(-2);
    const client = await clientWithData(`PDF B ${tag} ${LONG}`, month);
    const user = await agencyUser('gestor', [client.id]);
    await login(page, user.email);
    await expect(page).toHaveURL(/\/painel$/);
    await page.goto(`/painel/relatorios?cliente=${client.ulid}`);

    const section = page.getByTestId('report-pdfs');
    const notice = section.getByTestId('report-notice');
    const select = section.getByLabel('Mês do PDF');
    const generate = section.getByRole('button', { name: 'Gerar PDF' });
    await waitForHydration(select);
    await waitForHydration(generate);
    await expect(select).toHaveValue(localMonth(0));

    // Limite de pedidos estourado: o erro volta e o seletor fica no mês escolhido.
    const clearLimit = await fillReportRateLimit(user.id);
    try {
      await select.selectOption(limitedMonth);
      await generate.click();
      await expect(notice).toContainText('Muitos PDFs pedidos em pouco tempo. Aguarde');
      await expect(select).toHaveValue(limitedMonth);
      await expectFocusInside(page);
      await expectContrast(notice.getByText(/Muitos PDFs pedidos/), 'erro do pedido');
      await expectNoHorizontalOverflow(page);
    } finally {
      await clearLimit();
    }

    // Sessão expirada durante a geração: a conferência recebe 401 e para, com o que fazer.
    let polls = 0;
    await expectNoServiceWorker(page);
    await page.route(`**/painel/relatorios/${client.ulid}/pdfs`, async (route) => {
      polls += 1;
      await route.fulfill({ status: 401, body: '' });
    });
    try {
      await select.selectOption(month);
      await generate.click();
      const item = section.locator(`[data-testid="report-item"][data-month="${month}"]`);
      await expect(item).toHaveAttribute('data-state', 'generating');
      await expect(select).toHaveValue(month);
      await expect(notice).toContainText(
        'Sua sessão expirou e a lista parou de se atualizar. Entre de novo para ver se o PDF ficou pronto.',
      );
      await expect(section).toHaveAttribute('data-polling', 'off');
      expect(polls).toBe(1);
      await expectFocusInside(page);
      await expectContrast(notice.getByText(/Sua sessão expirou/), 'sessão expirada');
      await expectNoHorizontalOverflow(page);
    } finally {
      await page.unrouteAll({ behavior: 'wait' });
    }
  });

  test('portal: só a lista para baixar (sem "Gerar PDF"), o vazio diz quando chega e nada passa da largura', async ({
    page,
  }) => {
    const tag = suffix();
    const month = localMonth(-1);
    const label = monthLabel(month);
    const first = await planningClient(`PDF Portal ${tag} ${LONG}`, []);
    const second = await planningClient(`PDF Vazio ${tag} ${LONG}`, []);
    await readyReport(first.id, month);
    const user = await clientUser({
      clientId: first.id,
      role: 'client_admin',
      name: `Aprovadora ${tag}`,
      tag,
    });
    await withDatabase((db) =>
      db.query(
        `insert into client_user (client_id, user_id, role) values ($1, $2, 'client_admin')`,
        [second.id, user.id],
      ),
    );
    await login(page, user.email);
    await expect(page).toHaveURL(/\/portal/);
    await page.goto(`/portal/relatorios?cliente=${first.ulid}`);

    const section = page.getByTestId('report-pdfs');
    await expect(section.getByRole('heading', { name: 'Relatórios em PDF' })).toBeVisible();
    const item = section.locator(`[data-testid="report-item"][data-month="${month}"]`);
    await expect(item).toContainText(label);
    await expect(page.getByRole('button', { name: 'Gerar PDF' })).toHaveCount(0);
    await expect(page.getByText('Mês do PDF')).toHaveCount(0);
    await expectContrast(item.getByTestId('report-detail'), 'gerado em (portal)');
    await expectNoHorizontalOverflow(page);
    const pdf = await downloadPdf(page, item.getByRole('link', { name: `Baixar PDF de ${label}` }));
    expect(pdf.name).toMatch(
      new RegExp(
        `^relatorio-${month}-pdf-portal-${tag.toLowerCase()}-nomedeclientemuitolongo.*\\.pdf$`,
      ),
    );
    expect(pdf.head).toBe('%PDF');

    await page.goto(`/portal/relatorios?cliente=${second.ulid}`);
    await expect(section.getByTestId('report-empty')).toContainText(
      'Nenhum relatório gerado ainda',
    );
    await expect(section.getByTestId('report-empty')).toContainText(
      'O relatório do mês chega por e-mail no dia 1 e fica guardado aqui.',
    );
    await expectContrast(section.getByTestId('report-empty').locator('p').first(), 'vazio');
    await expectNoHorizontalOverflow(page);
  });
});
