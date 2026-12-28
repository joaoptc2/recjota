import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { ulid as newUlid } from 'ulid';
import {
  clientUser,
  connectedAccount,
  expectFocusInside,
  FUTURE_YEAR,
  magicToken,
  type Seeded,
  sha256,
} from './approval-helpers';
import { expect, login, test, waitForHydration } from './fixtures';
import { expectFitsPhone } from './gallery-helpers';
import { ownerOfTest, planningClient, suffix, withDatabase } from './planning-helpers';
import { E2E_STORAGE_PATH } from './run-env';

/**
 * Revisão de vídeo (ESPEC-FASE-5, trilha V; V.11 "E2E") no celular (390 px, e 320 px no fim de
 * cada tela) e no desktop, com um vídeo pequeno de verdade (20 s, gerado pelo ffmpeg no início):
 * a agência pausa no segundo e comenta pelo teclado ("Comentar neste momento"), e o "0:12" da
 * conversa leva o vídeo de volta ao ponto, pausado e com o foco nele; o cliente comenta pelo link
 * com o momento e pede ajustes, e a agência vê "1 de 2" e marca o pedido como feito; quem revisa
 * pelo link "Só para comentar" comenta e não vê "Aprovar"; o portal mostra a V2, os comentários
 * da V1 (o "0:05" troca para a V1) e o aviso de rodada extra.
 *
 * O vídeo é WebM (VP8): o Chromium do Playwright não toca H.264. A rota de mídia entrega o
 * arquivo com o tipo gravado (`video/webm`), como entregaria o MP4 de um envio de verdade.
 */

const M = {
  timecodeLabel: 'Momento do vídeo (m:ss)',
  commentAtMoment: 'Comentar neste momento',
  forward5: 'Avançar 5 s',
  timecodeInvalid: 'Não entendi o momento do vídeo. Use minutos e segundos, como 0:12 ou 1:05.',
  emptyVideoComments:
    'Nenhum comentário neste vídeo. Pause no ponto que quer mudar e toque em Comentar neste momento.',
  finishHint:
    'Quando terminar os comentários, toque em Solicitar ajustes para mandar tudo à equipe.',
  commentSavedLink: 'Comentário enviado. A equipe vê na conversa do post.',
  reviewBanner: 'Você foi convidado a revisar. Comente o que achar; quem decide é a clínica.',
  doneSaved: 'Pedido marcado como feito. O cliente vê na próxima entrega, em O que mudou.',
} as const;

const VIDEO_SECONDS = 20;
let fixtureVideo: Promise<string> | null = null;

/** O vídeo de 20 s (WebM VP8, 320×180, sem áudio), gerado uma vez por execução. */
function videoFixture(): Promise<string> {
  fixtureVideo ??= (async () => {
    const file = join(E2E_STORAGE_PATH, 'e2e-fixtures', `revisao-${VIDEO_SECONDS}s.webm`);
    await mkdir(dirname(file), { recursive: true });
    const result = spawnSync(
      'ffmpeg',
      [
        '-y',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        `testsrc=size=320x180:rate=10:duration=${VIDEO_SECONDS}`,
        '-c:v',
        'libvpx',
        '-deadline',
        'realtime',
        '-cpu-used',
        '8',
        '-b:v',
        '150k',
        '-g',
        '10',
        '-an',
        file,
      ],
      { encoding: 'utf8' },
    );
    if (result.status !== 0) {
      throw new Error(
        `O ffmpeg não gerou o vídeo do e2e (${result.stderr || result.error?.message}). Instale o ffmpeg (sudo apt-get install -y ffmpeg) e rode de novo.`,
      );
    }
    return file;
  })();
  return fixtureVideo;
}

