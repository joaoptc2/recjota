import { createHash, randomBytes, randomInt } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Locator, Page, Route } from '@playwright/test';
import sharp from 'sharp';
import { ulid as newUlid } from 'ulid';
import { DEMO, expect, login, test, waitForHydration } from './fixtures';
import {
  expectNoHorizontalOverflow,
  planningClient,
  suffix,
  withDatabase,
} from './planning-helpers';
import { E2E_STORAGE_PATH } from './run-env';

/**
 * Aprovação e link mágico (Fase B, passo D1) no celular (390 px) e no
 * desktop: "Enviar para aprovação" pelo composer, o link gerado na página do
 * post, a decisão sem login nas três saídas (com o comentário obrigatório),
 * o link de lote, os links que não valem mais, a queda de conexão no meio da
 * decisão e textos longos sem espaço que não podem alargar a tela. Cada
 * teste grava os próprios dados num cliente próprio (sufixo aleatório) e
 * nunca depende da data do dia (o post é de um ano futuro; os prazos são
 * relativos ao relógio do banco).
 */

const FUTURE_YEAR = new Date().getUTCFullYear() + 3;
const TOKEN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Token do link mágico no formato do servidor (64 letras e dígitos); o banco guarda o SHA-256. */
function magicToken(): string {
  return Array.from({ length: 64 }, () => TOKEN_ALPHABET[randomInt(TOKEN_ALPHABET.length)]).join(
    '',
  );
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

interface Seeded {
  id: number;
  ulid: string;
}

async function connectedAccount(clientId: number, username: string): Promise<number> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into social_accounts (ulid, client_id, platform, external_id, username, display_name,
         account_type, connection_status)
       values ($1, $2, 'instagram', $3, $4, $4, 'business', 'connected') returning id`,
      [newUlid(), clientId, `1784${randomInt(1e9, 9e9)}`, username],
    );
    return Number(rows[0]?.id);
  });
}

/**
 * Post pronto para enviar (conta, legenda, data futura e uma imagem com
 * miniatura e preview de verdade no disco do e2e, que a tela do link entrega
 * por URL assinada).
 */
async function readyPost(seed: {
  clientId: number;
  accountId: number;
  caption: string;
  status?: string;
  version?: number;
}): Promise<Seeded> {
  const ulid = newUlid();
  const mediaUlid = newUlid();
  const relative = `clients/${seed.clientId}/derivados/${mediaUlid}-preview.webp`;
  const file = join(E2E_STORAGE_PATH, relative);
  await mkdir(dirname(file), { recursive: true });
  const color = randomInt(0, 2 ** 24);
  await writeFile(
    file,
    await sharp({
      create: {
        width: 400,
        height: 500,
        channels: 3,
        background: { r: color & 0xff, g: (color >> 8) & 0xff, b: (color >> 16) & 0xff },
      },
    })
      .webp()
      .toBuffer(),
  );
  const id = await withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into posts (ulid, client_id, type, caption, scheduled_at, status, approval_status,
         current_version, social_account_id)
       values ($1, $2, 'feed_image', $3, $4, $5, 'pending', $6, $7) returning id`,
      [
        ulid,
        seed.clientId,
        seed.caption,
        `${FUTURE_YEAR}-04-10T21:00:00Z`,
        seed.status ?? 'draft',
        seed.version ?? 1,
        seed.accountId,
      ],
    );
    const postId = Number(rows[0]?.id);
    const media = await db.query<{ id: string }>(
      `insert into media_assets (ulid, client_id, source, filename, mime_type, size_bytes, width,
         height, checksum, local_thumb_path, local_preview_path, processing_status)
       values ($1, $2, 'upload', $3, 'image/jpeg', 1000, 1080, 1350, $4, $5, $5, 'ready')
       returning id`,
      [
        mediaUlid,
        seed.clientId,
        `capa-${mediaUlid}.jpg`,
        randomBytes(32).toString('hex'),
        relative,
      ],
    );
    await db.query(
      'insert into post_media (post_id, media_asset_id, position) values ($1, $2, 0)',
      [postId, Number(media.rows[0]?.id)],
    );
    return postId;
  });
  return { id, ulid };
}

/** Pedido pendente da versão do post, prazo em 48 h (relógio do banco). */
async function pendingApproval(clientId: number, postId: number, version = 1): Promise<void> {
  await withDatabase((db) =>
    db.query(
      `insert into approvals (client_id, post_id, post_version, requested_at, due_at, status)
       values ($1, $2, $3, now(), now() + interval '48 hours', 'pending')`,
      [clientId, postId, version],
    ),
  );
}

