import { randomBytes, randomInt } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import sharp from 'sharp';
import { ulid as newUlid } from 'ulid';
import { CONSENT_MESSAGES, revokeQuestion } from '../../src/shared/rules/consents';
import { textContrast } from './contrast-helpers';
import { DEMO, expect, isMobile, login, test, waitForHydration } from './fixtures';
import { expectFitsPhone } from './gallery-helpers';
import { ownerOfTest, planningClient, suffix, withDatabase } from './planning-helpers';
import { E2E_STORAGE_PATH } from './run-env';

/**
 * Autorizações de imagem de paciente (ESPEC-FASE-5, C.5 e revisão adversarial; trilha C1), no
 * celular (390 e 320 px) e no desktop: quem cuida das autorizações cadastra o termo com o PDF (o
 * nome do arquivo não sai do aparelho), marca o paciente na Biblioteca e liga o termo à mídia;
 * revogar volta para rascunho o post em andamento e põe o publicado na lista de retirada, onde
 * "Já retirei do ar" registra a retirada. O criador vê só a situação, sem o nome nem o termo.
 */

const PDF = Buffer.from(
  `%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n% termo e2e\ntrailer << /Root 1 0 R >>\n%%EOF\n`,
  'latin1',
);

/** Mídia pronta do cliente, com a miniatura de verdade no disco do e2e. */
async function seedMedia(
  clientId: number,
  filename: string,
): Promise<{ id: number; ulid: string }> {
  const ulid = newUlid();
  const relative = `clients/${clientId}/derivados/${ulid}-preview.webp`;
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
      `insert into media_assets (ulid, client_id, source, filename, mime_type, size_bytes, width,
         height, checksum, local_thumb_path, local_preview_path, processing_status)
       values ($1, $2, 'upload', $3, 'image/jpeg', 1000, 1080, 1350, $4, $5, $5, 'ready')
       returning id`,
      [ulid, clientId, filename, randomBytes(32).toString('hex'), relative],
    );
    return Number(rows[0]?.id);
  });
  return { id, ulid };
}

/** Post do cliente com a mídia: aprovado (em andamento) ou publicado (com o link do Instagram). */
async function seedPost(seed: {
  clientId: number;
  mediaId: number;
  caption: string;
  published: boolean;
}): Promise<string> {
  const ulid = newUlid();
  await withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      seed.published
        ? `insert into posts (ulid, client_id, type, caption, status, approval_status,
             current_version, approved_version, scheduled_at, published_at, external_permalink)
           values ($1, $2, 'feed_image', $3, 'published', 'approved', 1, 1,
             now() - interval '2 days', now() - interval '1 day', $4) returning id`
        : `insert into posts (ulid, client_id, type, caption, status, approval_status,
             current_version, approved_version, scheduled_at)
           values ($1, $2, 'feed_image', $3, 'approved', 'approved', 1, 1,
             now() + interval '5 days') returning id`,
      seed.published
        ? [ulid, seed.clientId, seed.caption, `https://www.instagram.com/p/E2EC1${suffix()}/`]
        : [ulid, seed.clientId, seed.caption],
    );
    await db.query(
      'insert into post_media (post_id, media_asset_id, position) values ($1, $2, 0)',
      [Number(rows[0]?.id), seed.mediaId],
    );
  });
  return ulid;
}

async function postStatus(ulid: string): Promise<string> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ status: string }>(
      'select status from posts where ulid = $1',
      [ulid],
    );
    return String(rows[0]?.status);
  });
}

async function medicalClient(tag: string) {
  const client = await planningClient(`Clínica ${tag}`);
  await withDatabase((db) =>
    db.query(`insert into client_compliance_profiles (client_id, area) values ($1, 'medical')`, [
      client.id,
    ]),
  );
  return client;
}