/** Vídeo da biblioteca do cliente com o arquivo original no disco do e2e. */
async function videoAsset(clientId: number, name: string): Promise<Seeded> {
  const source = await videoFixture();
  const ulid = newUlid();
  const relative = `clients/${clientId}/originais/${ulid}.webm`;
  const target = join(E2E_STORAGE_PATH, relative);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target);
  const { size } = await stat(target);
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into media_assets (ulid, client_id, source, filename, mime_type, size_bytes, width,
         height, duration_ms, checksum, local_path, processing_status)
       values ($1, $2, 'upload', $3, 'video/webm', $4, 320, 180, $5, $6, $7, 'ready')
       returning id`,
      [
        ulid,
        clientId,
        `${name}.webm`,
        size,
        VIDEO_SECONDS * 1000,
        randomBytes(32).toString('hex'),
        relative,
      ],
    );
    return { id: Number(rows[0]?.id), ulid };
  });
}

/** Foto da versão (`post_versions`), como o composer grava a cada versão. */
async function versionSnapshot(postId: number, version: number, assetId: number): Promise<void> {
  await withDatabase((db) =>
    db.query(
      `insert into post_versions (post_id, version, snapshot, change_summary)
       values ($1, $2, $3, 'Conteúdo alterado')`,
      [
        postId,
        version,
        JSON.stringify({
          type: 'reel',
          caption: 'Vídeo para aprovação',
          status: 'awaiting_client',
          media: [{ media_asset_id: assetId, position: 0, alt_text: null }],
        }),
      ],
    ),
  );
}

/**
 * Reel aguardando o cliente com o vídeo da V1 e o pedido pendente; com `v2`, a V1 voltou com
 * "Ajustes solicitados" e a V2 (outro vídeo) aguarda a decisão.
 */
async function videoPost(seed: {
  clientId: number;
  tag: string;
  caption: string;
  v2?: boolean;
}): Promise<{ post: Seeded; v1: Seeded; v2: Seeded | null }> {
  const accountId = await connectedAccount(seed.clientId, `conta_${seed.tag}`);
  const v1 = await videoAsset(seed.clientId, `corte-v1-${seed.tag}`);
  const v2 = seed.v2 ? await videoAsset(seed.clientId, `corte-v2-${seed.tag}`) : null;
  const current = v2 ?? v1;
  const version = v2 === null ? 1 : 2;
  const ulid = newUlid();
  const id = await withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into posts (ulid, client_id, type, caption, scheduled_at, status, approval_status,
         current_version, social_account_id)
       values ($1, $2, 'reel', $3, $4, 'awaiting_client', 'pending', $5, $6) returning id`,
      [ulid, seed.clientId, seed.caption, `${FUTURE_YEAR}-05-12T21:00:00Z`, version, accountId],
    );
    const postId = Number(rows[0]?.id);
    await db.query(
      'insert into post_media (post_id, media_asset_id, position) values ($1, $2, 0)',
      [postId, current.id],
    );
    if (v2 !== null) {
      await db.query(
        `insert into approvals (client_id, post_id, post_version, requested_at, due_at, status,
           decided_at, decided_by_name, decision_note, decided_via)
         values ($1, $2, 1, now() - interval '3 days', now() - interval '1 day',
           'changes_requested', now() - interval '2 days', 'Cliente', 'Trocar a música', 'portal')`,
        [seed.clientId, postId],
      );
    }
    await db.query(
      `insert into approvals (client_id, post_id, post_version, requested_at, due_at, status)
       values ($1, $2, $3, now(), now() + interval '48 hours', 'pending')`,
      [seed.clientId, postId, version],
    );
    return postId;
  });
  await versionSnapshot(id, 1, v1.id);
  if (v2 !== null) {
    await versionSnapshot(id, 2, v2.id);
  }
  return { post: { id, ulid }, v1, v2 };
}

/** Limite de rodadas nas configurações do cliente (sem contrato assinado). */
async function revisionLimit(clientId: number, rounds: number): Promise<void> {
  await withDatabase((db) =>
    db.query(
      `insert into client_settings (client_id, approval_required, internal_review_required,
         approval_deadline_hours, auto_publish_on_approval, min_approvals, revision_rounds_limit)
       values ($1, true, false, 48, false, 1, $2)`,
      [clientId, rounds],
    ),
  );
}