/** Link mágico com token conhecido (o e-mail não sai no e2e: MAIL_DRIVER=log). */
async function magicLink(seed: {
  clientId: number;
  postId: number | null;
  boundVersion?: number | null;
  expired?: boolean;
  revoked?: boolean;
  recipientName?: string | null;
}): Promise<string> {
  const token = magicToken();
  await withDatabase((db) =>
    db.query(
      `insert into approval_links (ulid, token, client_id, post_id, scope, expires_at, max_uses,
         recipient_name, bound_version, revoked_at)
       values ($1, $2, $3, $4, $5,
         case when $6 then now() - interval '1 hour' else now() + interval '72 hours' end,
         $7, $8, $9, case when $10 then now() else null end)`,
      [
        newUlid(),
        sha256(token),
        seed.clientId,
        seed.postId,
        seed.postId === null ? 'batch' : 'single_post',
        seed.expired === true,
        seed.postId === null ? 50 : 20,
        seed.recipientName ?? null,
        seed.postId === null ? null : (seed.boundVersion ?? 1),
        seed.revoked === true,
      ],
    ),
  );
  return token;
}

async function postState(ulid: string): Promise<{
  status: string;
  approvalStatus: string;
  approvedVersion: number | null;
  version: number;
}> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{
      status: string;
      approval_status: string;
      approved_version: number | null;
      current_version: number;
    }>(
      'select status, approval_status, approved_version, current_version from posts where ulid = $1',
      [ulid],
    );
    const row = rows[0];
    if (row === undefined) {
      throw new Error('post sumiu');
    }
    return {
      status: row.status,
      approvalStatus: row.approval_status,
      approvedVersion: row.approved_version,
      version: row.current_version,
    };
  });
}

async function decisionOf(postId: number): Promise<{ status: string; via: string | null }[]> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ status: string; decided_via: string | null }>(
      'select status, decided_via from approvals where post_id = $1 order by id',
      [postId],
    );
    return rows.map((row) => ({ status: row.status, via: row.decided_via }));
  });
}

/** O foco está num elemento da página (nunca largado no <body>). */
async function expectFocusInside(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const active = document.activeElement;
        return active !== null && active !== document.body && active !== document.documentElement;
      }),
    )
    .toBe(true);
}

async function openSummary(page: Page, name: string): Promise<Locator> {
  const summary = page.locator('summary', { hasText: name });
  await waitForHydration(summary);
  await summary.click();
  const details = summary.locator('xpath=..');
  await expect(details).toHaveAttribute('open', '');
  return details;
}

