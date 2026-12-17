import { randomBytes, randomInt } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import sharp from 'sharp';
import { ulid as newUlid } from 'ulid';
import { encryptForApp } from './app-crypto';
import { clientUser, expectFocusInside } from './approval-helpers';
import { textContrast } from './contrast-helpers';
import { agencyUser } from './dashboard-helpers';
import { expect, login, test, waitForHydration } from './fixtures';
import {
  expectNoHorizontalOverflow,
  planningClient,
  suffix,
  withDatabase,
} from './planning-helpers';
import { E2E_FAKE_APIS_PORT, E2E_REDIS_URL, E2E_RUN_NAME, E2E_STORAGE_PATH } from './run-env';

/**
 * Motor de publicação de ponta a ponta (Fase C, passo C2; ARQUITETURA, seção 25), no celular e
 * no desktop, com o servidor e o worker do e2e e o servidor falso da Graph API
 * (scripts/e2e-fake-apis.mjs), que baixa a mídia pela URL `/m/<token>` como a Meta faria e
 * anota os cabeçalhos do download.
 *
 * Sem corrida com o despachante: o worker do e2e roda o agendador de minuto em minuto, que pega
 * TODO post vencido (inclusive os da outra instância, em paralelo). Por isso o post nasce com a
 * data no futuro e só vence imediatamente antes da rodada do motor (`runEngine`), que põe na
 * fila o `create-container` só deste post (em vez do despachante global) e adianta a checagem
 * de status que o motor deixa com 60 s de atraso. Estado transitório de post vencido
 * ("Agendado" logo depois do "Publicar de novo") nunca é afirmado.
 */

const RETRY_QUEUED =
  'Post de volta à fila de publicação: ele sai na próxima rodada do motor, em até um minuto. Acompanhe a situação nesta página.';

type Scenario = { fail?: 'container'; msg?: string; quota?: number };

function tokenFor(scenario: Scenario): string {
  return `IGAApub.${Buffer.from(JSON.stringify(scenario)).toString('base64url')}`;
}

interface Publishable {
  postId: number;
  postUlid: string;
  accountId: number;
  username: string;
  fileSize: number;
}

/**
 * Conta conectada com o token do cenário, imagem de verdade no disco e post aprovado para
 * amanhã: nenhum despachante o pega antes de `runEngine` o vencer.
 */
async function publishablePost(seed: {
  clientId: number;
  authorId: number;
  scenario: Scenario;
  caption: string;
  username?: string;
}): Promise<Publishable> {
  const username = seed.username ?? `pub_${suffix()}`;
  const mediaUlid = newUlid();
  const relative = `clients/${seed.clientId}/midia/${mediaUlid}-original.jpg`;
  const file = join(E2E_STORAGE_PATH, relative);
  await mkdir(dirname(file), { recursive: true });
  const content = await sharp({
    create: {
      width: 320,
      height: 400,
      channels: 3,
      background: { r: randomInt(0, 255), g: 90, b: 40 },
    },
  })
    .jpeg()
    .toBuffer();
  await writeFile(file, content);
  return withDatabase(async (db) => {
    const account = await db.query<{ id: string }>(
      `insert into social_accounts (ulid, client_id, platform, external_id, username, display_name,
         account_type, connection_status, access_token, token_expires_at, token_refreshed_at)
       values ($1, $2, 'instagram', $3, $4, $4, 'business', 'connected', $5,
         now() + interval '40 days', now() - interval '2 days') returning id`,
      [
        newUlid(),
        seed.clientId,
        `1784${randomInt(100_000_000, 999_999_999)}`,
        username,
        encryptForApp(tokenFor(seed.scenario)),
      ],
    );
    const accountId = Number(account.rows[0]?.id);
    const postUlid = newUlid();
    const post = await db.query<{ id: string }>(
      `insert into posts (ulid, client_id, type, caption, scheduled_at, status, approval_status,
         approved_version, current_version, social_account_id, created_by)
       values ($1, $2, 'feed_image', $3, now() + interval '1 day', 'approved', 'approved', 1, 1,
         $4, $5) returning id`,
      [postUlid, seed.clientId, seed.caption, accountId, seed.authorId],
    );
    const postId = Number(post.rows[0]?.id);
    const media = await db.query<{ id: string }>(
      `insert into media_assets (ulid, client_id, source, filename, mime_type, size_bytes, width,
         height, checksum, local_path, processing_status)
       values ($1, $2, 'upload', $3, 'image/jpeg', $4, 320, 400, $5, $6, 'ready') returning id`,
      [
        mediaUlid,
        seed.clientId,
        `capa-${mediaUlid}.jpg`,
        content.length,
        randomBytes(32).toString('hex'),
        relative,
      ],
    );
    await db.query(
      'insert into post_media (post_id, media_asset_id, position) values ($1, $2, 0)',
      [postId, Number(media.rows[0]?.id)],
    );
    return { postId, postUlid, accountId, username, fileSize: content.length };
  });
}

