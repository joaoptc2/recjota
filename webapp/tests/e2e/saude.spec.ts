import { randomInt } from 'node:crypto';
import { mkdir, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Locator, Page } from '@playwright/test';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import pg from 'pg';
import { ulid as newUlid } from 'ulid';
import { expectFocusInside } from './approval-helpers';
import { textContrast } from './contrast-helpers';
import { DEMO, expect, login, test, waitForHydration } from './fixtures';
import {
  expectNoHorizontalOverflow,
  planningClient,
  suffix,
  withDatabase,
} from './planning-helpers';
import {
  E2E_BACKUP_PATH,
  E2E_OWNER_DATABASE_URL,
  E2E_REDIS_URL,
  E2E_RUN_NAME,
  E2E_STORAGE_PATH,
} from './run-env';

/**
 * Saúde do sistema em Configurações (Fase D, passo D3a; ARQUITETURA §29), no celular (390 px) e
 * no desktop, contra o servidor standalone e o worker do e2e:
 *
 * - o batimento é o do worker de verdade (o spec enfileira o job `heartbeat` e espera a linha);
 * - o job falhado também: um job com nome desconhecido (longo, sem espaço) que o worker recusa;
 *   "Tentar de novo" mostra o retorno no topo e o foco não cai no `<body>`;
 * - o backup é um arquivo falso gravado na pasta de backups do e2e (`BACKUP_PATH` por porta),
 *   antigo de propósito (o aviso vermelho de backup velho), e o download sai com o nome e o tipo;
 * - uma conta conectada (cliente e @ longos, sem espaço) com o token vencendo em 2 dias: a lista
 *   "Tokens que vencem em 7 dias" quebra o texto sem alargar a tela e o "vence em" âmbar e o link
 *   têm contraste nos dois temas;
 * - no desktop, num teste próprio, os avisos do worker que nunca bateu (âmbar) e do worker parado
 *   (vermelho);
 * - a publicação suspensa pela lista do `posts:before-restore` (pendente e ilegível): o aviso
 *   vermelho com o comando, nos dois temas;
 * - as linhas "Galerias" (prévias presas e .zip guardados) e "Espaço em disco" (porcentagem do
 *   volume do STORAGE_PATH, Fase 2) aparecem no mesmo teste do batimento;
 * - gestor e criador recebem 403 na página e no download.
 *
 * Os dois projetos (e as repetições de `--repeat-each`) rodam ao mesmo tempo no mesmo banco e
 * Redis: cada um cria o próprio job, cliente e conta (sufixo aleatório; `external_id` também), e
 * o backup é o mesmo arquivo (gravado de forma atômica). A linha do batimento é uma só no banco:
 * quem a apaga ou envelhece (o teste dos avisos) e quem confere o batimento recente seguram a
 * mesma trava do Postgres (`withHeartbeatLock`), e o teste dos avisos devolve um batimento novo
 * antes de soltá-la. Dentro da trava, só o worker mexe na linha (sempre com um batimento novo):
 * por isso os avisos ficam num `toPass` que apaga ou envelhece de novo a cada tentativa.
 */

const BACKUP_NAME = 'recjota-20200105-023000.sql.gz';
const BACKUP_BODY = gzipSync(Buffer.from('-- dump falso do e2e\nselect 1;\n'));

function connection(): Redis {
  return new Redis(E2E_REDIS_URL, { maxRetriesPerRequest: null });
}

function queue(name: string, redis: Redis): Queue {
  return new Queue(name, { connection: redis, prefix: `${E2E_RUN_NAME}:bull` });
}

/**
 * Trava do Postgres (de sessão, numa conexão própria) em volta de quem mexe ou confere a linha
 * única do batimento: a outra instância do spec (o outro projeto ou outra repetição) espera em
 * vez de apagar a linha no meio da conferência. Chave própria do e2e (o batimento do worker usa
 * outra, de transação).
 */
async function withHeartbeatLock<T>(work: () => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: E2E_OWNER_DATABASE_URL });
  await client.connect();
  try {
    await client.query("select pg_advisory_lock(hashtextextended('e2e:saude:batimento', 0))");
    return await work();
  } finally {
    await client.end();
  }
}

/** Trava do Postgres com chave própria (a lista de restauração é um arquivo só no volume do e2e). */
async function withLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: E2E_OWNER_DATABASE_URL });
  await client.connect();
  try {
    await client.query('select pg_advisory_lock(hashtextextended($1, 0))', [key]);
    return await work();
  } finally {
    await client.end();
  }
}