/**
 * Pessoa sem conta da aprovação (Decide ou Revisa) e o link mágico dela (o e-mail não sai no
 * e2e). O acesso do link é o menor entre o gravado e o papel atual da pessoa (trilha A1).
 */
async function personLink(seed: {
  clientId: number;
  post: Seeded;
  name: string;
  access: 'decide' | 'comment';
}): Promise<string> {
  const token = magicToken();
  const email = `pessoa-${suffix()}@sem-conta-e2e.test`;
  await withDatabase(async (db) => {
    await db.query(
      `insert into approval_guests (ulid, client_id, name, email, role, receives_email)
       values ($1, $2, $3, $4, $5, true)`,
      [
        newUlid(),
        seed.clientId,
        seed.name,
        email,
        seed.access === 'decide' ? 'decider' : 'reviewer',
      ],
    );
    await db.query(
      `insert into approval_links (ulid, token, client_id, post_id, scope, expires_at, max_uses,
         recipient_name, recipient_email, bound_version, access)
       values ($1, $2, $3, $4, 'single_post', now() + interval '72 hours', 20, $5, $6, 1, $7)`,
      [newUlid(), sha256(token), seed.clientId, seed.post.id, seed.name, email, seed.access],
    );
  });
  return token;
}

function player(page: Page): Locator {
  return page.getByTestId('video-review-player');
}

/** O vídeo carregou os metadados (o `Range` da rota respondeu e o navegador leu a duração). */
async function expectVideoReady(video: Locator): Promise<void> {
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState), {
      timeout: 20_000,
    })
    .toBeGreaterThanOrEqual(1);
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => Math.round(element.duration)))
    .toBe(VIDEO_SECONDS);
}

/** Arrasta a barra do vídeo até o segundo (o que a pessoa faz no controle nativo). */
async function scrubTo(video: Locator, seconds: number): Promise<void> {
  await video.evaluate((element: HTMLVideoElement, at: number) => {
    element.pause();
    element.currentTime = at;
  }, seconds);
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
    .toBeCloseTo(seconds, 1);
}