async function openMediaDetails(page: Page, filename: string) {
  await page.getByRole('button', { name: new RegExp(`^Ver detalhes de ${filename}`) }).click();
  const dialog = page.getByRole('dialog', { name: filename });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('autorização de imagem: cadastra com o termo em PDF, liga à mídia na Biblioteca, revoga (post volta para rascunho) e registra a retirada do publicado', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const tag = suffix();
  const client = await medicalClient(tag);
  const filename = `paciente-${tag}.jpg`;
  const media = await seedMedia(client.id, filename);
  const owner = await ownerOfTest('autorizacoes');
  const person = `Maria Paciente ${tag}`;

  // O envio do termo nunca leva o nome do arquivo (revisão adversarial).
  const uploadHeaders: Array<Record<string, string>> = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/anexos/enviar')) {
      uploadHeaders.push(request.headers());
    }
  });

  await login(page, owner);
  await expect(page).toHaveURL(/\/painel$/);

  // --- Lista vazia: diz o próximo passo, com o botão. ---
  await page.goto(`/painel/clientes/${client.ulid}/autorizacoes`);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Autorizações de imagem' }),
  ).toBeVisible();
  await expect(page).toHaveTitle(/Autorizações de imagem/);
  const empty = page.getByTestId('consents-empty');
  await expect(empty).toContainText(CONSENT_MESSAGES.emptyList);
  await empty.getByRole('link', { name: 'Cadastrar autorização' }).click();
  await expect(page).toHaveURL(/\/autorizacoes\/nova$/);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Cadastrar autorização' }),
  ).toBeVisible();

  // --- Formulário: o erro vai para o campo, com o que fazer, e o foco também. ---
  const submit = page.getByRole('button', { name: 'Cadastrar autorização' });
  await waitForHydration(submit);
  await submit.click();
  const nameField = page.getByLabel('Nome de quem aparece, como está no termo');
  await expect(nameField).toBeFocused();
  await expect(nameField).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText(CONSENT_MESSAGES.subjectNameRequired)).toBeVisible();

  await nameField.fill(person);
  await page
    .getByLabel('Finalidade autorizada no termo')
    .fill('Divulgação do tratamento no Instagram da clínica');
  await page.getByLabel('Data da assinatura').fill('2026-12-01');
  // "Tirar foto do termo" existe para o celular; o arquivo escolhido mostra só tipo e tamanho.
  await expect(page.getByText('Tirar foto do termo')).toBeVisible();
  await page.getByLabel('Escolher arquivo').setInputFiles({
    name: `termo-${person}.pdf`,
    mimeType: 'application/pdf',
    buffer: PDF,
  });
  const chosen = page.getByTestId('term-file-chosen');
  await expect(chosen).toContainText('Arquivo escolhido: PDF');
  await expect(chosen).not.toContainText(person);
  await expectFitsPhone(page);
  await submit.click();

  // --- Detalhe: válida, com o termo para baixar sem o nome da pessoa. ---
  await expect(page).toHaveURL(/\/autorizacoes\/[0-9A-HJKMNP-TV-Z]{26}$/);
  const consentUlid = page.url().split('/').pop() ?? '';
  await expect(page.getByTestId('page-feedback')).toContainText(CONSENT_MESSAGES.fileReceived);
  await expect(page.getByRole('heading', { level: 1, name: person })).toBeVisible();
  const status = page.getByTestId('consent-status');
  await expect(status).toHaveText('Válida');
  expect(await textContrast(status)).toBeGreaterThanOrEqual(4.5);
  expect(uploadHeaders.length).toBe(1);
  expect(uploadHeaders[0]?.['x-filename']).toBeUndefined();
  const download = page.getByTestId('consent-file-download');
  const href = (await download.getAttribute('href')) ?? '';
  const file = await page.request.get(href);
  expect(file.status()).toBe(200);
  expect(file.headers()['content-type']).toContain('application/pdf');
  expect(file.headers()['content-disposition'] ?? '').toContain(`autorizacao-${consentUlid}.pdf`);
  expect(file.headers()['content-disposition'] ?? '').not.toContain('Maria');
  expect((await file.body()).subarray(0, 5).toString('latin1')).toBe('%PDF-');
  await expectFitsPhone(page);

  // A lista mostra o cartão com a situação.
  await page.goto(`/painel/clientes/${client.ulid}/autorizacoes`);
  const card = page.locator(`[data-consent="${consentUlid}"]`);
  await expect(card).toContainText(person);
  await expect(card).toContainText('Válida');
  await expect(card).toContainText('0 mídias ligadas');
  await expectFitsPhone(page);

  // --- Biblioteca: selo "Sem classificação" (cliente da área médica) e filtro "Paciente". ---
  await page.goto(`/painel/biblioteca?cliente=${client.ulid}`);
  const badge = page.getByTestId('patient-badge');
  await expect(badge).toHaveText('Sem classificação');
  expect(await textContrast(badge)).toBeGreaterThanOrEqual(4.5);
  const filter = page.getByLabel('Paciente', { exact: true });
  await waitForHydration(filter);
  await filter.selectOption({ label: 'Sem classificação' });
  await expect(page).toHaveURL(/paciente=sem-classificacao/);
  await expect(
    page.getByRole('button', { name: new RegExp(`^Ver detalhes de ${filename}`) }),
  ).toBeVisible();

  // Marca o paciente e liga a autorização no detalhe da mídia (com "Todas": marcada, a mídia sai
  // do filtro "Sem classificação").
  await filter.selectOption({ label: 'Todas' });
  await expect(page).not.toHaveURL(/paciente=/);
  const dialog = await openMediaDetails(page, filename);
  await dialog.getByLabel('Aparece sem identificação').check();
  await dialog.getByRole('button', { name: 'Salvar marcação' }).click();
  await expect(dialog.getByText(CONSENT_MESSAGES.presenceSaved)).toBeVisible();
  await expect(dialog.getByTestId('patient-presence')).toHaveText('Aparece sem identificação');
  await expect(dialog.getByText(/não tem autorização de imagem válida/)).toBeVisible();
  await dialog.getByLabel('Autorização', { exact: true }).selectOption({ index: 0 });
  await dialog.getByRole('button', { name: 'Ligar', exact: true }).click();
  await expect(dialog.getByText(CONSENT_MESSAGES.linkedOne)).toBeVisible();
  await expect(dialog.getByTestId('linked-consents')).toContainText(person);
  await expect(dialog.getByTestId('linked-consents')).toContainText('Válida');
  await expectFitsPhone(page);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('patient-badge').first()).toHaveText('Paciente');
  expect(await textContrast(page.getByTestId('patient-badge').first())).toBeGreaterThanOrEqual(4.5);

  // --- Posts com a mídia: um em andamento e um publicado. ---
  const inFlight = await seedPost({
    clientId: client.id,
    mediaId: media.id,
    caption: `Post agendado ${tag}`,
    published: false,
  });
  const published = await seedPost({
    clientId: client.id,
    mediaId: media.id,
    caption: `Post publicado ${tag}`,
    published: true,
  });

  // --- Revogar: a pergunta diz o impacto; o agendado volta para rascunho. ---
  await page.goto(`/painel/clientes/${client.ulid}/autorizacoes/${consentUlid}`);
  const mediaRow = page.locator(`[data-consent-media="${media.ulid}"]`);
  await expect(mediaRow).toContainText(filename);
  await expect(mediaRow).toContainText('1 post em andamento');
  await expect(mediaRow).toContainText('1 post publicado');
  // Mídia já publicada com o termo não se desliga: só revogando.
  await expect(mediaRow.getByRole('button', { name: 'Desligar' })).toHaveCount(0);
  const revoke = page.getByRole('button', { name: 'Revogar autorização' });
  await waitForHydration(revoke);
  await revoke.click();
  const question = revokeQuestion(1, 1);
  const confirm = page.getByRole('dialog', { name: question });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Revogar', exact: true }).click();
  await expect(page.getByTestId('page-feedback')).toContainText(CONSENT_MESSAGES.revoked);
  await expect(page.getByTestId('consent-status')).toHaveText('Revogada');
  expect(await textContrast(page.getByTestId('consent-status'))).toBeGreaterThanOrEqual(4.5);
  await expect(page.getByTestId('consent-revoked')).toBeVisible();
  await expect.poll(() => postStatus(inFlight)).toBe('draft');
  expect(await postStatus(published)).toBe('published');

  // --- Retirada: o publicado está na lista; "Já retirei do ar" registra. ---
  const takedowns = page.getByTestId('consent-takedowns');
  const row = takedowns.locator(`[data-takedown="${published}"]`);
  await expect(row).toContainText(`Post publicado ${tag}`);
  await expect(row.getByRole('link', { name: 'Ver no Instagram' })).toHaveAttribute(
    'href',
    /instagram\.com\/p\/E2EC1/,
  );
  await expectFitsPhone(page);
  await row.getByRole('button', { name: 'Já retirei do ar' }).click();
  const takedownConfirm = page.getByRole('dialog', {
    name: 'Confirma que este post já saiu do ar no Instagram?',
  });
  await takedownConfirm.getByRole('button', { name: 'Já retirei do ar' }).click();
  await expect(page.getByTestId('page-feedback')).toContainText(CONSENT_MESSAGES.takedownDone);
  await expect(takedowns).toContainText(
    'Todos os posts publicados com estas mídias já foram retirados do ar.',
  );
  await expect(takedowns).toContainText('Já retirados');

  // A lista mostra a revogada no filtro "Revogadas".
  await page.goto(`/painel/clientes/${client.ulid}/autorizacoes?situacao=revogadas`);
  await expect(page.locator(`[data-consent="${consentUlid}"]`)).toContainText('Revogada');
  await expect(page.getByRole('link', { name: 'Revogadas (1)' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  if (isMobile(page)) {
    await expectFitsPhone(page);
  }
});

test('criador vê na Biblioteca só a situação da autorização, sem o nome nem o termo, e não abre a lista', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const tag = suffix();
  const client = await medicalClient(tag);
  const filename = `criador-${tag}.jpg`;
  await seedMedia(client.id, filename);
  const owner = await ownerOfTest('autorizacoes-criador');
  const person = `João Paciente ${tag}`;

  // O dono cadastra sem o arquivo: a autorização nasce incompleta.
  await login(page, owner);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/clientes/${client.ulid}/autorizacoes/nova`);
  const submit = page.getByRole('button', { name: 'Cadastrar autorização' });
  await waitForHydration(submit);
  await page.getByLabel('Nome de quem aparece, como está no termo').fill(person);
  await page.getByLabel('Finalidade autorizada no termo').fill('Antes e depois no Instagram');
  await page.getByLabel('Data da assinatura').fill('2026-12-01');
  await submit.click();
  await expect(page).toHaveURL(/\/autorizacoes\/[0-9A-HJKMNP-TV-Z]{26}/);
  await expect(page.getByTestId('consent-status')).toHaveText('Incompleta');
  await expect(page.getByText(CONSENT_MESSAGES.incomplete).first()).toBeVisible();

  // Marca e liga pela Biblioteca.
  await page.goto(`/painel/biblioteca?cliente=${client.ulid}`);
  const ownerDialog = await openMediaDetails(page, filename);
  await ownerDialog.getByLabel('Aparece e pode ser reconhecido').check();
  await ownerDialog.getByRole('button', { name: 'Salvar marcação' }).click();
  await expect(ownerDialog.getByText(CONSENT_MESSAGES.presenceSaved)).toBeVisible();
  await ownerDialog.getByLabel('Autorização', { exact: true }).selectOption({ index: 0 });
  await ownerDialog.getByRole('button', { name: 'Ligar', exact: true }).click();
  await expect(ownerDialog.getByText(CONSENT_MESSAGES.linkedOne)).toBeVisible();

  // --- Criador: vê a situação, não o nome; não tira a marcação; a lista é 403. ---
  await page.context().clearCookies();
  await login(page, DEMO.criador.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/biblioteca?cliente=${client.ulid}`);
  const dialog = await openMediaDetails(page, filename);
  const linked = dialog.getByTestId('linked-consents');
  await expect(linked).toContainText('Autorização de imagem');
  await expect(linked).toContainText('Incompleta');
  await expect(linked).not.toContainText(person);
  await expect(dialog.getByText(CONSENT_MESSAGES.noPermissionNames)).toBeVisible();
  await expect(dialog.getByLabel('Não aparece paciente')).toBeDisabled();
  await expect(dialog.getByText(CONSENT_MESSAGES.presenceLowerForbidden)).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Ligar autorização' })).toHaveCount(0);
  await expectFitsPhone(page);

  const denied = await page.goto(`/painel/clientes/${client.ulid}/autorizacoes`);
  expect(denied?.status()).toBe(403);
});
