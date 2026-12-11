import type { Locator, Page, Route } from '@playwright/test';
import { ulid as newUlid } from 'ulid';
import { encryptForApp } from './app-crypto';
import { expectFocusInside } from './approval-helpers';
import { textContrast } from './contrast-helpers';
import { agencyUser } from './dashboard-helpers';
import { expect, login, test, waitForHydration } from './fixtures';
import {
  expectNoHorizontalOverflow,
  planningClient,
  suffix,
  withDatabase,
} from './planning-helpers';

/**
 * Nuvem (Fase C, passo C3; ARQUITETURA, seção 26), no celular e no desktop, com o servidor
 * falso das APIs (scripts/e2e-fake-apis.mjs): conectar o Google Drive e o OneDrive pelo
 * detalhe do cliente, abrir o seletor na biblioteca, navegar numa pasta do OneDrive, importar
 * (o worker baixa, valida e gera a miniatura), ver a mídia na grade, desconectar.
 *
 * A tela de autorização do provedor é interceptada com `page.route` (o teste lê o `state` da
 * URL do Google/Microsoft e devolve ao navegador o callback com o `code` do cenário). O Google
 * Picker de verdade precisa da internet (apis.google.com e o iframe do docs.google.com): aqui o
 * `api.js` é trocado por um seletor falso que devolve os arquivos "escolhidos" pelo mesmo
 * callback do Picker real (`PICKED` com `docs[].id`); o resto do caminho (token do Picker pela
 * rota, importação, worker, grade) é o de verdade. Limite registrado na seção 26 e em
 * PENDENCIAS: o Picker real só se confirma com uma conta Google de verdade.
 */

type CloudScenario = {
  email: string;
  name?: string;
  folder?: string;
  long?: string;
  /** "grant": o provedor recusa a renovação; "list": a lista do OneDrive responde 503. */
  fail?: 'grant' | 'list';
  /** A raiz do OneDrive vem vazia. */
  empty?: boolean;
};

function codeFor(scenario: CloudScenario): string {
  return `e2e.${Buffer.from(JSON.stringify(scenario)).toString('base64url')}`;
}

function imageId(name: string): string {
  return `img.${Buffer.from(name).toString('base64url')}`;
}

const AUTHORIZE: Record<'google' | 'microsoft', string> = {
  google: 'https://accounts.google.com/o/oauth2/v2/auth',
  microsoft: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
};

/** "Conectar …": busca no servidor sem seguir o redirecionamento e devolve o callback. */
async function interceptCloudAuthorization(
  page: Page,
  slug: 'google' | 'microsoft',
  query: (state: string) => string,
): Promise<void> {
  await page.route(`**/painel/integracoes/nuvem/${slug}/conectar/**`, async (route: Route) => {
    const response = await route.fetch({ maxRedirects: 0 });
    const authorize = new URL(response.headers().location ?? '');
    expect(`${authorize.origin}${authorize.pathname}`).toBe(AUTHORIZE[slug]);
    const state = authorize.searchParams.get('state') ?? '';
    expect(state).toMatch(/^[A-Za-z0-9]{40}$/);
    await route.fulfill({
      status: 302,
      headers: {
        location: new URL(
          `/api/oauth/${slug}/callback?${query(state)}`,
          route.request().url(),
        ).toString(),
      },
    });
  });
}

const SERVER_ERROR_ONEDRIVE =
  'O OneDrive está instável no momento. Tente de novo em alguns minutos.';
const LOST_ONEDRIVE =
  'O OneDrive não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente.';
const LOST_GOOGLE =
  'O Google Drive não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente.';

/**
 * Conexão gravada direto no banco, com os tokens do cenário do servidor falso cifrados como o
 * servidor faria (para montar várias contas sem passar pelo OAuth a cada uma).
 */
async function insertCloudConnection(seed: {
  clientId: number;
  userId: number;
  provider: 'google_drive' | 'onedrive';
  scenario: CloudScenario;
  status?: 'connected' | 'expired';
  lastError?: string;
  /** Token já vencido: a primeira chamada renova. */
  tokenExpired?: boolean;
}): Promise<{ id: number; ulid: string }> {
  const code = codeFor(seed.scenario);
  const google = seed.provider === 'google_drive';
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string; ulid: string }>(
      `insert into cloud_connections (ulid, client_id, user_id, provider, account_id,
         account_email, account_name, access_token, refresh_token, token_expires_at,
         token_refreshed_at, scopes, status, last_error, consent_given_at, consent_given_by)
       values ($1, $2, $3, $4, $5, $6, $6, $7, $8, now() + make_interval(mins => $9::int), now(),
         $10::jsonb, $11, $12, now(), $3)
       returning id, ulid`,
      [
        newUlid(),
        seed.clientId,
        seed.userId,
        seed.provider,
        `e2e-${suffix()}`,
        seed.scenario.email,
        encryptForApp(google ? `ya29.e2e.${code}` : `EwB.e2e.${code}`),
        encryptForApp(google ? `1//e2e.${code}` : `M.C5.e2e.${code}`),
        seed.tokenExpired ? -10 : 50,
        JSON.stringify(
          google
            ? ['https://www.googleapis.com/auth/drive.file']
            : ['Files.Read', 'offline_access'],
        ),
        seed.status ?? 'connected',
        seed.lastError ?? null,
      ],
    );
    return { id: Number(rows[0]?.id), ulid: String(rows[0]?.ulid) };
  });
}

/** Textos e valor do seletor "Conta" do painel. */
async function accountOptions(panel: Locator): Promise<{ labels: string[]; value: string }> {
  const select = panel.getByLabel('Conta', { exact: true });
  return {
    labels: (await select.locator('option').allTextContents()).map((text) => text.trim()),
    value: await select.inputValue(),
  };
}

/** `api.js` falso: `gapi.load('picker')` e um PickerBuilder que "escolhe" os arquivos dados. */
function fakeGooglePicker(docs: Array<{ id: string; name: string }>): string {
  return `
(function () {
  function Builder() {
    var self = this;
    var callback = function () {};
    ['setOAuthToken', 'setLocale', 'addView', 'enableFeature', 'setDeveloperKey', 'setAppId']
      .forEach(function (name) { self[name] = function () { return self; }; });
    self.setCallback = function (fn) { callback = fn; return self; };
    self.build = function () {
      return { setVisible: function () {
        setTimeout(function () { callback({ action: 'picked', docs: ${JSON.stringify(docs)} }); }, 30);
      } };
    };
  }
  function DocsView() {
    this.setIncludeFolders = function () { return this; };
    this.setSelectFolderEnabled = function () { return this; };
  }
  window.google = { picker: {
    ViewId: { DOCS_IMAGES_AND_VIDEOS: 'DOCS_IMAGES_AND_VIDEOS' },
    Feature: { MULTISELECT_ENABLED: 'MULTISELECT_ENABLED' },
    Action: { PICKED: 'picked', CANCEL: 'cancel' },
    DocsView: DocsView,
    PickerBuilder: Builder,
  } };
  window.gapi = { load: function (name, options) { setTimeout(options.callback, 0); } };
})();`;
}

