import type { Page, Request, Route } from '@playwright/test';
import { clientUser, connectedAccount, postState, readyPost } from './approval-helpers';
import { DEMO, expect, login, test, waitForHydration } from './fixtures';
import {
  expectNoHorizontalOverflow,
  planningClient,
  suffix,
  withDatabase,
} from './planning-helpers';

/**
 * Composer e o histórico do navegador (VS-03), no celular (390 px) e no desktop. Depois de
 * "Enviar para aprovação" o composer leva à página do post; o Voltar do navegador trazia de
 * volta o composer guardado pelo roteador, com o post de antes do envio ("Rascunho … versão
 * 1"), e o salvamento seguinte recebia 409 culpando "outra janela ou outra pessoa". O mesmo
 * acontecia depois de salvar e sair pela página do post. Agora o envio invalida a tela de
 * edição guardada, o composer restaurado com dados mais velhos que o que a aba já gravou relê
 * o post antes de mostrar o formulário, e a recusa por edição simultânea não culpa ninguém:
 * diz que o post mudou depois que a tela abriu e que o texto digitado continua nela. O post
 * novo que o salvamento automático criou (endereço trocado por `replaceState`) também: o
 * Voltar trazia o "Novo post" vazio no endereço do post, e escrever ali criava outro post.
 * Cada teste grava os próprios dados num cliente próprio (sufixo aleatório).
 */

const CONFLICT =
  'Este post mudou depois que esta tela abriu, em outra aba, por outra pessoa, por um envio para aprovação ou por uma decisão do cliente';

const SLOW_RELOAD = 'Está demorando. Recarregue a página para ver a versão atual.';

/**
 * Segura a releitura do composer (o `router.refresh()`: GET da tela de edição com o cabeçalho
 * `rsc`, sem ser pré-carga nem Server Action) até `release()`, ou a derruba com `fail()`. A
 * página (documento) e o resto passam direto. `requested` resolve quando a releitura chega.
 * `stop()` solta o que ainda estiver preso e tira a rota esperando o manipulador terminar.
 */
function isComposerReload(request: Request): boolean {
  const headers = request.headers();
  return (
    request.method() === 'GET' &&
    headers.rsc === '1' &&
    headers['next-router-prefetch'] === undefined &&
    headers['next-router-segment-prefetch'] === undefined &&
    headers['next-action'] === undefined
  );
}

async function holdComposerReload(page: Page, editPath: string) {
  let settle: (outcome: 'release' | 'fail') => void = () => {};
  const settled = new Promise<'release' | 'fail'>((resolve) => {
    settle = resolve;
  });
  let markRequested: () => void = () => {};
  const requested = new Promise<void>((resolve) => {
    markRequested = resolve;
  });
  const handler = async (route: Route) => {
    if (!isComposerReload(route.request())) {
      await route.continue();
      return;
    }
    markRequested();
    const outcome = await settled;
    // A página pode ter sido recarregada ("Recarregar") e largado o pedido preso.
    if (outcome === 'fail') {
      await route.abort('internetdisconnected').catch(() => undefined);
    } else {
      await route.continue().catch(() => undefined);
    }
  };
  await page.route((url) => url.pathname === editPath, handler);
  return {
    requested,
    release: () => settle('release'),
    fail: () => settle('fail'),
    stop: async () => {
      settle('release');
      await page.unrouteAll({ behavior: 'wait' });
    },
  };
}

/**
 * Grava a resposta da primeira releitura do composer (o `router.refresh()`) e, depois de
 * `replayNext()`, responde a releitura seguinte com a resposta gravada: dados mais velhos que
 * o que a aba gravou desde então, como uma releitura que termina sem trazer nada mais novo.
 * As demais passam direto. `stop()` tira a rota esperando o manipulador terminar.
 */
async function recordComposerReload(page: Page, editPath: string) {
  let recorded: { status: number; headers: Record<string, string>; body: Buffer } | null = null;
  let replay = false;
  let markRecorded: () => void = () => {};
  const recordedOnce = new Promise<void>((resolve) => {
    markRecorded = resolve;
  });
  let markReplayed: () => void = () => {};
  const replayed = new Promise<void>((resolve) => {
    markReplayed = resolve;
  });
  const handler = async (route: Route) => {
    if (!isComposerReload(route.request())) {
      await route.continue();
      return;
    }
    if (recorded === null) {
      const response = await route.fetch();
      const body = await response.body();
      // O corpo já vem descomprimido: a reprodução não pode repetir a codificação nem o tamanho.
      const headers = Object.fromEntries(
        Object.entries(response.headers()).filter(
          ([name]) => !['content-encoding', 'content-length', 'transfer-encoding'].includes(name),
        ),
      );
      recorded = { status: response.status(), headers, body };
      await route.fulfill({ status: recorded.status, headers, body });
      markRecorded();
      return;
    }
    if (replay) {
      replay = false;
      await route.fulfill(recorded);
      markReplayed();
      return;
    }
    await route.continue();
  };
  await page.route((url) => url.pathname === editPath, handler);
  return {
    recorded: recordedOnce,
    replayed,
    replayNext: () => {
      replay = true;
    },
    stop: () => page.unrouteAll({ behavior: 'wait' }),
  };
}