/** O vídeo parou no segundo pedido (±0,5 s), pausado. */
async function expectVideoAt(video: Locator, seconds: number): Promise<void> {
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
    .toBeGreaterThan(seconds - 0.5);
  expect(await video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeLessThan(
    seconds + 0.5,
  );
  expect(await video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
}

test('painel do post: pausar no segundo e comentar pelo teclado; o tempo da conversa volta o vídeo ao ponto, pausado e com o foco nele; sem rolagem lateral', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const tag = suffix();
  const client = await planningClient(`Vídeo ${tag}`, []);
  await revisionLimit(client.id, 2);
  const { post } = await videoPost({ clientId: client.id, tag, caption: `Reel da clínica ${tag}` });

  await login(page, await ownerOfTest('v-painel'));
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/posts/${post.ulid}`);
  const conversation = page.locator('section[aria-labelledby="conversa"]');
  await expect(conversation).toContainText(M.emptyVideoComments);
  await expect(page.getByTestId('revision-rounds-text')).toHaveText(
    '0 de 2 usadas · pelas configurações do cliente',
  );
  await expect(page.getByTestId('deliveries')).toContainText(
    /V1\s*· versão 1 · Aguardando decisão/,
  );

  const video = player(page).getByLabel('Vídeo 1', { exact: true });
  await expectVideoReady(video);
  await expect(player(page)).toContainText('Vídeo 1 · 0:00 de 0:20');
  await expectFitsPhone(page);

  // Arrasta até 0:07 e avança 5 s pelo teclado: o vídeo para em 0:12, o tempo à vista.
  await scrubTo(video, 7.4);
  const forward = player(page).getByRole('button', { name: M.forward5 });
  await waitForHydration(forward);
  await forward.focus();
  await page.keyboard.press('Enter');
  await expect(player(page)).toContainText('Vídeo 1 · 0:12 de 0:20');
  // Tab chega em "Comentar neste momento", que leva o tempo na descrição (aria-describedby).
  await page.keyboard.press('Tab');
  const atMoment = player(page).getByRole('button', { name: M.commentAtMoment });
  await expect(atMoment).toBeFocused();
  await expect(atMoment).toHaveAccessibleDescription(/0:12/);
  await page.keyboard.press('Enter');

  const form = page.locator('form').filter({ has: page.getByLabel('Novo comentário') });
  await expect(form.getByLabel(M.timecodeLabel)).toHaveValue('0:12');
  await expect(form.getByLabel('Novo comentário')).toBeFocused();
  await page.keyboard.type('Cortar a vinheta neste ponto');
  await form.getByRole('button', { name: 'Comentar', exact: true }).press('Enter');
  const item = conversation.locator('li').filter({ hasText: 'Cortar a vinheta neste ponto' });
  await expect(item.getByTestId('comment-review-meta')).toContainText('V1 · Vídeo 1');
  const jump = item.getByRole('button', { name: 'Ir para 0:12 do vídeo 1' });
  await expect(jump).toHaveText('0:12');
  // O comentário da agência não é pedido do cliente: sem "Marcar como feito".
  await expect(item.getByRole('button', { name: 'Marcar como feito' })).toHaveCount(0);

  // Volta o vídeo ao início e usa o "0:12" pelo teclado: salta, pausa e foca o vídeo.
  await scrubTo(video, 0);
  await jump.focus();
  await page.keyboard.press('Enter');
  await expectVideoAt(video, 12);
  await expect(video).toBeFocused();
  await expect(player(page).locator('[aria-live="polite"]')).toContainText('Vídeo 1 em 0:12');
  await expectFitsPhone(page);
});

test('link de quem decide: comentar no momento do vídeo e pedir ajustes; a agência vê "1 de 2" e marca o pedido como feito', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const tag = suffix();
  const client = await planningClient(`Vídeo link ${tag}`, []);
  await revisionLimit(client.id, 2);
  const { post } = await videoPost({ clientId: client.id, tag, caption: `Reel do link ${tag}` });
  const name = `Cris ${tag}`;
  const token = await personLink({ clientId: client.id, post, name, access: 'decide' });

  await page.goto(`/aprovar/${token}`);
  await expect(page.getByTestId('rounds-counter')).toHaveText(
    'Este post inclui 2 rodadas de ajuste.',
  );
  await expect(page.getByTestId('finish-hint')).toHaveText(M.finishHint);
  const video = player(page).getByLabel('Vídeo 1', { exact: true });
  await expectVideoReady(video);
  await expectFitsPhone(page);

  // Pausa em 0:05 e "Comentar neste momento" (teclado): o tempo vai ao campo e o foco ao texto.
  await scrubTo(video, 5.2);
  const atMoment = player(page).getByRole('button', { name: M.commentAtMoment });
  await waitForHydration(atMoment);
  await atMoment.focus();
  await page.keyboard.press('Enter');
  const commentSection = page.locator('section[aria-labelledby="comentar-link"]');
  await expect(commentSection.getByLabel(M.timecodeLabel)).toHaveValue('0:05');
  await expect(commentSection.getByLabel('Seu comentário')).toBeFocused();
  await page.keyboard.type('O logo some rápido demais aqui');
  await commentSection.getByRole('button', { name: 'Comentar', exact: true }).press('Enter');
  await expect(commentSection.getByTestId('link-comment-success')).toHaveText(M.commentSavedLink);
  await expect(commentSection.getByLabel('Seu comentário')).toHaveValue('');
  const linkConversation = page.locator('section[aria-labelledby="conversa-link"]');
  const linkItem = linkConversation
    .locator('li')
    .filter({ hasText: 'O logo some rápido demais aqui' });
  await expect(linkItem.getByRole('button', { name: 'Ir para 0:05 do vídeo 1' })).toBeVisible();

  // "Solicitar ajustes" manda tudo à equipe (o nome já vem do link).
  const changes = page.getByTestId('decision-changes');
  await changes.locator('summary').click();
  await changes.getByLabel('O que precisa mudar?').fill('Ver os comentários no vídeo.');
  await expect(changes.getByLabel('Seu nome')).toHaveValue(name);
  await page.getByRole('button', { name: 'Enviar pedido de ajuste' }).click();
  await expect(page.getByTestId('decision-success')).toBeVisible();
  await expect(page.getByTestId('already-decided')).toContainText('Ajustes solicitados');
  await expect(page.locator('section[aria-labelledby="comentar-link"]')).toHaveCount(0);
  await expectFitsPhone(page);

  // A agência vê a rodada usada e o pedido do cliente com o tempo; marca como feito.
  await login(page, await ownerOfTest('v-link'));
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/posts/${post.ulid}`);
  await expect(page.getByTestId('revision-rounds-text')).toHaveText(
    '1 de 2 usadas · pelas configurações do cliente',
  );
  await expect(page.getByTestId('deliveries')).toContainText(
    /V1\s*· versão 1 · Ajustes solicitados/,
  );
  const conversation = page.locator('section[aria-labelledby="conversa"]');
  const item = conversation.locator('li').filter({ hasText: 'O logo some rápido demais aqui' });
  await expect(item).toContainText(name);
  await expect(item.getByTestId('comment-review-meta')).toContainText('V1 · Vídeo 1');
  const done = item.getByRole('button', { name: 'Marcar como feito' });
  await waitForHydration(done);
  await done.click();
  await expect(page.getByTestId('page-success')).toHaveText(M.doneSaved);
  await expect(item.getByTestId('comment-review-meta')).toContainText('Feito');
  await expect(item.getByRole('button', { name: 'Desfazer feito' })).toBeVisible();
  await expectFocusInside(page);
  await expectFitsPhone(page);
});