/** Nenhum texto da região vaza do próprio elemento nem passa da largura da janela. */
async function expectEveryTextFits(region: Locator): Promise<void> {
  await expect
    .poll(() =>
      region.evaluate((root) => {
        const width = document.documentElement.clientWidth;
        const elements = [root, ...Array.from(root.querySelectorAll('li, p, span, button, a'))];
        return elements
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            return element.scrollWidth - element.clientWidth > 1 || Math.round(rect.right) > width;
          })
          .map((element) => (element.textContent ?? '').slice(0, 40));
      }),
    )
    .toEqual([]);
}

/**
 * Lista das importações: fica no seletor (fora do painel do provedor), para o resultado não se
 * perder quando o painel fecha (MIDIA-350, MIDIA-034).
 */
function importsList(scope: Page | Locator): Locator {
  return scope.getByTestId('seletor-nuvem').getByTestId('importacoes-nuvem');
}

/** Respostas da rota do token do Picker que não são a do servidor (proxy, sessão, permissão). */
const PICKER_TOKEN_ROUTE = '**/api/nuvem/*/token';

const PICKER = {
  noAccess: 'Não foi possível obter acesso ao Google Drive. Reconecte a conta.',
  scriptFailed:
    'Não foi possível carregar o seletor do Google. Verifique a conexão e tente de novo.',
  loadFailed: 'O seletor do Google não carregou. Tente de novo em instantes.',
  session: 'Sua sessão terminou. Entre de novo e abra o Google Drive outra vez.',
  forbidden:
    'A sua conta não tem permissão para usar o Google Drive deste cliente. Peça a um gestor da agência para revisar o seu acesso.',
  badResponse:
    'O servidor não respondeu direito agora (ele pode estar sendo atualizado). Aguarde alguns instantes e tente de novo.',
  offline:
    'Sem conexão com a internet: o seletor do Google não abriu. Confira a conexão e tente de novo.',
};

async function openClient(page: Page, ulid: string): Promise<Locator> {
  await page.goto(`/painel/clientes/${ulid}`);
  const section = page.getByRole('region', { name: 'Arquivos na nuvem' });
  await expect(section).toBeVisible();
  return section;
}

async function openLibraryPicker(page: Page, clientUlid: string, provider: string) {
  await page.goto(`/painel/biblioteca?cliente=${clientUlid}`);
  const choose = page.getByTestId('seletor-nuvem').getByRole('button', {
    name: `Escolher do ${provider}`,
  });
  await waitForHydration(choose);
  await choose.click();
  // O botão vira "Fechar …" com aria-expanded (MIDIA-197).
  await expect(
    page.getByTestId('seletor-nuvem').getByRole('button', { name: `Fechar ${provider}` }),
  ).toHaveAttribute('aria-expanded', 'true');
}