test('composer: "Enviar para aprovação" salva e envia; a página do post gera o link e o cliente aprova sem login', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Aprovação e2e ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({ clientId: client.id, accountId, caption: `Rascunho ${tag}` });

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/posts/${post.ulid}/editar`);
  const caption = page.getByLabel('Legenda');
  await waitForHydration(caption);
  await caption.fill(`Legenda para o cliente ${tag}`);
  const send = page.getByTestId('send-for-approval');
  await expect(send).not.toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByTestId('send-note')).toContainText('salva o que está na tela');
  await waitForHydration(send);
  await send.click();

  // Sem aprovador cadastrado: o pedido abre e a página diz como mandar o link.
  await expect(page).toHaveURL(new RegExp(`/painel/posts/${post.ulid}$`));
  await expect(page.getByTestId('page-success')).toContainText(
    'Nenhum aprovador cadastrado neste cliente',
  );
  const panel = page.getByTestId('approval-panel');
  await expect(panel.getByTestId('approval-pending')).toContainText('Aguardando o cliente desde');
  const state = await postState(post.ulid);
  expect(state).toMatchObject({ status: 'awaiting_client', version: 2 });

  const generate = panel.getByTestId('approval-send');
  await expect(generate).toHaveText('Gerar link');
  await waitForHydration(generate);
  await generate.click();
  const url = panel.getByTestId('issued-link-url');
  await expect(url).toHaveValue(/\/aprovar\/[A-Za-z0-9]{64}$/);
  await expect(panel.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute(
    'href',
    /^https:\/\/wa\.me\/\?text=/,
  );
  await expectFocusInside(page);
  await expectNoHorizontalOverflow(page);
  const linkPath = new URL(await url.inputValue()).pathname;

  // O cliente abre o link sem conta (sem cookie de sessão) e aprova com um toque.
  await page.context().clearCookies();
  await page.goto(linkPath);
  await expect(page.getByRole('heading', { name: 'Aprovar post' })).toBeVisible();
  await expect(page.getByTestId('approval-client')).toHaveText(client.name);
  await expect(page.getByTestId('approval-caption')).toHaveText(`Legenda para o cliente ${tag}`);
  // A imagem chega pela URL assinada presa ao link (sem sessão).
  await expect
    .poll(() =>
      page
        .locator('article img')
        .first()
        .evaluate((image: HTMLImageElement) => (image.complete ? image.naturalWidth : 0)),
    )
    .toBeGreaterThan(0);
  const approve = page.getByRole('button', { name: 'Aprovar', exact: true });
  await waitForHydration(approve);
  await approve.click();
  await expect(page.getByTestId('decision-success')).toHaveText(
    'Aprovado. A equipe já foi avisada.',
  );
  await expect(page.getByTestId('decision-feedback')).toBeFocused();
  await expect(page.getByTestId('already-decided')).toContainText('Situação atual: Aprovado.');
  await expectNoHorizontalOverflow(page);

  expect(await postState(post.ulid)).toMatchObject({
    status: 'approved',
    approvalStatus: 'approved',
    approvedVersion: 2,
  });
  expect(await decisionOf(post.id)).toEqual([{ status: 'approved', via: 'magic_link' }]);
});

test('link mágico: pedir ajustes e reprovar exigem o texto; nome do cliente e legenda longos sem espaço não alargam a tela', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const longName = `Cliente_${tag}_`.padEnd(120, 'x');
  const longWord = `legendasemespaco${'y'.repeat(180)}${tag}`;
  const client = await planningClient(longName, []);
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const first = await readyPost({
    clientId: client.id,
    accountId,
    caption: longWord,
    status: 'awaiting_client',
  });
  const second = await readyPost({
    clientId: client.id,
    accountId,
    caption: `Segundo ${tag}`,
    status: 'awaiting_client',
  });
  await pendingApproval(client.id, first.id);
  await pendingApproval(client.id, second.id);
  const firstToken = await magicLink({
    clientId: client.id,
    postId: first.id,
    recipientName: 'Marcos',
  });
  const secondToken = await magicLink({ clientId: client.id, postId: second.id });

  await page.goto(`/aprovar/${firstToken}`);
  await expect(page.getByTestId('approval-client')).toHaveText(longName);
  await expect(page.getByTestId('approval-caption')).toHaveText(longWord);
  await expectNoHorizontalOverflow(page);

  // "Solicitar ajustes" sem texto: o erro fica junto do campo e o foco não cai no <body>.
  const changes = await openSummary(page, 'Solicitar ajustes');
  const submitChanges = changes.getByRole('button', { name: 'Enviar pedido de ajuste' });
  await submitChanges.click();
  await expect(changes.getByText('Descreva o ajuste desejado.').first()).toBeVisible();
  await expectFocusInside(page);
  // O nome do destinatário vem preenchido; a nota longa sem espaço quebra na conversa.
  await expect(changes.getByLabel('Seu nome')).toHaveValue('Marcos');
  const note = `Trocar${'z'.repeat(150)}${tag}`;
  await changes.getByLabel('O que precisa mudar?').fill(note);
  await submitChanges.click();
  await expect(page.getByTestId('decision-success')).toHaveText(
    'Ajuste solicitado. A equipe recebeu o seu recado.',
  );
  await expect(page.getByTestId('decision-feedback')).toBeFocused();
  const conversation = page.getByRole('region', { name: 'Conversa' });
  await expect(conversation).toContainText(note);
  await expect(conversation).toContainText('Marcos');
  await expectNoHorizontalOverflow(page);
  expect((await postState(first.ulid)).status).toBe('changes_requested');

  // Reprovar: abrir um formulário fecha o outro (um por vez), e o motivo é obrigatório.
  await page.goto(`/aprovar/${secondToken}`);
  const changesAgain = await openSummary(page, 'Solicitar ajustes');
  const reject = await openSummary(page, 'Reprovar');
  await expect(changesAgain).not.toHaveAttribute('open', '');
  const confirm = reject.getByRole('button', { name: 'Confirmar reprovação' });
  await confirm.click();
  await expect(
    reject
      .getByText('Diga o motivo da reprovação: sem isso a equipe não sabe o que corrigir.')
      .first(),
  ).toBeVisible();
  await expectFocusInside(page);
  await reject.getByLabel('Por que reprovar?').fill('Fora do tom da marca.');
  await reject.getByLabel('Seu nome').fill('Joana');
  await confirm.click();
  await expect(page.getByTestId('decision-success')).toHaveText(
    'Reprovado. A equipe recebeu o seu motivo.',
  );
  await expect(page.getByTestId('decision-feedback')).toBeFocused();
  expect((await postState(second.ulid)).status).toBe('rejected');
  expect(await decisionOf(second.id)).toEqual([{ status: 'rejected', via: 'magic_link' }]);
});

test('link de lote: aprovar um por um até "Nada pendente"', async ({ page }) => {
  test.setTimeout(60_000);
  const tag = suffix();
  const client = await planningClient(`Lote e2e ${tag}`, []);
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const posts: Seeded[] = [];
  for (const label of ['Primeiro', 'Segundo']) {
    const post = await readyPost({
      clientId: client.id,
      accountId,
      caption: `${label} do lote ${tag}`,
      status: 'awaiting_client',
    });
    await pendingApproval(client.id, post.id);
    posts.push(post);
  }
  const token = await magicLink({ clientId: client.id, postId: null });

  await page.goto(`/aprovar/lote/${token}`);
  await expect(page.getByRole('heading', { name: 'Aprovações pendentes' })).toBeVisible();
  await expect(page.getByTestId('batch-count')).toHaveText('2 aguardando você');
  await expect(page.getByTestId('batch-post')).toHaveCount(2);
  await expectNoHorizontalOverflow(page);

  for (const remaining of [1, 0]) {
    const approve = page.getByRole('button', { name: 'Aprovar este' }).first();
    await waitForHydration(approve);
    await approve.click();
    await expect(page.getByTestId('batch-count')).toHaveText(`${remaining} aguardando você`);
    await expect(page.getByTestId('decision-success')).toHaveText(
      'Aprovado. A equipe já foi avisada.',
    );
    await expect(page.getByTestId('decision-feedback')).toBeFocused();
  }
  await expect(page.getByText('Nada pendente')).toBeVisible();
  for (const post of posts) {
    expect((await postState(post.ulid)).status).toBe('approved');
  }
});

test('link que não vale mais: vencido, revogado e de versão antiga dizem o motivo e o próximo passo; token desconhecido é 404 sem mandar ao login', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Links e2e ${tag}`, []);
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({
    clientId: client.id,
    accountId,
    caption: `Post ${tag}`,
    status: 'awaiting_client',
    version: 2,
  });
  await pendingApproval(client.id, post.id, 2);
  const cases = [
    {
      token: await magicLink({
        clientId: client.id,
        postId: post.id,
        boundVersion: 2,
        expired: true,
      }),
      reason: 'Este link expirou.',
    },
    {
      token: await magicLink({
        clientId: client.id,
        postId: post.id,
        boundVersion: 2,
        revoked: true,
      }),
      reason: 'Este link foi revogado pela agência.',
    },
    {
      token: await magicLink({ clientId: client.id, postId: post.id, boundVersion: 1 }),
      reason: 'O post foi alterado depois que este link foi enviado.',
    },
  ];
  for (const item of cases) {
    await page.goto(`/aprovar/${item.token}`);
    const unavailable = page.getByTestId('link-unavailable');
    await expect(unavailable).toContainText('Este link não está mais válido');
    await expect(unavailable).toContainText(item.reason);
    await expect(unavailable).toContainText('Peça um link novo à equipe');
    await expect(page).toHaveTitle(new RegExp(`^Link indisponível — Links e2e ${tag}$`));
    await expect(page.getByRole('button', { name: 'Aprovar', exact: true })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
  }

  const response = await page.goto(`/aprovar/${magicToken()}`);
  expect(response?.status()).toBe(404);
  await expect(page.getByTestId('link-not-found')).toContainText('Link não encontrado');
  await expect(page.locator('a[href="/entrar"]')).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  expect((await postState(post.ulid)).status).toBe('awaiting_client');
});