/**
 * Salva o post no composer (versão 2), sai pelo link "Post" do topo e devolve o caminho da
 * edição: o Voltar seguinte restaura o composer com os dados de quando a tela abriu (versão
 * 1), mais velhos que o que a aba gravou, e o composer relê o post.
 */
async function saveAndLeaveComposer(page: Page, tag: string, label: string) {
  const client = await planningClient(`${label} e2e ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({ clientId: client.id, accountId, caption: `${label} ${tag}` });
  const editPath = `/painel/posts/${post.ulid}/editar`;
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(editPath);
  const caption = page.getByLabel('Legenda');
  await waitForHydration(caption);
  await caption.fill(`${label} ${tag} versão 2`);
  const save = page.getByRole('button', { name: 'Salvar rascunho' });
  await save.scrollIntoViewIfNeeded();
  await save.click();
  await expect(page.getByTestId('composer-status')).toContainText('versão 2');
  const backLink = page.getByRole('link', { name: 'Post', exact: true }).first();
  await waitForHydration(backLink);
  await backLink.click();
  await expect(page).toHaveURL(new RegExp(`/painel/posts/${post.ulid}$`));
  await expect(page.getByTestId('approval-panel')).toBeVisible();
  return { post, editPath };
}

test('composer: depois de "Enviar para aprovação", o Voltar do navegador mostra o post como ficou e salvar não dá 409', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Voltar do composer e2e ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  await clientUser({ clientId: client.id, role: 'client_admin', name: `Aprovador ${tag}`, tag });
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({ clientId: client.id, accountId, caption: `Voltar ${tag}` });
  const editPath = `/painel/posts/${post.ulid}/editar`;

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(editPath);
  const caption = page.getByLabel('Legenda');
  await waitForHydration(caption);
  const status = page.getByTestId('composer-status');
  await expect(status).toContainText('Rascunho');
  await caption.fill(`Voltar ${tag} enviado`);
  const send = page.getByTestId('send-for-approval');
  await send.scrollIntoViewIfNeeded();
  await send.click();
  await expect(page).toHaveURL(new RegExp(`/painel/posts/${post.ulid}(\\?.*)?$`));
  await expect(page.getByTestId('approval-panel')).toBeVisible();
  const sent = await postState(post.ulid);
  expect(sent.status).toBe('awaiting_client');

  // Voltar: o composer mostra o post como ficou depois do envio, não o de antes.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${editPath}$`));
  await expect(status).toContainText('Aguardando cliente');
  await expect(status).not.toContainText('Rascunho');
  await expect(status).toContainText(`versão ${sent.version}`);
  const restored = page.getByLabel('Legenda');
  await expect(restored).toHaveValue(`Voltar ${tag} enviado`);
  await waitForHydration(restored);

  // Salvar dali não esbarra no próprio envio: grava a versão seguinte.
  await restored.fill(`Voltar ${tag} depois de voltar`);
  const save = page.getByRole('button', { name: 'Salvar rascunho' });
  await save.scrollIntoViewIfNeeded();
  await save.click();
  const feedback = page.getByTestId('save-feedback');
  await expect(feedback).toHaveText('Rascunho salvo.');
  await expect(feedback).not.toContainText(CONFLICT);
  await expect(status).toContainText(`versão ${sent.version + 1}`);
  expect((await postState(post.ulid)).version).toBe(sent.version + 1);
  await expectNoHorizontalOverflow(page);
});