test('link "Só para comentar": quem revisa comenta com o momento do vídeo (momento inválido recusado com o que fazer) e não vê os botões da decisão', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const tag = suffix();
  const client = await planningClient(`Vídeo revisor ${tag}`, []);
  const { post } = await videoPost({ clientId: client.id, tag, caption: `Reel revisão ${tag}` });
  const token = await personLink({
    clientId: client.id,
    post,
    name: `Rui ${tag}`,
    access: 'comment',
  });

  await page.goto(`/aprovar/${token}`);
  await expect(page.getByTestId('link-access-banner')).toHaveText(M.reviewBanner);
  await expect(page.getByRole('button', { name: 'Aprovar' })).toHaveCount(0);
  await expect(page.getByText('Solicitar ajustes', { exact: true })).toHaveCount(0);
  await expect(page.getByTestId('finish-hint')).toHaveCount(0);
  await expectVideoReady(player(page).getByLabel('Vídeo 1', { exact: true }));

  const commentSection = page.locator('section[aria-labelledby="comentar-link"]');
  const body = commentSection.getByLabel('Seu comentário');
  await waitForHydration(body);
  await body.fill('A legenda cobre o rosto');
  const time = commentSection.getByLabel(M.timecodeLabel);
  await time.fill('abc');
  await commentSection.getByRole('button', { name: 'Comentar', exact: true }).click();
  await expect(commentSection).toContainText(M.timecodeInvalid);
  await expect(time).toBeFocused();
  await expect(time).toHaveAttribute('aria-invalid', 'true');
  await expect(body).toHaveValue('A legenda cobre o rosto');
  await expectFitsPhone(page);

  await time.fill('0:03');
  await commentSection.getByRole('button', { name: 'Comentar', exact: true }).click();
  await expect(commentSection.getByTestId('link-comment-success')).toHaveText(M.commentSavedLink);
  const linkItem = page
    .locator('section[aria-labelledby="conversa-link"] li')
    .filter({ hasText: 'A legenda cobre o rosto' });
  const jump = linkItem.getByRole('button', { name: 'Ir para 0:03 do vídeo 1' });
  await jump.click();
  const video = player(page).getByLabel('Vídeo 1', { exact: true });
  await expectVideoAt(video, 3);
  await expect(video).toBeFocused();
  await expect(page.getByRole('button', { name: 'Aprovar' })).toHaveCount(0);
  await expectFitsPhone(page);
});