test('queda de conexão ao pedir ajustes: o aviso recebe o foco, o texto digitado fica e "Tentar de novo" volta ao formulário', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const tag = suffix();
  const client = await planningClient(`Conexão e2e ${tag}`, []);
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({
    clientId: client.id,
    accountId,
    caption: `Post ${tag}`,
    status: 'awaiting_client',
  });
  await pendingApproval(client.id, post.id);
  const token = await magicLink({ clientId: client.id, postId: post.id });
  const path = `/aprovar/${token}`;

  await page.goto(path);
  const changes = await openSummary(page, 'Solicitar ajustes');
  const note = `Ajustar a cor do fundo ${tag}`;
  await changes.getByLabel('O que precisa mudar?').fill(note);
  await changes.getByLabel('Seu nome').fill('Rita');

  // A Server Action não chega ao servidor (rede caiu no meio).
  const offline = (route: Route) =>
    route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue();
  await page.route(`**${path}`, offline);
  await changes.getByRole('button', { name: 'Enviar pedido de ajuste' }).click();
  const lost = page.getByTestId('connection-lost');
  await expect(lost).toContainText('Sem conexão com o servidor');
  await expect(lost).toBeFocused();
  await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
  await page.unroute(`**${path}`, offline);

  await lost.getByRole('button', { name: 'Tentar de novo' }).click();
  await expect(changes.getByLabel('O que precisa mudar?')).toHaveValue(note);
  await expect(changes.getByLabel('Seu nome')).toHaveValue('Rita');
  await changes.getByRole('button', { name: 'Enviar pedido de ajuste' }).click();
  await expect(page.getByTestId('decision-success')).toHaveText(
    'Ajuste solicitado. A equipe recebeu o seu recado.',
  );
  expect((await postState(post.ulid)).status).toBe('changes_requested');
});