interface PostState {
  status: string;
  currentVersion: number;
  publishAttempts: number;
  lastError: string | null;
  lastErrorIsPermanent: boolean;
  lockedAt: Date | null;
}

async function stateOf(postId: number): Promise<PostState> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{
      status: string;
      current_version: number;
      publish_attempts: number;
      last_error: string | null;
      last_error_is_permanent: boolean;
      locked_at: Date | null;
    }>(
      `select status, current_version, publish_attempts, last_error, last_error_is_permanent,
         locked_at from posts where id = $1`,
      [postId],
    );
    const row = rows[0];
    if (row === undefined) {
      throw new Error(`post ${postId} sumiu`);
    }
    return {
      status: row.status,
      currentVersion: row.current_version,
      publishAttempts: row.publish_attempts,
      lastError: row.last_error,
      lastErrorIsPermanent: row.last_error_is_permanent,
      lockedAt: row.locked_at,
    };
  });
}

async function statusOf(postId: number): Promise<string> {
  return (await stateOf(postId)).status;
}

/**
 * Uma rodada do motor no worker do e2e: vence o post (aprovado ou agendado com data futura vai
 * para o minuto anterior), põe na fila o `create-container` dele, na versão atual — o mesmo job
 * que o despachante enfileiraria —, e, até o post chegar ao status esperado, adianta a checagem
 * de status dele (o job com 60 s de atraso). O agendador do worker pode pegar o mesmo post ao
 * mesmo tempo: a trava de passo e o lock de publicação fazem do segundo job um "nada a fazer".
 */