test.describe('Nuvem: conexão, seletor e importação', () => {
  // Sem o service worker: o `page.route` da ida ao provedor não pode ser contornado por ele.
  test.use({ serviceWorkers: 'block' });

  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'wait' });
  });

  test('Google Drive: conectar pelo cliente, escolher no seletor do Google, ver a miniatura na grade e desconectar', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const client = await planningClient(`Cliente Nuvem G ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const email = `drive-${suffix()}@padaria-e2e.test`;
    await login(page, gestor.email);
    await page.waitForURL('**/painel');

    const section = await openClient(page, client.ulid);
    await expect(section.getByText('Nenhuma nuvem conectada')).toBeVisible();
    const connect = section.getByRole('link', { name: 'Conectar Google Drive' });
    await waitForHydration(connect);
    await interceptCloudAuthorization(
      page,
      'google',
      (state) => `code=${codeFor({ email })}&state=${state}`,
    );
    await connect.click();
    await page.waitForURL(new RegExp(`/painel/clientes/${client.ulid}\\?retorno=`));
    const alert = page.getByText(
      `Google Drive conectado ao cliente ${client.name} (${email}). Agora os arquivos dessa conta podem entrar na biblioteca.`,
    );
    await expect(alert).toBeVisible();
    expect(await textContrast(alert)).toBeGreaterThanOrEqual(4.5);
    await expectFocusInside(page);
    const list = page.getByTestId('conexoes-nuvem');
    await expect(list.getByText(`Google Drive · ${email}`)).toBeVisible();
    const badge = list.getByText('Conectada', { exact: true });
    await expect(badge).toBeVisible();
    expect(await textContrast(badge)).toBeGreaterThanOrEqual(4.5);
    await page.unrouteAll({ behavior: 'wait' });

    // Biblioteca: o seletor do Google (falso) devolve o arquivo escolhido; o worker importa.
    const name = `banner-${suffix()}.jpg`;
    await page.route('https://apis.google.com/js/api.js', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/javascript',
        body: fakeGooglePicker([{ id: imageId(name), name }]),
      }),
    );
    await openLibraryPicker(page, client.ulid, 'Google Drive');
    const panel = page.getByTestId('painel-nuvem-google_drive');
    await expect(panel).toContainText(`Conta: ${email}`);
    await expect(panel).toContainText(
      'O Google só mostra ao sistema os arquivos que você escolher no seletor.',
    );
    const empty = panel.getByText('Nenhum arquivo escolhido ainda.', { exact: false });
    await expect(empty).toBeVisible();
    expect(await textContrast(empty)).toBeGreaterThanOrEqual(4.5);
    const open = panel.getByRole('button', { name: 'Abrir o Google Drive' });
    await waitForHydration(open);
    await open.click();
    const imports = importsList(page);
    const done = imports.getByText(`"${name}" entrou na biblioteca.`);
    await expect(done).toBeVisible({ timeout: 60_000 });
    expect(await textContrast(done)).toBeGreaterThanOrEqual(4.5);
    const item = page.getByTestId('media-item').filter({ hasText: name });
    await expect(item).toBeVisible({ timeout: 15_000 });
    const thumb = item.getByRole('img', { name });
    await expect
      .poll(() => thumb.evaluate((img: HTMLImageElement) => img.naturalWidth), {
        timeout: 15_000,
      })
      .toBeGreaterThan(0);
    await expectFocusInside(page);
    await expectNoHorizontalOverflow(page);

    // Desconectar: a conta continua listada, com "Reconectar"; a mídia importada fica.
    await openClient(page, client.ulid);
    await expect(list).toContainText('1 arquivo(s) importado(s)');
    const disconnect = list.getByRole('button', { name: 'Desconectar' });
    await waitForHydration(disconnect);
    await disconnect.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(`Desconectar Google Drive (${email})?`);
    await dialog.getByRole('button', { name: 'Desconectar' }).click();
    await expect(
      page.getByText(
        'Google Drive desconectado. 1 arquivo(s) importado(s) continuam na biblioteca, mas só publicam depois de reconectar.',
      ),
    ).toBeVisible();
    await expect(list.getByRole('link', { name: 'Reconectar' })).toBeVisible();
    await expect(list.getByRole('button', { name: 'Desconectar' })).toHaveCount(0);
    await expectFocusInside(page);

    // No seletor, a conexão desfeita mostra a caixa com o motivo e "Reconectar" (MIDIA-199).
    await openLibraryPicker(page, client.ulid, 'Google Drive');
    const broken = page.getByTestId('painel-nuvem-google_drive');
    const reason = broken.getByText(
      'Conexão desfeita pela equipe. Clique em "Reconectar" para voltar a usar arquivos desta conta.',
    );
    await expect(reason).toBeVisible();
    expect(await textContrast(reason)).toBeGreaterThanOrEqual(4.5);
    await expect(broken.getByRole('link', { name: 'Reconectar Google Drive' })).toBeVisible();
    await expect(broken.getByRole('button', { name: 'Abrir o Google Drive' })).toHaveCount(0);
    await expect(broken.getByTestId('itens-nuvem')).toHaveCount(0);
  });

  test('OneDrive: conectar, entrar numa pasta, importar e ver a miniatura; nome longo sem espaço não alarga a tela', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const client = await planningClient(`Cliente Nuvem M ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const email = `onedrive_${'y'.repeat(60)}_${suffix()}@agencia-e2e.test`;
    const folder = `Campanha_${'n'.repeat(70)}_${suffix()}`;
    const long = `foto_${'x'.repeat(120)}_${suffix()}.jpg`;
    await login(page, gestor.email);
    await page.waitForURL('**/painel');

    const section = await openClient(page, client.ulid);
    const connect = section.getByRole('link', { name: 'Conectar OneDrive' });
    await waitForHydration(connect);
    await interceptCloudAuthorization(
      page,
      'microsoft',
      (state) => `code=${codeFor({ email, folder, long })}&state=${state}`,
    );
    await connect.click();
    await page.waitForURL(new RegExp(`/painel/clientes/${client.ulid}\\?retorno=`));
    await expect(
      page.getByText(`OneDrive conectado ao cliente ${client.name} (${email}).`, { exact: false }),
    ).toBeVisible();
    const list = page.getByTestId('conexoes-nuvem');
    await expect(list.getByText(`OneDrive · ${email}`)).toBeVisible();
    await expectEveryTextFits(section);
    await expectNoHorizontalOverflow(page);
    await page.unrouteAll({ behavior: 'wait' });

    await openLibraryPicker(page, client.ulid, 'OneDrive');
    const panel = page.getByTestId('painel-nuvem-onedrive');
    const items = panel.getByTestId('itens-nuvem');
    const folderButton = items.getByRole('button', { name: folder });
    await expect(folderButton).toBeVisible();
    await expect(items.getByText(long)).toBeVisible();
    await expectEveryTextFits(panel);
    await expectNoHorizontalOverflow(page);

    // Entrar na pasta: o foco vai para a pasta atual no caminho (nunca para o <body>).
    await folderButton.click();
    const current = panel.getByRole('navigation', { name: 'Pastas' }).locator('[aria-current]');
    await expect(current).toHaveText(folder);
    await expect(current).toBeFocused();
    await expect(items.getByText('precos.xlsx')).toBeVisible();
    const notMedia = items.getByText('não é mídia');
    await expect(notMedia).toBeVisible();
    expect(await textContrast(notMedia)).toBeGreaterThanOrEqual(4.5);
    const importOne = items.getByRole('button', { name: /^Importar vitrine-/ });
    await waitForHydration(importOne);
    const vitrine = ((await importOne.getAttribute('aria-label')) ?? '').replace('Importar ', '');
    await importOne.click();
    const imports = importsList(page);
    await expect(imports.getByText(`"${vitrine}" entrou na biblioteca.`)).toBeVisible({
      timeout: 60_000,
    });
    await expectFocusInside(page);
    const grid = page.getByTestId('media-item').filter({ hasText: vitrine });
    await expect(grid).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(
        () =>
          grid
            .getByRole('img', { name: vitrine })
            .evaluate((img: HTMLImageElement) => img.naturalWidth),
        { timeout: 15_000 },
      )
      .toBeGreaterThan(0);

    // Voltar para o início e importar o arquivo de nome longo, sem espaço.
    await panel
      .getByRole('navigation', { name: 'Pastas' })
      .getByRole('button', { name: 'Início' })
      .click();
    await expect(current).toHaveText('Início');
    await expect(current).toBeFocused();
    const importLong = items.getByRole('button', { name: `Importar ${long}` });
    await importLong.click();
    await expect(imports.getByText(`"${long}" entrou na biblioteca.`)).toBeVisible({
      timeout: 60_000,
    });
    await expect(page.getByTestId('media-item').filter({ hasText: long })).toBeVisible({
      timeout: 15_000,
    });
    await expectEveryTextFits(panel);
    await expectNoHorizontalOverflow(page);
    await expectFocusInside(page);

    // Fechar e abrir de novo volta à raiz, sem o erro nem a lista de antes (MIDIA-092).
    await items.getByRole('button', { name: folder }).click();
    await expect(current).toHaveText(folder);
    const picker = page.getByTestId('seletor-nuvem');
    await picker.getByRole('button', { name: 'Fechar OneDrive' }).click();
    await expect(panel).toHaveCount(0);
    await picker.getByRole('button', { name: 'Escolher do OneDrive' }).click();
    await expect(
      page
        .getByTestId('painel-nuvem-onedrive')
        .getByRole('navigation', { name: 'Pastas' })
        .locator('[aria-current]'),
    ).toHaveText('Início');
  });

  test('OneDrive com três contas: "Conta" com " (reconectar)", começa na primeira saudável; trocar de conta volta a trilha para "Início" e limpa o erro (MIDIA-197, MIDIA-092)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const client = await planningClient(`Cliente Nuvem contas ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const tag = suffix();
    const broken = `a-quebrada-${tag}@agencia-e2e.test`;
    const healthy = `b-${tag}@agencia-e2e.test`;
    const unstable = `c_${'y'.repeat(60)}_${tag}@agencia-e2e.test`;
    const folder = `Pasta B ${tag}`;
    await insertCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      provider: 'onedrive',
      scenario: { email: broken },
      status: 'expired',
      lastError: LOST_ONEDRIVE,
    });
    const good = await insertCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      provider: 'onedrive',
      scenario: { email: healthy, folder },
    });
    const failing = await insertCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      provider: 'onedrive',
      scenario: { email: unstable, fail: 'list' },
    });
    await login(page, gestor.email);
    await page.waitForURL('**/painel');

    await openLibraryPicker(page, client.ulid, 'OneDrive');
    const panel = page.getByTestId('painel-nuvem-onedrive');
    const items = panel.getByTestId('itens-nuvem');
    const current = panel.getByRole('navigation', { name: 'Pastas' }).locator('[aria-current]');
    // A conta quebrada aparece com " (reconectar)"; o painel abre na primeira saudável.
    expect(await accountOptions(panel)).toEqual({
      labels: [`${broken} (reconectar)`, healthy, unstable],
      value: good.ulid,
    });
    await items.getByRole('button', { name: folder }).click();
    await expect(current).toHaveText(folder);
    await expect(current).toBeFocused();

    // Trocar para a conta com a lista em erro: trilha de volta ao início e o erro junto da lista.
    const select = panel.getByLabel('Conta', { exact: true });
    await select.selectOption(failing.ulid);
    await expect(current).toHaveText('Início');
    const error = panel.getByText(SERVER_ERROR_ONEDRIVE);
    await expect(error).toBeVisible();
    expect(await textContrast(error)).toBeGreaterThanOrEqual(4.5);
    await expect(items).toHaveCount(0);
    await expectEveryTextFits(panel);
    await expectNoHorizontalOverflow(page);

    // De volta à saudável: o erro some e a raiz dela aparece.
    await select.selectOption(good.ulid);
    await expect(current).toHaveText('Início');
    await expect(panel.getByText(SERVER_ERROR_ONEDRIVE)).toHaveCount(0);
    await expect(items.getByRole('button', { name: folder })).toBeVisible();

    // A conta quebrada mostra a caixa com o motivo e "Reconectar", sem lista.
    await select.selectOption({ label: `${broken} (reconectar)` });
    const box = panel.getByTestId('nuvem-reconectar');
    await expect(box).toContainText(LOST_ONEDRIVE);
    await expect(box.getByRole('link', { name: 'Reconectar OneDrive' })).toBeVisible();
    await expect(items).toHaveCount(0);
    await expectFocusInside(page);
    await expectNoHorizontalOverflow(page);
  });

  test('Google com duas contas saudáveis e uma a refazer: o token do Picker é o da conta escolhida no momento, e o que entra passa a aparecer na lista (MIDIA-396, MIDIA-197, MIDIA-377)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const client = await planningClient(`Cliente Nuvem Picker ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const tag = suffix();
    const broken = `a-quebrada-${tag}@padaria-e2e.test`;
    const first = `b-${tag}@padaria-e2e.test`;
    const second = `c_${'z'.repeat(60)}_${tag}@padaria-e2e.test`;
    await insertCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      provider: 'google_drive',
      scenario: { email: broken },
      status: 'expired',
      lastError: LOST_GOOGLE,
    });
    const firstConnection = await insertCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      provider: 'google_drive',
      scenario: { email: first },
    });
    const secondConnection = await insertCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      provider: 'google_drive',
      scenario: { email: second },
    });
    const name = `escolhido-${suffix()}.jpg`;
    await page.route('https://apis.google.com/js/api.js', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/javascript',
        body: fakeGooglePicker([{ id: imageId(name), name }]),
      }),
    );
    await login(page, gestor.email);
    await page.waitForURL('**/painel');

    await openLibraryPicker(page, client.ulid, 'Google Drive');
    const panel = page.getByTestId('painel-nuvem-google_drive');
    expect(await accountOptions(panel)).toEqual({
      labels: [`${broken} (reconectar)`, first, second],
      value: firstConnection.ulid,
    });
    await expect(
      panel.getByText('Nenhum arquivo escolhido ainda.', { exact: false }),
    ).toBeVisible();

    // Troca para a segunda conta: o token sai para ela, não para a que abriu o painel.
    await panel.getByLabel('Conta', { exact: true }).selectOption(secondConnection.ulid);
    const open = panel.getByRole('button', { name: 'Abrir o Google Drive' });
    await waitForHydration(open);
    const tokenRequest = page.waitForRequest((request) =>
      new URL(request.url()).pathname.startsWith('/api/nuvem/'),
    );
    await open.click();
    expect(new URL((await tokenRequest).url()).pathname).toBe(
      `/api/nuvem/${secondConnection.ulid}/token`,
    );
    const imports = importsList(page);
    await expect(imports.getByText(`"${name}" entrou na biblioteca.`)).toBeVisible({
      timeout: 60_000,
    });
    // A lista "o que já foi escolhido" é refeita: o arquivo aparece e o vazio some (MIDIA-377).
    await expect(panel.getByTestId('itens-nuvem').getByText(name)).toBeVisible();
    await expect(panel.getByText('Nenhum arquivo escolhido ainda.', { exact: false })).toHaveCount(
      0,
    );
    await expectEveryTextFits(panel);
    await expectNoHorizontalOverflow(page);
    await expectFocusInside(page);
  });

  test('OneDrive: renovação recusada ao listar troca a lista pela caixa "Reconectar" na hora, sem recarregar (MIDIA-395)', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente Nuvem expira ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    await insertCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      provider: 'onedrive',
      scenario: { email: `revogada-${suffix()}@agencia-e2e.test`, fail: 'grant' },
      tokenExpired: true,
    });
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await openLibraryPicker(page, client.ulid, 'OneDrive');
    const panel = page.getByTestId('painel-nuvem-onedrive');
    const box = panel.getByTestId('nuvem-reconectar');
    await expect(box).toContainText(LOST_ONEDRIVE);
    const reconnect = box.getByRole('link', { name: 'Reconectar OneDrive' });
    await expect(reconnect).toBeVisible();
    await expect(reconnect).toHaveAttribute(
      'href',
      `/painel/integracoes/nuvem/microsoft/conectar/${client.ulid}`,
    );
    expect(await textContrast(box.getByText(LOST_ONEDRIVE))).toBeGreaterThanOrEqual(4.5);
    await expect(panel.getByTestId('itens-nuvem')).toHaveCount(0);
    await expectFocusInside(page);
    await expectNoHorizontalOverflow(page);
  });

  test('importação sem resposta: queda de rede na consulta vira "sem conexão" e, passado o limite, o arquivo sai de "Importando…" com o que fazer (MIDIA-350)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    // Relógio da página controlado pelo teste (o tempo corre normalmente até o avanço).
    await page.clock.install();
    const client = await planningClient(`Cliente Nuvem demora ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const folder = `Pasta ${suffix()}`;
    await insertCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      provider: 'onedrive',
      scenario: { email: `demora-${suffix()}@agencia-e2e.test`, folder },
    });
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await openLibraryPicker(page, client.ulid, 'OneDrive');
    const panel = page.getByTestId('painel-nuvem-onedrive');
    await panel.getByTestId('itens-nuvem').getByRole('button', { name: folder }).click();
    const importOne = panel.getByRole('button', { name: /^Importar vitrine-/ });
    await waitForHydration(importOne);
    const vitrine = ((await importOne.getAttribute('aria-label')) ?? '').replace('Importar ', '');

    // Só a consulta da situação (Server Action com um único argumento: a lista de ids) cai.
    await page.route('**/painel/biblioteca**', (route) => {
      const request = route.request();
      return request.method() === 'POST' &&
        request.headers()['next-action'] !== undefined &&
        (request.postData() ?? '').startsWith('[[')
        ? route.abort('internetdisconnected')
        : route.continue();
    });
    await importOne.click();
    const imports = importsList(page);
    await expect(imports.getByText(`Importando "${vitrine}"…`)).toBeVisible();
    const offline = page.getByTestId('seletor-nuvem').getByTestId('importacoes-aviso');
    await expect(offline).toHaveText(
      'Sem conexão com a internet: a nuvem não respondeu. Confira a conexão e tente de novo; nada foi importado enquanto isso.',
    );
    expect(await textContrast(offline)).toBeGreaterThanOrEqual(4.5);
    await expectFocusInside(page);

    // Passados ~4 min sem resposta, a tela para de esperar e diz o que fazer.
    await page.clock.fastForward('04:10');
    const slow = imports.getByText(
      `A importação de "${vitrine}" está demorando mais que o normal. Atualize a página em alguns minutos para ver se o arquivo entrou na biblioteca; se não entrou, importe de novo.`,
    );
    await expect(slow).toBeVisible();
    expect(await textContrast(slow)).toBeGreaterThanOrEqual(4.5);
    await expect(offline).toHaveCount(0);
    await expect(imports.getByText(`Importando "${vitrine}"…`)).toHaveCount(0);
    await expectFocusInside(page);
    await expectNoHorizontalOverflow(page);

    // O que a mensagem manda fazer funciona: o worker importou; ao atualizar, está na grade.
    await page.unrouteAll({ behavior: 'wait' });
    await expect
      .poll(
        async () => {
          await page.reload();
          return page.getByTestId('media-item').filter({ hasText: vitrine }).count();
        },
        { timeout: 60_000 },
      )
      .toBe(1);
  });

  test('composer: importar do OneDrive dentro da biblioteca do post põe a mídia no post, mesmo fechando o painel e a biblioteca antes de o worker terminar (MIDIA-034, MIDIA-350)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const client = await planningClient(`Cliente Nuvem P ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const email = `composer-${suffix()}@agencia-e2e.test`;
    const folder = `Campanha ${suffix()}`;
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    const section = await openClient(page, client.ulid);
    const connect = section.getByRole('link', { name: 'Conectar OneDrive' });
    await waitForHydration(connect);
    await interceptCloudAuthorization(
      page,
      'microsoft',
      (state) => `code=${codeFor({ email, folder })}&state=${state}`,
    );
    await connect.click();
    await expect(page.getByTestId('conexoes-nuvem').getByText(`OneDrive · ${email}`)).toBeVisible();
    await page.unrouteAll({ behavior: 'wait' });

    await page.goto(`/painel/posts/novo?cliente=${client.ulid}`);
    const library = page.getByRole('button', { name: 'Escolher da biblioteca' });
    await waitForHydration(library);
    await library.click();
    const picker = page.getByTestId('media-picker');
    const choose = picker
      .getByTestId('seletor-nuvem')
      .getByRole('button', { name: 'Escolher do OneDrive' });
    await waitForHydration(choose);
    await choose.click();
    const panel = picker.getByTestId('painel-nuvem-onedrive');
    await panel.getByTestId('itens-nuvem').getByRole('button', { name: folder }).click();
    const importOne = panel.getByRole('button', { name: /^Importar vitrine-/ });
    await waitForHydration(importOne);
    const vitrine = ((await importOne.getAttribute('aria-label')) ?? '').replace('Importar ', '');

    // A consulta da situação (Server Action com um argumento só: a lista de ids) fica sem rede
    // até o painel e a biblioteca fecharem: o resultado só chega depois de fechados.
    let offline = true;
    await page.route('**/painel/posts/novo**', (route) => {
      const request = route.request();
      return offline &&
        request.method() === 'POST' &&
        request.headers()['next-action'] !== undefined &&
        (request.postData() ?? '').startsWith('[["')
        ? route.abort('internetdisconnected')
        : route.continue();
    });
    await importOne.click();
    await expect(importsList(picker).getByText(`Importando "${vitrine}"…`)).toBeVisible();
    const closePanel = picker
      .getByTestId('seletor-nuvem')
      .getByRole('button', { name: 'Fechar OneDrive' });
    await closePanel.click();
    await expect(panel).toHaveCount(0);
    await expectFocusInside(page);
    const closeLibrary = page.getByRole('button', { name: 'Fechar biblioteca' });
    await closeLibrary.click();
    await expect(page.getByRole('button', { name: 'Escolher da biblioteca' })).toBeFocused();
    // O worker termina com tudo fechado (a mídia está na biblioteca do cliente).
    await expect
      .poll(
        () =>
          withDatabase(async (db) => {
            const { rows } = await db.query<{ total: string }>(
              'select count(*) as total from media_assets where client_id = $1 and deleted_at is null',
              [client.id],
            );
            return Number(rows[0]?.total ?? 0);
          }),
        { timeout: 60_000 },
      )
      .toBe(1);
    await expect(page.getByTestId('selected-media')).toHaveCount(0);
    offline = false;
    await page.unrouteAll({ behavior: 'wait' });

    // A consulta volta: o que entrou pela nuvem vai direto para o post, como o arquivo enviado
    // ali (MIDIA-034), sem reabrir nada.
    await expect(page.getByTestId('selected-media')).toHaveCount(1, { timeout: 30_000 });
    await expect(page.getByTestId('media-count')).toHaveText('1/1');
    await expectFocusInside(page);
    // Reaberta, a biblioteca mostra o resultado da importação (o painel volta à raiz, MIDIA-092).
    await page.getByRole('button', { name: 'Escolher da biblioteca' }).click();
    const done = importsList(picker).getByText(`"${vitrine}" entrou na biblioteca.`);
    await expect(done).toBeVisible();
    expect(await textContrast(done)).toBeGreaterThanOrEqual(4.5);
    await expectNoHorizontalOverflow(page);
  });

  test('composer: com a biblioteca do post fechada, o aviso "sem conexão" e a falha da importação aparecem junto da mídia, numa região viva, uma vez só — reabrir não repete a mensagem (MIDIA-350, MIDIA-034)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const client = await planningClient(`Cliente Nuvem falha ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    await insertCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      provider: 'google_drive',
      scenario: { email: `falha-${suffix()}@padaria-e2e.test` },
    });
    // Um arquivo que o Google não tem mais (o servidor falso responde 404): o job falha. O nome
    // longo, sem espaço, é o que o Picker informou (aparece em "Importando…").
    const name = `sumido_${'k'.repeat(120)}_${suffix()}.jpg`;
    await page.route('https://apis.google.com/js/api.js', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/javascript',
        body: fakeGooglePicker([{ id: `sumido.${suffix()}`, name }]),
      }),
    );
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await page.goto(`/painel/posts/novo?cliente=${client.ulid}`);
    const library = page.getByRole('button', { name: 'Escolher da biblioteca' });
    await waitForHydration(library);
    await library.click();
    const picker = page.getByTestId('media-picker');
    const choose = picker
      .getByTestId('seletor-nuvem')
      .getByRole('button', { name: 'Escolher do Google Drive' });
    await waitForHydration(choose);
    await choose.click();
    const open = picker
      .getByTestId('painel-nuvem-google_drive')
      .getByRole('button', { name: 'Abrir o Google Drive' });
    await waitForHydration(open);

    // A consulta da situação (Server Action com um argumento só: a lista de ids) fica sem rede
    // até a biblioteca fechar: o aviso e o resultado só chegam com ela fechada.
    let offline = true;
    await page.route('**/painel/posts/novo**', (route) => {
      const request = route.request();
      return offline &&
        request.method() === 'POST' &&
        request.headers()['next-action'] !== undefined &&
        (request.postData() ?? '').startsWith('[["')
        ? route.abort('internetdisconnected')
        : route.continue();
    });
    await open.click();
    await expect(importsList(picker).getByText(`Importando "${name}"…`)).toBeVisible();
    const closeLibrary = page.getByRole('button', { name: 'Fechar biblioteca' });
    await closeLibrary.click();
    await expect(picker).toBeHidden();
    await expect(library).toBeFocused();

    // Fechada: a lista e o aviso ficam junto da mídia do post, fora da biblioteca escondida.
    const outside = page.getByTestId('post-importacoes-nuvem');
    const offlineNotice = outside.getByTestId('importacoes-aviso');
    await expect(offlineNotice).toHaveText(
      'Sem conexão com a internet: a nuvem não respondeu. Confira a conexão e tente de novo; nada foi importado enquanto isso.',
    );
    await expect(offlineNotice).toHaveAttribute('role', 'status');
    expect(await textContrast(offlineNotice)).toBeGreaterThanOrEqual(4.5);
    await expect(outside.getByText(`Importando "${name}"…`)).toBeVisible();
    await expectEveryTextFits(outside);
    await expectNoHorizontalOverflow(page);
    await expect(library).toBeFocused();

    // A rede volta: a consulta traz a falha do job, visível e anunciada (região viva), sem tirar
    // o foco do botão e sem nada no post.
    offline = false;
    const failureText =
      'O arquivo não existe mais no Google Drive ou o acesso a ele foi removido. Escolha o arquivo de novo.';
    const failure = outside.getByText(failureText, { exact: true });
    await expect(failure).toBeVisible({ timeout: 60_000 });
    expect(await textContrast(failure)).toBeGreaterThanOrEqual(4.5);
    await expect(outside.getByTestId('importacoes-nuvem')).toHaveAttribute('aria-live', 'polite');
    await expect(offlineNotice).toHaveCount(0);
    await expect(outside.getByText(`Importando "${name}"…`)).toHaveCount(0);
    await expect(page.getByTestId('selected-media')).toHaveCount(0);
    await expect(page.getByText(failureText, { exact: true })).toHaveCount(1);
    await expect(library).toBeFocused();
    await expectEveryTextFits(outside);
    await expectNoHorizontalOverflow(page);

    // Reaberta: a mensagem volta para dentro do seletor, sem repetir do lado de fora.
    await library.click();
    await expect(importsList(picker).getByText(failureText, { exact: true })).toBeVisible();
    await expect(outside.getByTestId('importacoes-nuvem')).toHaveCount(0);
    await expect(page.getByText(failureText, { exact: true })).toHaveCount(1);
    await expect(closeLibrary).toBeFocused();

    // Fechada de novo: de volta junto da mídia, ainda uma vez só.
    await closeLibrary.click();
    await expect(failure).toBeVisible();
    await expect(page.getByText(failureText, { exact: true })).toHaveCount(1);
    await expect(library).toBeFocused();
  });

  test('composer: a importação termina com a biblioteca do post fechada, mas a leitura que põe a mídia no post cai: o aviso aparece junto da mídia, não só "entrou na biblioteca" (M19)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const client = await planningClient(`Cliente Nuvem aviso ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const folder = `Campanha ${suffix()}`;
    await insertCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      provider: 'onedrive',
      scenario: { email: `aviso-${suffix()}@agencia-e2e.test`, folder },
    });
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await page.goto(`/painel/posts/novo?cliente=${client.ulid}`);
    const library = page.getByRole('button', { name: 'Escolher da biblioteca' });
    await waitForHydration(library);
    await library.click();
    const picker = page.getByTestId('media-picker');
    const choose = picker
      .getByTestId('seletor-nuvem')
      .getByRole('button', { name: 'Escolher do OneDrive' });
    await waitForHydration(choose);
    await choose.click();
    const panel = picker.getByTestId('painel-nuvem-onedrive');
    await panel.getByTestId('itens-nuvem').getByRole('button', { name: folder }).click();
    const importOne = panel.getByRole('button', { name: /^Importar vitrine-/ });
    await waitForHydration(importOne);
    const vitrine = ((await importOne.getAttribute('aria-label')) ?? '').replace('Importar ', '');

    // A consulta da situação fica sem rede até a biblioteca fechar; a leitura que põe a mídia
    // importada no post (GET /api/midia/selecao?ids=…) cai sem rede até o fim.
    let offline = true;
    await page.route('**/painel/posts/novo**', (route) => {
      const request = route.request();
      return offline &&
        request.method() === 'POST' &&
        request.headers()['next-action'] !== undefined &&
        (request.postData() ?? '').startsWith('[["')
        ? route.abort('internetdisconnected')
        : route.continue();
    });
    await page.route('**/api/midia/selecao**', (route) =>
      new URL(route.request().url()).searchParams.has('ids')
        ? route.abort('internetdisconnected')
        : route.continue(),
    );
    await importOne.click();
    await expect(importsList(picker).getByText(`Importando "${vitrine}"…`)).toBeVisible();
    const closeLibrary = page.getByRole('button', { name: 'Fechar biblioteca' });
    await closeLibrary.click();
    await expect(picker).toBeHidden();
    await expect(library).toBeFocused();
    await expect
      .poll(
        () =>
          withDatabase(async (db) => {
            const { rows } = await db.query<{ total: string }>(
              'select count(*) as total from media_assets where client_id = $1 and deleted_at is null',
              [client.id],
            );
            return Number(rows[0]?.total ?? 0);
          }),
        { timeout: 60_000 },
      )
      .toBe(1);
    offline = false;

    // A consulta volta com "entrou na biblioteca", e junto dele, fora da biblioteca escondida,
    // o aviso de que não foi para o post e o que fazer (região de alerta, sem tirar o foco).
    const outside = page.getByTestId('post-importacoes-nuvem');
    await expect(outside.getByText(`"${vitrine}" entrou na biblioteca.`)).toBeVisible({
      timeout: 30_000,
    });
    const notice = outside.getByTestId('picker-stored-notice');
    await expect(notice).toHaveText(
      'O arquivo entrou na biblioteca, mas não deu para colocá-lo no post agora. Confira a conexão, abra "Escolher da biblioteca" e escolha o arquivo lá.',
      { timeout: 15_000 },
    );
    await expect(notice).toHaveAttribute('role', 'alert');
    expect(await textContrast(notice)).toBeGreaterThanOrEqual(4.5);
    await expect(page.getByTestId('picker-stored-notice')).toHaveCount(1);
    await expect(page.getByTestId('selected-media')).toHaveCount(0);
    await expect(library).toBeFocused();
    await expectEveryTextFits(outside);
    await expectNoHorizontalOverflow(page);

    // Reaberta: o aviso volta para dentro, falando da lista que agora está à vista, e não
    // repete do lado de fora.
    await library.click();
    const inside = picker.getByTestId('picker-stored-notice');
    await expect(inside).toHaveText(
      'O arquivo entrou na biblioteca, mas não deu para colocá-lo no post agora. Confira a conexão e escolha o arquivo na lista abaixo.',
    );
    await expect(outside.getByTestId('picker-stored-notice')).toHaveCount(0);
    await expect(page.getByTestId('picker-stored-notice')).toHaveCount(1);
    await expect(closeLibrary).toBeFocused();
    await page.unrouteAll({ behavior: 'wait' });
  });

  test('Google Picker no navegador: "Abrindo…" enquanto o token não volta; resposta que não é JSON, sessão, permissão, erro sem "erro", recusa passageira, sem rede, script que não carrega e gapi.load que falha dizem o que fazer, com o foco no botão (MIDIA-168, MIDIA-351, MIDIA-198, TELAS-081)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const client = await planningClient(`Cliente Nuvem Picker erros ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    await insertCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      provider: 'google_drive',
      scenario: { email: `erros_${'w'.repeat(50)}_${suffix()}@padaria-e2e.test` },
    });
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await openLibraryPicker(page, client.ulid, 'Google Drive');
    const panel = page.getByTestId('painel-nuvem-google_drive');
    const open = panel.getByRole('button', { name: 'Abrir o Google Drive' });
    await waitForHydration(open);

    /** Clica, confere o texto exato, o contraste e o foco (no botão, nunca no <body>). */
    async function expectPickerError(text: string): Promise<void> {
      await open.click();
      const message = panel.getByText(text, { exact: true });
      await expect(message).toBeVisible();
      expect(await textContrast(message)).toBeGreaterThanOrEqual(4.5);
      await expect(open).toBeFocused();
      // Erro passageiro: o botão continua, sem a caixa "Reconectar".
      await expect(panel.getByTestId('nuvem-reconectar')).toHaveCount(0);
    }

    async function withTokenReply(
      reply: (route: Route) => Promise<void>,
      text: string,
    ): Promise<void> {
      await page.route(PICKER_TOKEN_ROUTE, reply);
      await expectPickerError(text);
      await page.unroute(PICKER_TOKEN_ROUTE);
    }

    // "Abrindo…" (desabilitado e focado) enquanto o token não volta; depois, a página de erro do
    // proxy (HTML, não JSON).
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(PICKER_TOKEN_ROUTE, async (route) => {
      await held;
      await route.fulfill({
        status: 502,
        contentType: 'text/html',
        body: '<html><body><h1>502 Bad Gateway</h1></body></html>',
      });
    });
    await open.click();
    const busy = panel.getByRole('button', { name: 'Abrindo…' });
    await expect(busy).toBeVisible();
    await expect(busy).toHaveAttribute('aria-disabled', 'true');
    await expect(busy).toBeFocused();
    release();
    const bad = panel.getByText(PICKER.badResponse, { exact: true });
    await expect(bad).toBeVisible();
    expect(await textContrast(bad)).toBeGreaterThanOrEqual(4.5);
    await expect(open).toBeFocused();
    await page.unroute(PICKER_TOKEN_ROUTE);

    // JSON sem `erro` (como o do Laravel): 401 → sessão; 403 → permissão; 500 → sem acesso.
    await withTokenReply(
      (route) => route.fulfill({ status: 401, json: { message: 'Unauthenticated.' } }),
      PICKER.session,
    );
    await withTokenReply(
      (route) => route.fulfill({ status: 403, json: { message: 'This action is unauthorized.' } }),
      PICKER.forbidden,
    );
    await withTokenReply(
      (route) => route.fulfill({ status: 500, json: { message: 'Server Error' } }),
      PICKER.noAccess,
    );
    // Recusa passageira do servidor (409 sem `reconectar`): a mensagem dele, sem a caixa.
    await withTokenReply(
      (route) =>
        route.fulfill({
          status: 409,
          json: {
            erro: 'O Google Drive está instável no momento. Tente de novo em alguns minutos.',
            reconectar: false,
          },
        }),
      'O Google Drive está instável no momento. Tente de novo em alguns minutos.',
    );
    // Sem rede no pedido do token.
    await withTokenReply((route) => route.abort('internetdisconnected'), PICKER.offline);

    // Token de verdade (a rota do servidor), mas o api.js do Google não carrega.
    await page.route('https://apis.google.com/js/api.js', (route) =>
      route.abort('internetdisconnected'),
    );
    await expectPickerError(PICKER.scriptFailed);
    await page.unroute('https://apis.google.com/js/api.js');
    // O api.js carrega, mas o gapi.load('picker') falha.
    await page.route('https://apis.google.com/js/api.js', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/javascript',
        body: 'window.gapi = { load: function (name, options) { setTimeout(options.onerror, 0); } };',
      }),
    );
    await expectPickerError(PICKER.loadFailed);
    await expectEveryTextFits(panel);
    await expectNoHorizontalOverflow(page);
  });

  test('OneDrive: pasta vazia diz "Esta pasta está vazia."; com erro na lista, só o erro, sem o texto de vazio (MIDIA-203, TELAS-146)', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente Nuvem vazia ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const tag = suffix();
    const empty = await insertCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      provider: 'onedrive',
      scenario: { email: `a-vazia-${tag}@agencia-e2e.test`, empty: true },
    });
    const failing = await insertCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      provider: 'onedrive',
      scenario: { email: `b-instavel-${tag}@agencia-e2e.test`, fail: 'list' },
    });
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await openLibraryPicker(page, client.ulid, 'OneDrive');
    const panel = page.getByTestId('painel-nuvem-onedrive');
    const emptyText = panel.getByText('Esta pasta está vazia.', { exact: true });
    expect((await accountOptions(panel)).value).toBe(empty.ulid);
    await expect(emptyText).toBeVisible();
    expect(await textContrast(emptyText)).toBeGreaterThanOrEqual(4.5);
    await expect(panel.getByTestId('itens-nuvem')).toHaveCount(0);

    // Com erro na lista, só o erro (o vazio não aparece junto).
    const select = panel.getByLabel('Conta', { exact: true });
    await select.selectOption(failing.ulid);
    const error = panel.getByText(SERVER_ERROR_ONEDRIVE);
    await expect(error).toBeVisible();
    await expect(emptyText).toHaveCount(0);
    expect(await textContrast(error)).toBeGreaterThanOrEqual(4.5);
    await expectFocusInside(page);

    // De volta à pasta vazia: o erro some e o vazio volta.
    await select.selectOption(empty.ulid);
    await expect(emptyText).toBeVisible();
    await expect(panel.getByText(SERVER_ERROR_ONEDRIVE)).toHaveCount(0);
    await expectFocusInside(page);
    await expectNoHorizontalOverflow(page);
  });

  test('OneDrive expirado sem último erro: a caixa diz "Esta conexão precisa ser refeita."; o gestor vê "Reconectar OneDrive" e o criador só o texto (MIDIA-199, TELAS-145)', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente Nuvem refazer ${suffix()}`, []);
    const gestor = await agencyUser('gestor', [client.id]);
    const criador = await agencyUser('criador', [client.id]);
    await insertCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      provider: 'onedrive',
      scenario: { email: `refazer-${suffix()}@agencia-e2e.test` },
      status: 'expired',
    });
    for (const [who, canReconnect] of [
      [gestor, true],
      [criador, false],
    ] as const) {
      await page.context().clearCookies();
      await login(page, who.email);
      await page.waitForURL('**/painel');
      await openLibraryPicker(page, client.ulid, 'OneDrive');
      const panel = page.getByTestId('painel-nuvem-onedrive');
      const box = panel.getByTestId('nuvem-reconectar');
      const text = box.getByText('Esta conexão precisa ser refeita.', { exact: true });
      await expect(text).toBeVisible();
      expect(await textContrast(text)).toBeGreaterThanOrEqual(4.5);
      const reconnect = box.getByRole('link', { name: 'Reconectar OneDrive' });
      if (canReconnect) {
        await expect(reconnect).toBeVisible();
        await expect(reconnect).toHaveAttribute(
          'href',
          `/painel/integracoes/nuvem/microsoft/conectar/${client.ulid}`,
        );
        expect(await textContrast(reconnect)).toBeGreaterThanOrEqual(4.5);
      } else {
        await expect(reconnect).toHaveCount(0);
        await expect(box).toHaveText('Esta conexão precisa ser refeita.');
      }
      await expect(panel.getByTestId('itens-nuvem')).toHaveCount(0);
      await expectFocusInside(page);
      await expectNoHorizontalOverflow(page);
    }
  });

  test('OneDrive: ao entrar numa pasta, "Carregando…" aparece enquanto a listagem (Server Action segurada) não volta; solta, a pasta aparece, o texto some e o foco vai para a pasta atual (MIDIA-202, TELAS-145)', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente Nuvem carregando ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    const folder = `Pasta ${suffix()}`;
    await insertCloudConnection({
      clientId: client.id,
      userId: gestor.id,
      provider: 'onedrive',
      scenario: { email: `carregando-${suffix()}@agencia-e2e.test`, folder },
    });
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    await openLibraryPicker(page, client.ulid, 'OneDrive');
    const panel = page.getByTestId('painel-nuvem-onedrive');
    const items = panel.getByTestId('itens-nuvem');
    const folderButton = items.getByRole('button', { name: folder });
    await expect(folderButton).toBeVisible();
    const loading = panel.getByText('Carregando…', { exact: true });
    await expect(loading).toHaveCount(0);

    // A listagem da pasta (Server Action) fica parada até o teste soltar.
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const isAction = (method: string, headers: Record<string, string>) =>
      method === 'POST' && headers['next-action'] !== undefined;
    await page.route('**/painel/biblioteca**', async (route) => {
      const request = route.request();
      if (isAction(request.method(), request.headers())) {
        await held;
      }
      await route.continue();
    });
    const listing = page.waitForResponse((response) =>
      isAction(response.request().method(), response.request().headers()),
    );
    await folderButton.click();
    await expect(loading).toBeVisible();
    await expect(panel.getByRole('status')).toHaveText('Carregando…');
    expect(await textContrast(loading)).toBeGreaterThanOrEqual(4.5);
    await expectFocusInside(page);

    // Solta: a resposta chega (nenhuma requisição fica presa), a pasta aparece e o texto some.
    release();
    expect((await listing).status()).toBe(200);
    await expect(items.getByText('precos.xlsx')).toBeVisible();
    await expect(loading).toHaveCount(0);
    const current = panel.getByRole('navigation', { name: 'Pastas' }).locator('[aria-current]');
    await expect(current).toHaveText(folder);
    await expect(current).toBeFocused();
  });

  test('autorização cancelada no Google volta com a mensagem que diz o que fazer; state inválido é a página 403', async ({
    page,
  }) => {
    const client = await planningClient(`Cliente Nuvem cancelado ${suffix()}`);
    const gestor = await agencyUser('gestor', [client.id]);
    await login(page, gestor.email);
    await page.waitForURL('**/painel');
    const section = await openClient(page, client.ulid);
    const connect = section.getByRole('link', { name: 'Conectar Google Drive' });
    await waitForHydration(connect);
    const reason = `access_denied_${'z'.repeat(200)}`;
    await interceptCloudAuthorization(
      page,
      'google',
      (state) =>
        `error=access_denied&error_description=${encodeURIComponent(reason)}&state=${state}`,
    );
    await connect.click();
    const message = page.getByText('A autorização não foi concluída no Google Drive (', {
      exact: false,
    });
    await expect(message).toBeVisible();
    await expect(message).toContainText('Clique em "Conectar" e aceite todas as permissões.');
    expect(await textContrast(message)).toBeGreaterThanOrEqual(4.5);
    await expect(section.getByText('Nenhuma nuvem conectada')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectFocusInside(page);
    await page.unrouteAll({ behavior: 'wait' });

    const response = await page.goto(
      `/api/oauth/google/callback?code=codigo-qualquer&state=${'Z'.repeat(40)}`,
    );
    expect(response?.status()).toBe(403);
    const invalid = page.getByText(
      'A autorização do Google Drive não corresponde a um pedido iniciado aqui ou expirou.',
      { exact: false },
    );
    await expect(invalid).toBeVisible();
    expect(await textContrast(invalid)).toBeGreaterThanOrEqual(4.5);
    await expect(page.locator('body')).not.toContainText('codigo-qualquer');
    await expectNoHorizontalOverflow(page);
  });

  test('o portal do cliente não mostra nada disso: biblioteca e conexão levam ao portal', async ({
    page,
  }) => {
    await login(page, 'aprovador@acme.test');
    await page.waitForURL('**/portal');
    await page.goto('/painel/biblioteca');
    await page.waitForURL('**/portal');
    const text = (await page.getByRole('main').textContent()) ?? '';
    for (const forbidden of ['Google Drive', 'OneDrive', 'Arquivos na nuvem']) {
      expect(text).not.toContain(forbidden);
    }
    expect(text.toLowerCase()).not.toContain('token');
    const token = await page.request.get('/api/nuvem/01ARZ3NDEKTSV4RRFFQ69G5FAV/token', {
      headers: { accept: 'application/json' },
    });
    expect([403, 404]).toContain(token.status());
    expect(await token.text()).not.toMatch(/access_token/);
  });
});