/** Server Actions enviadas pela página (POST com o cabeçalho `Next-Action`). */
function recordServerActions(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.headers()['next-action'] !== undefined) {
      calls.push(request.url());
    }
  });
  return calls;
}

async function approvalCount(postId: number): Promise<number> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ total: string }>(
      'select count(*) as total from approvals where post_id = $1',
      [postId],
    );
    return Number(rows[0]?.total);
  });
}

test('corrida no composer: "Enviar para aprovação" no instante em que o salvamento automático dispara espera por ele (sem falso 409); duplo clique envia uma vez só', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Corrida e2e ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const racing = await readyPost({ clientId: client.id, accountId, caption: `Corrida ${tag}` });
  const doubled = await readyPost({ clientId: client.id, accountId, caption: `Duplo ${tag}` });

  // Guarda o temporizador de 20 s do salvamento automático para dispará-lo na hora certa.
  await page.addInitScript(() => {
    const ticks: Array<() => void> = [];
    (window as unknown as { __autosaveTicks: Array<() => void> }).__autosaveTicks = ticks;
    const original = window.setInterval.bind(window);
    window.setInterval = ((handler: TimerHandler, timeout?: number, ...rest: unknown[]) => {
      if (timeout === 20_000 && typeof handler === 'function') {
        ticks.push(() => handler(...rest));
      }
      return original(handler, timeout, ...rest);
    }) as typeof window.setInterval;
  });
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/posts/${racing.ulid}/editar`);
  const caption = page.getByLabel('Legenda');
  await waitForHydration(caption);
  await waitForHydration(page.getByTestId('send-for-approval'));
  const actions = recordServerActions(page);

  // O temporizador dispara e, na mesma tarefa do navegador, a pessoa clica em enviar: os
  // dois levavam a versão 1, e o envio recebia 409.
  await caption.fill(`Corrida ${tag} (mudou)`);
  await page.evaluate(() => {
    const ticks = (window as unknown as { __autosaveTicks: Array<() => void> }).__autosaveTicks;
    ticks[ticks.length - 1]?.();
    document.querySelector<HTMLButtonElement>('[data-testid="send-for-approval"]')?.click();
  });
  await expect(page).toHaveURL(new RegExp(`/painel/posts/${racing.ulid}$`));
  await expect(page.getByTestId('page-success')).toContainText('Nenhum aprovador cadastrado');
  expect(await postState(racing.ulid)).toMatchObject({ status: 'awaiting_client', version: 2 });
  expect(await approvalCount(racing.id)).toBe(1);
  expect(actions, 'o salvamento automático e, depois dele, o envio').toHaveLength(2);

  // Duplo clique: o segundo clique encontra o envio em andamento e não sai.
  await page.goto(`/painel/posts/${doubled.ulid}/editar`);
  const send = page.getByTestId('send-for-approval');
  await waitForHydration(send);
  const before = actions.length;
  await send.dblclick();
  await expect(page).toHaveURL(new RegExp(`/painel/posts/${doubled.ulid}$`));
  expect(await approvalCount(doubled.id)).toBe(1);
  expect(actions.length - before, 'um envio só').toBe(1);
});