test('composer: salvar, sair pela página do post e Voltar: o composer relê o post antes de mostrar o formulário e salvar não dá 409', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Voltar depois de salvar e2e ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({ clientId: client.id, accountId, caption: `Salvo ${tag}` });
  const editPath = `/painel/posts/${post.ulid}/editar`;

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(editPath);
  const caption = page.getByLabel('Legenda');
  await waitForHydration(caption);
  await caption.fill(`Salvo ${tag} versão 2`);
  const save = page.getByRole('button', { name: 'Salvar rascunho' });
  await save.scrollIntoViewIfNeeded();
  await save.click();
  const status = page.getByTestId('composer-status');
  await expect(status).toContainText('versão 2');
  // Sai pela página do post (o link "Post" do topo) e volta pelo histórico do navegador.
  const backLink = page.getByRole('link', { name: 'Post', exact: true }).first();
  await waitForHydration(backLink);
  await backLink.click();
  await expect(page).toHaveURL(new RegExp(`/painel/posts/${post.ulid}$`));
  await expect(page.getByTestId('approval-panel')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${editPath}$`));

  // O formulário que aparece é o do post como está (versão 2), não o guardado ao abrir a tela.
  await expect(status).toContainText('versão 2');
  const restored = page.getByLabel('Legenda');
  await expect(restored).toHaveValue(`Salvo ${tag} versão 2`);
  await expect(page.getByTestId('composer-reloading')).toHaveCount(0);
  await waitForHydration(restored);
  await restored.fill(`Salvo ${tag} versão 3`);
  const saveAgain = page.getByRole('button', { name: 'Salvar rascunho' });
  await saveAgain.scrollIntoViewIfNeeded();
  await saveAgain.click();
  await expect(page.getByTestId('save-feedback')).toHaveText('Rascunho salvo.');
  await expect(status).toContainText('versão 3');
  expect((await postState(post.ulid)).version).toBe(3);
  await expectNoHorizontalOverflow(page);
});

test('composer: o post mudou depois que a tela abriu (outra aba, outra pessoa): a recusa não culpa ninguém e o texto digitado continua na tela para copiar', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const tag = suffix();
  const client = await planningClient(`Conflito neutro e2e ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({ clientId: client.id, accountId, caption: `Conflito ${tag}` });

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/posts/${post.ulid}/editar`);
  const caption = page.getByLabel('Legenda');
  await waitForHydration(caption);
  // Outra aba grava o post depois que esta abriu (o trigger soma o token de concorrência).
  await withDatabase((db) =>
    db.query('update posts set updated_at = now() where id = $1', [post.id]),
  );
  // Texto longo sem espaço: a recusa e o campo quebram sem alargar a tela a 390 px.
  const typed = `Legenda_${tag}_`.padEnd(160, 'x');
  await caption.fill(typed);
  const save = page.getByRole('button', { name: 'Salvar rascunho' });
  await save.scrollIntoViewIfNeeded();
  await save.click();
  const feedback = page.getByTestId('save-feedback');
  await expect(feedback).toContainText(CONFLICT);
  await expect(feedback).toContainText('agora está na versão 1, com a situação "Rascunho"');
  await expect(feedback).toContainText('continua na tela para você copiar');
  await expect(feedback).not.toContainText('outra janela');
  await expect(caption).toHaveValue(typed);
  await expectNoHorizontalOverflow(page);
  expect((await postState(post.ulid)).version).toBe(1);
});

test('composer: post novo criado pelo salvamento automático, sair e Voltar: a tela relê o post em vez de mostrar o "Novo post" vazio, e salvar grava no mesmo post', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const tag = suffix();
  const clientName = `Voltar do post novo e2e ${tag}`;
  const client = await planningClient(clientName, [{ email: DEMO.gestor.email, role: 'gestor' }]);
  await connectedAccount(client.id, `conta_${tag}`);

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/posts/novo?cliente=${client.ulid}`);
  const caption = page.getByLabel('Legenda');
  await waitForHydration(caption);
  await caption.fill(`Novo ${tag}`);
  // O salvamento automático (a cada 20 s) cria o post e troca o endereço sem trocar a tela.
  await expect(page.getByTestId('autosave-status')).toContainText('salvo automaticamente às', {
    timeout: 40_000,
  });
  await expect(page).toHaveURL(/\/painel\/posts\/[0-9A-HJKMNP-TV-Z]{26}\/editar$/);
  const editUrl = page.url();

  // Sai pelo link do cliente (topo) e volta pelo histórico do navegador.
  const clientLink = page.getByRole('main').getByRole('link', { name: clientName }).first();
  await waitForHydration(clientLink);
  await clientLink.click();
  await expect(page).toHaveURL(new RegExp(`/painel/clientes/${client.ulid}$`));
  await page.goBack();
  await expect(page).toHaveURL(editUrl);

  // A tela é a edição do post que o salvamento automático criou, com o que foi escrito.
  await expect(page.getByRole('heading', { name: 'Editar post' })).toBeVisible();
  const status = page.getByTestId('composer-status');
  await expect(status).toContainText('versão 1');
  const restored = page.getByLabel('Legenda');
  await expect(restored).toHaveValue(`Novo ${tag}`);
  await expect(page.getByTestId('composer-reloading')).toHaveCount(0);
  await waitForHydration(restored);

  // Salvar grava a versão 2 do mesmo post; nenhum segundo post nasce.
  await restored.fill(`Novo ${tag} depois de voltar`);
  const save = page.getByRole('button', { name: 'Salvar rascunho' });
  await save.scrollIntoViewIfNeeded();
  await save.click();
  await expect(page.getByTestId('save-feedback')).toHaveText('Rascunho salvo.');
  await expect(status).toContainText('versão 2');
  const posts = await withDatabase(async (db) => {
    const { rows } = await db.query<{ caption: string; current_version: number }>(
      'select caption, current_version from posts where client_id = $1 and deleted_at is null',
      [client.id],
    );
    return rows;
  });
  expect(posts).toEqual([{ caption: `Novo ${tag} depois de voltar`, current_version: 2 }]);
  await expectNoHorizontalOverflow(page);
});