async function runEngine(postId: number, expected: string): Promise<void> {
  const version = await withDatabase(async (db) => {
    const { rows } = await db.query<{ current_version: number }>(
      `update posts set scheduled_at = date_trunc('minute', now()) - interval '1 minute'
         where id = $1 and status in ('approved', 'scheduled') and scheduled_at > now()
         returning current_version`,
      [postId],
    );
    if (rows[0] !== undefined) {
      return rows[0].current_version;
    }
    return (await stateOf(postId)).currentVersion;
  });
  const connection = new Redis(E2E_REDIS_URL, { maxRetriesPerRequest: null });
  const queue = new Queue('publishing', { connection, prefix: `${E2E_RUN_NAME}:bull` });
  try {
    await queue.add(
      'create-container',
      { postId, version },
      { attempts: 1, removeOnComplete: true, removeOnFail: true },
    );
    await expect
      .poll(
        async () => {
          for (const job of await queue.getDelayed()) {
            if ((job.data as { postId?: number }).postId === postId) {
              await job.promote().catch(() => undefined);
            }
          }
          return statusOf(postId);
        },
        { timeout: 45_000, intervals: [250, 500, 1_000] },
      )
      .toBe(expected);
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
        const elements = [root, ...Array.from(root.querySelectorAll('p, a, div, h2'))];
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

async function openPost(page: Page, ulid: string): Promise<void> {
  await page.goto(`/painel/posts/${ulid}`);
  await expect(page.getByRole('heading', { name: 'Post', exact: true })).toBeVisible();
}

test.describe('Motor de publicação', () => {
  // Duas rodadas do motor no worker (com a checagem adiantada) cabem com folga em 2 min.
  test.setTimeout(120_000);

  test('post aprovado chega a Publicado com "Ver no Instagram"; a Meta baixa o original por /m/; Saúde mostra a chamada e a cota; o portal só vê o status', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente Pub ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const seeded = await publishablePost({
      clientId: client.id,
      authorId: gestor.id,
      scenario: {},
      caption: `Legenda ${'semespaco'.repeat(30)} #cafe`,
    });
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await openPost(page, seeded.postUlid);
    await expect(
      page.getByTestId('post-status').getByText('Aprovado', { exact: true }).first(),
    ).toBeVisible();
    await expect(page.getByTestId('post-publication')).toHaveCount(0);

    await runEngine(seeded.postId, 'published');
    await page.reload();
    const section = page.getByTestId('post-publication');
    await expect(section.getByRole('heading', { name: 'Publicação no Instagram' })).toBeVisible();
    const link = section.getByRole('link', { name: /Ver no Instagram/ });
    await expect(link).toHaveAttribute('href', /^https:\/\/www\.instagram\.com\/p\/E2E\d+\/$/);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(await textContrast(link)).toBeGreaterThanOrEqual(4.5);
    await expectNoHorizontalOverflow(page);
    await expectEveryTextFits(section);

    // A "Meta" baixou o original inteiro pela URL assinada. Sem `Content-Length`: o Next o
    // descarta da resposta de route handler e manda em partes (limitação conhecida; só a
    // publicação real confirma se a Meta aceita — PENDENCIAS, ARQUITETURA seções 17 e 25).
    const downloads = (await (
      await page.request.get(`http://127.0.0.1:${E2E_FAKE_APIS_PORT}/__downloads`)
    ).json()) as Array<{
      url: string;
      status: number;
      contentLength: string | null;
      contentType: string | null;
      transferEncoding: string | null;
      bytes: number;
    }>;
    const fetched = downloads.filter(
      (entry) => entry.url.startsWith('/m/') && entry.bytes === seeded.fileSize,
    );
    expect(fetched.length).toBeGreaterThanOrEqual(1);
    expect(fetched.at(-1)).toMatchObject({
      status: 200,
      contentLength: null,
      transferEncoding: 'chunked',
      contentType: 'image/jpeg',
    });

    // Saúde das integrações: a cota da conta e a chamada no histórico.
    await page.goto('/painel/integracoes');
    const card = page
      .getByRole('listitem')
      .filter({ hasText: `@${seeded.username}` })
      .first();
    await expect(card).toContainText(/\d+\/50/);
    const history = card.getByRole('button', { name: 'Histórico de publicação' });
    await waitForHydration(history);
    await history.click();
    const logs = page.getByRole('region', {
      name: `Histórico de publicação de @${seeded.username}`,
    });
    await expect(logs.getByText('Criação do container').first()).toBeVisible();
    await expect(logs.getByText('Publicação', { exact: true }).first()).toBeVisible();
    await expectFocusInside(page);
    await expectNoHorizontalOverflow(page);

    // Portal: só a situação do post, nada técnico.
    const viewer = await clientUser({
      clientId: client.id,
      role: 'client_admin',
      name: 'Ana do Cliente',
      tag: 'pub',
    });
    await page.context().clearCookies();
    await login(page, viewer.email);
    await page.waitForURL('**/portal');
    await page.goto(`/portal/posts/${seeded.postUlid}`);
    await expect(page.getByText('Publicado', { exact: true }).first()).toBeVisible();
    const body = (await page.locator('main').textContent()) ?? '';
    for (const technical of [
      'Publicação no Instagram',
      'Tentativa',
      'container',
      'Publicar de novo',
      'cota',
    ]) {
      expect(body).not.toContain(technical);
    }
  });

  test('falha permanente mostra a mensagem acionável sem alargar a tela; corrigida a conta, "Publicar de novo" publica', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente Falha ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const longReason = `A proporção da imagem não é aceita:${'x'.repeat(140)}FIM`;
    const seeded = await publishablePost({
      clientId: client.id,
      authorId: gestor.id,
      scenario: { fail: 'container', msg: longReason },
      caption: 'Post que vai falhar',
    });
    await runEngine(seeded.postId, 'failed');

    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await openPost(page, seeded.postUlid);
    const section = page.getByTestId('post-publication');
    const error = section.getByTestId('publication-error');
    await expect(error).toContainText(longReason);
    await expect(error).toContainText(
      'O sistema não vai tentar de novo sozinho. (Tentativa 1 de 6.)',
    );
    expect(await textContrast(error.locator('p').first())).toBeGreaterThanOrEqual(4.5);
    await expectNoHorizontalOverflow(page);
    await expectEveryTextFits(section);

    // Corrigido o problema (a conta volta a aceitar a mídia), publicar de novo.
    await withDatabase((db) =>
      db.query('update social_accounts set access_token = $1 where id = $2', [
        encryptForApp(tokenFor({})),
        seeded.accountId,
      ]),
    );
    const retry = section.getByRole('button', { name: 'Publicar de novo' });
    await waitForHydration(retry);
    await retry.click();
    await expect(page.getByText(RETRY_QUEUED)).toBeVisible();
    await expectFocusInside(page);
    // De volta à fila no minuto corrente (já vencido): o agendador do worker pode pegá-lo a
    // qualquer momento, então "Agendado" é transitório. O que não muda: versão nova, contador e
    // erro da rodada anterior zerados e nada de falha definitiva.
    const after = await stateOf(seeded.postId);
    expect(['scheduled', 'publishing', 'published']).toContain(after.status);
    expect(after.currentVersion).toBe(2);
    expect(after.publishAttempts).toBe(0);
    expect(after.lastErrorIsPermanent).toBe(false);
    expect(after.lastError).toBeNull();

    await runEngine(seeded.postId, 'published');
    await page.reload();
    await expect(
      page.getByTestId('post-publication').getByRole('link', { name: /Ver no Instagram/ }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test('6ª falha no media_publish sem resposta: no lugar de "Publicar de novo", o que conferir no perfil, com contraste e sem alargar a tela (M10)', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente Incerto ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    // @ de 30 caracteres sem separador (o máximo do Instagram) no motivo: quebra em qualquer
    // ponto.
    const username = `inc_${suffix()}${'y'.repeat(20)}`;
    const seeded = await publishablePost({
      clientId: client.id,
      authorId: gestor.id,
      scenario: {},
      caption: 'Post cuja última tentativa ficou sem resposta',
      username,
    });
    // O estado que o tratador deixa na 6ª falha do `media_publish` sem resposta (esgotou): falha
    // definitiva com o container mantido e a marca `publish_unconfirmed`. Gravado direto:
    // "Falhou" definitivo não é pego por nenhum despachante, então não há corrida com o
    // agendador do worker.
    const reason = `Não foi possível falar com o Instagram agora (@${username}). Verifique a conexão e tente de novo em alguns minutos.`;
    await withDatabase((db) =>
      db.query(
        `update posts set status = 'failed', publish_attempts = 6, last_error = $1,
           last_error_is_permanent = true, next_attempt_at = null,
           external_container_id = $2, container_created_at = now() - interval '5 minutes',
           publish_meta = '{"publish_unconfirmed": true}'::jsonb
         where id = $3`,
        [
          `Falhou 6 vezes seguidas; o sistema parou de tentar. Último erro: ${reason} Corrija e reagende o post.`,
          `1789${randomInt(100_000_000, 999_999_999)}`,
          seeded.postId,
        ],
      ),
    );

    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await openPost(page, seeded.postUlid);
    const section = page.getByTestId('post-publication');
    const error = section.getByTestId('publication-error');
    await expect(error).toContainText(`@${username}`);
    await expect(error).toContainText(
      'O sistema não vai tentar de novo sozinho. (Tentativa 6 de 6.)',
    );
    const unconfirmed = section.getByTestId('publication-unconfirmed');
    await expect(unconfirmed).toHaveText(
      'Uma tentativa de publicar ficou sem resposta do Instagram, então o post pode já estar no perfil e publicar de novo o duplicaria. Confira o perfil da conta: se o post não estiver lá, reagende pelo calendário.',
    );
    expect(await textContrast(unconfirmed)).toBeGreaterThanOrEqual(4.5);
    expect(await textContrast(error.locator('p').first())).toBeGreaterThanOrEqual(4.5);
    await expect(section.getByRole('button', { name: 'Publicar de novo' })).toHaveCount(0);
    await expect(section.getByText('peça a quem pode agendar', { exact: false })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    await expectEveryTextFits(section);

    // O criador não reagenda: o mesmo aviso termina dizendo a quem pedir, sem botão.
    const criador = await agencyUser('criador', [client.id]);
    await page.context().clearCookies();
    await login(page, criador.email);
    await page.waitForURL('**/painel');
    await openPost(page, seeded.postUlid);
    const forCreator = page.getByTestId('post-publication').getByTestId('publication-unconfirmed');
    await expect(forCreator).toHaveText(
      'Uma tentativa de publicar ficou sem resposta do Instagram, então o post pode já estar no perfil e publicar de novo o duplicaria. Confira o perfil da conta: se o post não estiver lá, peça a quem pode agendar posts deste cliente para reagendar.',
    );
    expect(await textContrast(forCreator)).toBeGreaterThanOrEqual(4.5);
    await expect(page.getByRole('button', { name: 'Publicar de novo' })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    await expectEveryTextFits(page.getByTestId('post-publication'));
    // Nada mudou no post por abrir a página.
    const after = await stateOf(seeded.postId);
    expect(after).toMatchObject({
      status: 'failed',
      publishAttempts: 6,
      lastErrorIsPermanent: true,
    });
  });

  test('cota esgotada: "Agendado" com o aviso do adiamento (o @ comprido e a nova data) sem alargar a tela e com contraste', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente Cota ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    // @ de 30 caracteres sem separador (o máximo do Instagram): só quebra em qualquer ponto.
    const username = `cota_${suffix()}${'x'.repeat(19)}`;
    const seeded = await publishablePost({
      clientId: client.id,
      authorId: gestor.id,
      scenario: { quota: 50 },
      caption: 'Post que bate na cota',
      username,
    });
    await runEngine(seeded.postId, 'scheduled');
    const state = await stateOf(seeded.postId);
    expect(state.lastError).toContain(`A conta @${username} atingiu o limite de 50 publicações`);
    expect(state.lockedAt).toBeNull();

    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await openPost(page, seeded.postUlid);
    const section = page.getByTestId('post-publication');
    const notice = section.getByText(`A conta @${username} atingiu o limite de 50 publicações`);
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(
      /reagendado automaticamente para \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}\./,
    );
    await expect(section.getByRole('button', { name: 'Publicar de novo' })).toHaveCount(0);
    expect(await textContrast(notice)).toBeGreaterThanOrEqual(4.5);
    await expectNoHorizontalOverflow(page);
    await expectEveryTextFits(section);
  });
});