/** Enfileira o batimento (fila própria `system`) e espera o worker do e2e gravá-lo. */
async function beatNow(): Promise<void> {
  const redis = connection();
  const system = queue('system', redis);
  try {
    const before = new Date();
    await system.add('heartbeat', {}, { attempts: 1, removeOnComplete: true });
    await expect
      .poll(
        () =>
          withDatabase(async (db) => {
            const { rows } = await db.query<{ last_run_at: Date | null }>(
              "select last_run_at from system_heartbeats where name = 'scheduler'",
            );
            const last = rows[0]?.last_run_at;
            return last instanceof Date && last.getTime() >= before.getTime() - 1_000;
          }),
        { timeout: 30_000 },
      )
      .toBe(true);
  } finally {
    await system.close();
    await redis.quit();
  }
}

/**
 * Conta do Instagram conectada com o token vencendo em 2 dias, num cliente próprio do teste: nome
 * do cliente e @ longos e sem espaço (o pior caso da quebra de linha a 390 px).
 */
async function expiringAccount(tag: string): Promise<{ handle: string; clientName: string }> {
  const clientName = `Cliente${tag}${'NomeComercialSemEspaco'.repeat(5)}`;
  const username = `vence_${tag}_${'perfil'.repeat(12)}`;
  const client = await planningClient(clientName, []);
  await withDatabase((db) =>
    db.query(
      `insert into social_accounts (ulid, client_id, platform, external_id, username, display_name,
         account_type, connection_status, token_expires_at, token_refreshed_at)
       values ($1, $2, 'instagram', $3, $4, $4, 'business', 'connected',
         now() + interval '2 days', now() - interval '1 day')`,
      // `external_id` é único por plataforma: aleatório, com o sufixo do teste (nunca colide com
      // a outra instância do spec no mesmo milissegundo).
      [newUlid(), client.id, `1785${randomInt(1e9, 9e9)}${Number.parseInt(tag, 16)}`, username],
    ),
  );
  return { handle: `@${username}`, clientName };
}

/** Um job que o worker recusa (nome desconhecido) e fica na lista de falhados. */
async function failedJob(name: string): Promise<string> {
  const redis = connection();
  const defaults = queue('default', redis);
  try {
    const job = await defaults.add(
      name,
      { token: 'IGAAsegredoQueNuncaApareceNaTela1234567890' },
      { attempts: 1, removeOnFail: { age: 3600 } },
    );
    await expect
      .poll(async () => (await defaults.getJob(String(job.id)))?.getState(), { timeout: 30_000 })
      .toBe('failed');
    return String(job.id);
  } finally {
    await defaults.close();
    await redis.quit();
  }
}

/** O backup falso (gravação atômica: o outro projeto nunca lê pela metade), de 2020. */
async function fakeBackup(): Promise<void> {
  const temporary = join(E2E_BACKUP_PATH, `.parcial-${suffix()}`);
  await writeFile(temporary, BACKUP_BODY);
  // 15:00 UTC = 12:00 em São Paulo (o fuso do owner do seed): a data sai no fuso de quem abriu.
  const old = new Date('2020-01-05T15:00:00Z');
  await utimes(temporary, old, old);
  await rename(temporary, join(E2E_BACKUP_PATH, BACKUP_NAME));
}