test.describe('releitura do composer lenta ou com falha', () => {
  // Sem o service worker: o `page.route` que segura a releitura não pode ser contornado por ele.
  test.use({ serviceWorkers: 'block' });

  test('composer: a releitura do Voltar passa de 8 s: só o aviso, com "Recarregar", nunca o formulário velho; a resposta tardia traz o formulário atual e o foco vai para a situação do post (LS-1)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const tag = suffix();
    const { post, editPath } = await saveAndLeaveComposer(page, tag, 'Releitura lenta');
    const reload = await holdComposerReload(page, editPath);
    try {
      const before = Date.now();
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`${editPath}$`));
      const reloading = page.getByTestId('composer-reloading');
      await expect(reloading).toContainText('Carregando a versão atual do post…');
      await reload.requested;
      // Nada do formulário velho (versão 1) enquanto a releitura não chega.
      await expect(page.getByLabel('Legenda')).toHaveCount(0);
      await expect(page.getByTestId('composer-status')).toHaveCount(0);

      const slow = page.getByTestId('composer-reload-slow');
      await expect(slow).toHaveText(SLOW_RELOAD, { timeout: 20_000 });
      // O aviso de demora vem do prazo de 8 s, não de a releitura ter "terminado".
      expect(Date.now() - before).toBeGreaterThanOrEqual(8_000);
      await expect(reloading.getByRole('status')).toContainText(SLOW_RELOAD);
      const reloadButton = reloading.getByRole('button', { name: 'Recarregar' });
      await expect(reloadButton).toBeVisible();
      await expect(page.getByLabel('Legenda')).toHaveCount(0);
      await expect(page.getByTestId('composer-status')).toHaveCount(0);
      await expectNoHorizontalOverflow(page);

      // Quem está no "Recarregar" quando a resposta chega não perde o foco para o <body>.
      await waitForHydration(reloadButton);
      await reloadButton.focus();
      reload.release();

      const status = page.getByTestId('composer-status');
      await expect(status).toContainText('versão 2');
      const caption = page.getByLabel('Legenda');
      await expect(caption).toHaveValue(`Releitura lenta ${tag} versão 2`);
      await expect(reloading).toHaveCount(0);
      await expect(status).toBeFocused();

      // Salvar dali grava a versão 3, sem a recusa de edição simultânea.
      await waitForHydration(caption);
      await caption.fill(`Releitura lenta ${tag} versão 3`);
      const save = page.getByRole('button', { name: 'Salvar rascunho' });
      await save.scrollIntoViewIfNeeded();
      await save.click();
      await expect(page.getByTestId('save-feedback')).toHaveText('Rascunho salvo.');
      await expect(status).toContainText('versão 3');
      expect((await postState(post.ulid)).version).toBe(3);
      await expectNoHorizontalOverflow(page);
    } finally {
      await reload.stop();
    }
  });

  test('composer: releitura do Voltar sem resposta: "Recarregar" recarrega a página inteira e mostra o formulário atual (LS-1)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const tag = suffix();
    const { post, editPath } = await saveAndLeaveComposer(page, tag, 'Recarregar');
    const reload = await holdComposerReload(page, editPath);
    try {
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`${editPath}$`));
      await reload.requested;
      // Marca nesta página: some só com a recarga completa.
      await page.evaluate(() => {
        (window as unknown as { __semRecarga?: boolean }).__semRecarga = true;
      });
      const reloading = page.getByTestId('composer-reloading');
      await expect(page.getByTestId('composer-reload-slow')).toHaveText(SLOW_RELOAD, {
        timeout: 20_000,
      });
      await expect(page.getByLabel('Legenda')).toHaveCount(0);
      const reloadButton = reloading.getByRole('button', { name: 'Recarregar' });
      await waitForHydration(reloadButton);
      await reloadButton.click();

      const status = page.getByTestId('composer-status');
      await expect(status).toContainText('versão 2');
      await expect(page.getByLabel('Legenda')).toHaveValue(`Recarregar ${tag} versão 2`);
      await expect(page.getByTestId('composer-reloading')).toHaveCount(0);
      expect(
        await page.evaluate(
          () => (window as unknown as { __semRecarga?: boolean }).__semRecarga ?? false,
        ),
      ).toBe(false);
      expect((await postState(post.ulid)).version).toBe(2);
      await expectNoHorizontalOverflow(page);
    } finally {
      await reload.stop();
    }
  });

  test('composer: releitura do Voltar que termina sem dados mais novos: o aviso e "Recarregar" aparecem de imediato, sem o ícone girando, e nunca o formulário velho (LS-1)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const tag = suffix();
    const label = 'Releitura sem novidade';
    const { post, editPath } = await saveAndLeaveComposer(page, tag, label);
    const reload = await recordComposerReload(page, editPath);
    try {
      // Primeiro Voltar: a releitura traz a versão 2 (e fica gravada).
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`${editPath}$`));
      await reload.recorded;
      const status = page.getByTestId('composer-status');
      await expect(status).toContainText('versão 2');
      const caption = page.getByLabel('Legenda');
      await expect(caption).toHaveValue(`${label} ${tag} versão 2`);

      // A aba grava a versão 3 e sai de novo pela página do post.
      await waitForHydration(caption);
      await caption.fill(`${label} ${tag} versão 3`);
      const save = page.getByRole('button', { name: 'Salvar rascunho' });
      await save.scrollIntoViewIfNeeded();
      await save.click();
      await expect(status).toContainText('versão 3');
      const backLink = page.getByRole('link', { name: 'Post', exact: true }).first();
      await waitForHydration(backLink);
      await backLink.click();
      await expect(page).toHaveURL(new RegExp(`/painel/posts/${post.ulid}$`));
      await expect(page.getByTestId('approval-panel')).toBeVisible();

      // Segundo Voltar: a releitura termina com a versão 2 de novo, mais velha que a 3 gravada aqui.
      reload.replayNext();
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`${editPath}$`));
      await reload.replayed;
      const reloading = page.getByTestId('composer-reloading');
      await expect(page.getByTestId('composer-reload-slow')).toHaveText(SLOW_RELOAD);
      // O ícone girando é o da espera: a releitura já terminou, não é o prazo de 8 s.
      await expect(reloading.locator('.animate-spin')).toHaveCount(0);
      await expect(reloading.getByRole('status')).toContainText(SLOW_RELOAD);
      const reloadButton = reloading.getByRole('button', { name: 'Recarregar' });
      await expect(reloadButton).toBeVisible();
      await expect(caption).toHaveCount(0);
      await expect(status).toHaveCount(0);
      await expectNoHorizontalOverflow(page);

      await waitForHydration(reloadButton);
      await reloadButton.click();
      await expect(status).toContainText('versão 3');
      await expect(caption).toHaveValue(`${label} ${tag} versão 3`);
      await expect(reloading).toHaveCount(0);
      expect((await postState(post.ulid)).version).toBe(3);
    } finally {
      await reload.stop();
    }
  });

  test('composer: releitura do Voltar que falha na rede: a página é recarregada inteira e mostra o formulário atual, nunca o velho (LS-1)', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const tag = suffix();
    const { editPath } = await saveAndLeaveComposer(page, tag, 'Releitura sem rede');
    const reload = await holdComposerReload(page, editPath);
    try {
      await page.goBack();
      await expect(page).toHaveURL(new RegExp(`${editPath}$`));
      await reload.requested;
      await page.evaluate(() => {
        (window as unknown as { __semRecarga?: boolean }).__semRecarga = true;
      });
      await expect(page.getByLabel('Legenda')).toHaveCount(0);
      reload.fail();

      const status = page.getByTestId('composer-status');
      await expect(status).toContainText('versão 2');
      await expect(page.getByLabel('Legenda')).toHaveValue(`Releitura sem rede ${tag} versão 2`);
      expect(
        await page.evaluate(
          () => (window as unknown as { __semRecarga?: boolean }).__semRecarga ?? false,
        ),
      ).toBe(false);
      await expectNoHorizontalOverflow(page);
    } finally {
      await reload.stop();
    }
  });
});
