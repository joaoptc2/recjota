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