async function expectContrast(locator: Locator, what: string): Promise<void> {
  const ratio = await textContrast(locator);
  expect(ratio, `contraste de ${what}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
}

async function openSettings(page: Page): Promise<Locator> {
  await page.goto('/painel/configuracoes');
  const section = page.getByTestId('system-health');
  await expect(section.getByRole('heading', { name: 'Saúde do sistema' })).toBeVisible();
  return section;
}

test.describe('Saúde do sistema', () => {
  test.setTimeout(120_000);

  test('owner vê o batimento do worker, um job falhado com "Tentar de novo" e o backup para baixar; nada alarga a tela e os estados têm contraste', async ({
    page,
  }) => {
    const tag = suffix();
    const jobName = `e2e-falha-${tag}-${'NomeDeJobMuitoLongoSemEspaco'.repeat(3)}`;
    const jobId = await failedJob(jobName);
    await fakeBackup();
    const expiring = await expiringAccount(tag);

    await login(page, DEMO.owner.email);
    await expect(page).toHaveURL(/\/painel$/);

    // Batimento recente: horário (HH:mm) no fuso de quem abriu, sem "nunca". Bater, abrir e
    // conferir ficam dentro da trava do batimento: o teste dos avisos (que apaga e envelhece a
    // linha) não roda no meio.
    const section = await withHeartbeatLock(async () => {
      await beatNow();
      const opened = await openSettings(page);
      const heartbeat = opened.getByTestId('heartbeat-stat');
      await expect(heartbeat).toContainText('Último batimento do worker');
      await expect(heartbeat).toContainText(/\d{2}:\d{2}/);
      await expect(heartbeat).not.toContainText('nunca');
      await expect(opened.getByTestId('worker-stopped')).toHaveCount(0);
      await expect(opened.getByTestId('worker-never')).toHaveCount(0);
      return opened;
    });

    // O job falhado: nome, erro limpo e fila; nunca o payload.
    const item = section.getByTestId('failed-job').filter({ hasText: jobName });
    await expect(item).toBeVisible();
    await expect(item).toContainText('Job desconhecido');
    await expect(item).toContainText('· fila default');
    await expect(section).not.toContainText('IGAAsegredoQueNuncaApareceNaTela1234567890');
    await expectContrast(item.locator('p.text-rose-700'), 'erro do job (claro)');

    // Backup velho: o aviso vermelho e a linha para baixar.
    const stale = section.getByTestId('backup-stale');
    await expect(stale).toContainText('Último backup 05/01/2020 12:00 — há mais de um dia');
    await expect(stale).toContainText('docker compose ps backup');
    await expectContrast(stale, 'backup velho (claro)');
    const file = section.getByTestId('backup-file').filter({ hasText: BACKUP_NAME });
    await expect(file).toContainText('KB');

    // Galerias e espaço em disco (Fase 2, ESPEC A.17): as prévias presas e os .zip guardados, e o
    // uso do volume dos arquivos (STORAGE_PATH) em porcentagem, com "{usado} usados de {total}".
    const galleriesCard = section.getByTestId('galleries-health');
    await expect(galleriesCard).toContainText('Galerias');
    await expect(galleriesCard).toContainText(/Prévias aguardando há mais de 15 min: \d+/);
    await expect(galleriesCard).toContainText(/Arquivos \.zip guardados: \d+ \([\d.,]+ MB\)/);
    const disk = section.getByTestId('disk-stat');
    await expect(disk).toContainText('Espaço em disco');
    await expect(disk).toContainText(/\d{1,3}%/);
    await expect(disk).toContainText(/[\d.,]+ GB usados de [\d.,]+ GB/);

    // Tokens que vencem em 7 dias: o @ e o cliente (longos, sem espaço) quebram sem alargar a
    // tela; "vence em 2 dia(s)" em âmbar e o link para a saúde das integrações.
    await expect(
      section.getByRole('heading', { name: 'Tokens que vencem em 7 dias' }),
    ).toBeVisible();
    const token = section.getByTestId('expiring-token').filter({ hasText: expiring.handle });
    await expect(token).toBeVisible();
    await expect(token).toContainText(expiring.clientName);
    await expect(token).toContainText('vence em 2 dia(s)');
    const due = token.locator('span.text-amber-700');
    await expect(due).toHaveText('vence em 2 dia(s)');
    await expectContrast(due, 'vence em (claro)');
    const healthLink = section.getByRole('link', { name: 'Abrir saúde das integrações' });
    await expect(healthLink).toHaveAttribute('href', '/painel/integracoes');
    await expectContrast(healthLink, 'link da saúde das integrações (claro)');
    const tokenBox = await token.boundingBox();
    const viewport = page.viewportSize();
    expect(tokenBox).not.toBeNull();
    expect((tokenBox?.x ?? 0) + (tokenBox?.width ?? 0)).toBeLessThanOrEqual(viewport?.width ?? 0);
    await expectNoHorizontalOverflow(page);

    // Download: nome do arquivo e o conteúdo gzip de verdade.
    const downloading = page.waitForEvent('download');
    await file.getByRole('link', { name: `Baixar ${BACKUP_NAME}` }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe(BACKUP_NAME);
    expect((await readFile(await download.path())).equals(BACKUP_BODY)).toBe(true);
    const response = await page.request.get(
      `/painel/configuracoes/backups/${encodeURIComponent(BACKUP_NAME)}`,
    );
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toBe('application/gzip');
    expect(response.headers()['cache-control']).toBe('private, no-store');
    expect(response.headers()['content-disposition']).toContain(`filename="${BACKUP_NAME}"`);
    const missing = await page.request.get(
      '/painel/configuracoes/backups/recjota-20200101-000000.sql.gz',
    );
    expect(missing.status()).toBe(404);
    expect(await missing.text()).toContain('Este backup não existe mais no servidor.');

    // "Tentar de novo": o retorno no topo, a lista relida e o foco num elemento da página.
    // O nome acessível leva o nome do job ("Tentar de novo : <job>"), para leitor de tela.
    const retry = item.getByRole('button', { name: /^Tentar de novo\s*:\s*e2e-falha-/ });
    await waitForHydration(retry);
    await retry.click();
    await expect(
      page.getByText(`Job ${jobName} (${jobId}) devolvido à fila default.`),
    ).toBeVisible();
    await expectFocusInside(page);
    await expectNoHorizontalOverflow(page);

    // Tema escuro: os mesmos estados com contraste.
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await expectContrast(section.getByTestId('backup-stale'), 'backup velho (escuro)');
    const again = section.getByTestId('failed-job').filter({ hasText: jobName });
    // O worker recusa o job de novo: ele volta para a lista.
    await expect(async () => {
      await page.reload();
      await expect(again).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 30_000 });
    await expectContrast(again.locator('p.text-rose-700'), 'erro do job (escuro)');
    const darkToken = section.getByTestId('expiring-token').filter({ hasText: expiring.handle });
    await expectContrast(darkToken.locator('span.text-amber-700'), 'vence em (escuro)');
    await expectContrast(
      section.getByRole('link', { name: 'Abrir saúde das integrações' }),
      'link da saúde das integrações (escuro)',
    );
    await expectNoHorizontalOverflow(page);
  });

  test('worker que nunca bateu (aviso âmbar) e worker parado (aviso vermelho), nos dois temas, com contraste e sem alargar a tela', async ({
    page,
  }, testInfo) => {
    // Um projeto basta: a linha do batimento é global e os avisos não mudam com a largura.
    test.skip(testInfo.project.name !== 'desktop', 'avisos do worker: só no desktop');
    await login(page, DEMO.owner.email);
    await expect(page).toHaveURL(/\/painel$/);
    const section = await openSettings(page);
    const never = section.getByTestId('worker-never');
    const stopped = section.getByTestId('worker-stopped');

    await withHeartbeatLock(async () => {
      try {
        // Nunca bateu (instalação nova): o aviso âmbar próprio, sem o "há mais de 20 minutos".
        // Apagar, recarregar e medir no mesmo `toPass`: se o worker bater no meio, recomeça.
        for (const [scheme, label] of [
          ['light', 'claro'],
          ['dark', 'escuro'],
        ] as const) {
          await page.emulateMedia({ colorScheme: scheme });
          await expect(async () => {
            await withDatabase((db) =>
              db.query("delete from system_heartbeats where name = 'scheduler'"),
            );
            await page.reload();
            await expect(never).toBeVisible({ timeout: 1_000 });
            await expect(never).toContainText('O worker ainda não registrou nenhum batimento.', {
              timeout: 1_000,
            });
            await expect(stopped).toHaveCount(0, { timeout: 1_000 });
            await expect(section.getByTestId('heartbeat-stat')).toContainText('nunca', {
              timeout: 1_000,
            });
            await expectContrast(
              never.locator('p').first(),
              `worker sem batimento: título (${label})`,
            );
            await expectContrast(
              never.locator('p').nth(1),
              `worker sem batimento: texto (${label})`,
            );
          }).toPass({ timeout: 30_000 });
          await expectNoHorizontalOverflow(page);
        }

        for (const [scheme, label] of [
          ['light', 'claro'],
          ['dark', 'escuro'],
        ] as const) {
          await page.emulateMedia({ colorScheme: scheme });
          await expect(async () => {
            // Grava (ou cria, depois do "nunca bateu" acima) um batimento de 45 min atrás.
            await withDatabase((db) =>
              db.query(
                `insert into system_heartbeats (name, last_run_at)
                 values ('scheduler', now() - interval '45 minutes')
                 on conflict (name) do update set last_run_at = excluded.last_run_at`,
              ),
            );
            await page.reload();
            await expect(stopped).toBeVisible({ timeout: 1_000 });
            await expect(stopped).toContainText('O worker não bate há mais de 20 minutos.', {
              timeout: 1_000,
            });
            await expect(never).toHaveCount(0, { timeout: 1_000 });
            await expectContrast(stopped.locator('p').first(), `worker parado: título (${label})`);
            await expectContrast(stopped.locator('p').nth(1), `worker parado: texto (${label})`);
          }).toPass({ timeout: 30_000 });
          await expectNoHorizontalOverflow(page);
        }
      } finally {
        // Devolve um batimento novo antes de soltar a trava.
        await beatNow();
      }
    });
  });

  test('publicação suspensa pela lista do posts:before-restore (pendente e ilegível): o aviso vermelho vem antes do batimento, com o comando a rodar, nos dois temas, com contraste e sem alargar a tela', async ({
    page,
  }) => {
    // A lista é um arquivo só no volume do e2e: as duas instâncias do spec (celular e desktop)
    // gravam, conferem e apagam dentro da mesma trava, e o arquivo sai no `finally` (enquanto
    // existe, o despachante global do worker do e2e fica suspenso; nenhum spec depende dele).
    const file = join(E2E_STORAGE_PATH, 'manutencao', 'lista-restauracao.json');
    const pending = {
      format: 1,
      point: '2026-12-05T08:30:00.000Z',
      pointLabel: '2026-12-05 08:30 UTC',
      desde: 'recjota-20261205-083000.sql.gz',
      createdAt: '2026-12-05T10:00:00.000Z',
      published: [],
      changed: [],
      appliedAt: null,
    };
    await login(page, DEMO.owner.email);
    await expect(page).toHaveURL(/\/painel$/);
    await withLock('e2e:saude:lista-restauracao', async () => {
      try {
        await mkdir(dirname(file), { recursive: true });
        for (const [content, command, cause] of [
          [
            JSON.stringify(pending),
            'docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:after-restore --desde=recjota-20261205-083000.sql.gz',
            'posts:before-restore (2026-12-05 08:30 UTC) ainda não foi aplicada',
          ],
          [
            '{"format": 1, "danificada": ',
            'docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due',
            'está ilegível',
          ],
        ] as const) {
          await writeFile(file, content);
          for (const [scheme, label] of [
            ['light', 'claro'],
            ['dark', 'escuro'],
          ] as const) {
            await page.emulateMedia({ colorScheme: scheme });
            const section = await openSettings(page);
            const alert = section.getByTestId('publishing-suspended');
            await expect(alert).toBeVisible();
            await expect(alert).toContainText(
              'A publicação está suspensa: nenhum post sai pelo worker.',
            );
            await expect(alert).toContainText(cause);
            await expect(alert.locator('code')).toHaveText(command);
            const before = await alert.evaluate((element) => {
              const stat = document.querySelector('[data-testid="heartbeat-stat"]');
              return stat !== null && (element.compareDocumentPosition(stat) & 4) !== 0;
            });
            expect(before, 'o aviso vem antes do batimento').toBe(true);
            await expectContrast(
              alert.locator('p').first(),
              `publicação suspensa: título (${label})`,
            );
            await expectContrast(
              alert.locator('p').nth(1),
              `publicação suspensa: texto (${label})`,
            );
            await expectContrast(alert.locator('code'), `publicação suspensa: comando (${label})`);
            await expectNoHorizontalOverflow(page);
          }
        }
      } finally {
        await rm(file, { force: true });
      }
      // Ainda dentro da trava: fora dela, a outra instância (celular/desktop) já pode ter gravado o
      // arquivo de novo, e a tela mostraria o aviso dela (lição 1, sem corrida).
      await page.emulateMedia({ colorScheme: 'light' });
      const cleared = await openSettings(page);
      await expect(cleared.getByTestId('publishing-suspended')).toHaveCount(0);
    });
  });

  test('gestor e criador: 403 na página e no download do backup; o backup não vaza', async ({
    page,
  }) => {
    await fakeBackup();
    for (const email of [DEMO.gestor.email, DEMO.criador.email]) {
      await page.context().clearCookies();
      await login(page, email);
      await expect(page).toHaveURL(/\/painel$/);
      const settings = await page.goto('/painel/configuracoes');
      expect(settings?.status(), email).toBe(403);
      await expect(page).toHaveTitle('Você não tem acesso a isto — Agência Demo');
      await expect(page.getByTestId('system-health')).toHaveCount(0);
      const download = await page.request.get(
        `/painel/configuracoes/backups/${encodeURIComponent(BACKUP_NAME)}`,
      );
      expect(download.status(), email).toBe(403);
      expect(download.headers()['content-type']).toContain('text/html');
      expect(await download.text()).not.toContain('select 1');
      const page403 = await page.goto(`/painel/configuracoes/backups/${BACKUP_NAME}`);
      expect(page403?.status()).toBe(403);
      await expect(page.getByRole('heading', { name: 'Você não tem acesso a isto' })).toBeVisible();
      await expectNoHorizontalOverflow(page);
    }
  });
});