test('portal: a V2 com os comentários da V1, "O que mudou na V2" e o aviso de rodada extra; o tempo de um comentário da V1 troca a entrega e salta para o ponto', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const tag = suffix();
  const client = await planningClient(`Vídeo portal ${tag}`, []);
  await revisionLimit(client.id, 1);
  const approver = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Ana ${tag}`,
    tag,
  });
  const { post, v1 } = await videoPost({
    clientId: client.id,
    tag,
    caption: `Reel V2 ${tag}`,
    v2: true,
  });
  // O pedido da V1, com o momento do vídeo, que a equipe já marcou como feito.
  await withDatabase((db) =>
    db.query(
      `insert into comments (ulid, client_id, commentable_type, commentable_id, user_id, body,
         is_internal, post_version, media_asset_id, timecode_ms, resolved_at, created_at)
       values ($1, $2, 'post', $3, $4, 'Trocar a música aqui', false, 1, $5, 5000,
         now() - interval '1 day', now() - interval '2 days')`,
      [newUlid(), client.id, post.id, approver.id, v1.id],
    ),
  );

  await login(page, approver.email);
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto(`/portal/posts/${post.ulid}`);
  await expect(page.getByTestId('portal-delivery-heading')).toHaveText('V2 — versão mais recente');
  const changed = page.getByTestId('what-changed');
  await expect(changed.getByRole('heading', { name: 'O que mudou na V2' })).toBeVisible();
  await expect(changed).toContainText('[0:05] Trocar a música aqui');
  await expect(page.getByTestId('rounds-extra-warning')).toHaveText(
    'Os ajustes incluídos neste post já foram usados (1 de 1). Um novo pedido pode ser cobrado à parte, conforme o combinado com a agência.',
  );
  // O cliente nunca vê o número interno da versão nem a fonte do limite.
  await expect(page.locator('main')).not.toContainText('configurações do cliente');

  const delivery = player(page).getByLabel('Entrega');
  await expect(delivery).toHaveValue('atual');
  await expect(delivery.locator('option:checked')).toHaveText('V2 (atual)');
  const video = player(page).getByLabel('Vídeo 1', { exact: true });
  await expectVideoReady(video);
  await expectFitsPhone(page);

  const item = page.getByTestId('portal-post-comments').locator('li').filter({
    hasText: 'Trocar a música aqui',
  });
  await expect(item.getByTestId('comment-review-meta')).toContainText('V1 · Vídeo 1');
  await expect(item.getByTestId('comment-review-meta')).toContainText('Feito');
  const jump = item.getByRole('button', { name: 'Ir para 0:05 do vídeo 1' });
  await waitForHydration(jump);
  await jump.focus();
  await page.keyboard.press('Enter');
  await expect(delivery).toHaveValue('v1');
  const v1Video = player(page).getByLabel('Vídeo 1', { exact: true });
  await expectVideoReady(v1Video);
  await expectVideoAt(v1Video, 5);
  await expect(v1Video).toBeFocused();
  await expect(v1Video).toHaveAttribute('src', new RegExp(v1.ulid));
  await expectFitsPhone(page);
});
