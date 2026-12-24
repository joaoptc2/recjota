import type { Locator, Page, Response, Route } from '@playwright/test';
import { ulid as newUlid } from 'ulid';
import {
  clientUser,
  connectedAccount,
  decisionOf,
  expectFocusInside,
  magicLink,
  magicToken,
  pendingApproval,
  postState,
  readyPost,
  type Seeded,
} from './approval-helpers';
import { captureAutosaveTimer } from './composer-helpers';
import {
  DEMO,
  E2E_USERS,
  expect,
  expectNoServiceWorker,
  login,
  test,
  waitForHydration,
} from './fixtures';
import {
  expectNoHorizontalOverflow,
  planningClient,
  suffix,
  userId,
  withDatabase,
} from './planning-helpers';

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

/**
 * A casca do link mágico em pt-BR e fora dos buscadores (APROVACAO-108, TELAS-029): o
 * `lang` do `<html>` e o `robots` com `noindex, nofollow` em toda tela do link — o único
 * `robots` da página, menos no 404: a toda resposta de `notFound()` o Next acrescenta o
 * próprio `<meta name="robots" content="noindex">` (comportamento do framework), e os
 * buscadores somam as duas diretivas.
 */
async function expectLinkShellHead(
  page: Page,
  options: { notFound?: boolean } = {},
): Promise<void> {
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  await expect(page.locator('meta[name="robots"][content="noindex, nofollow"]')).toHaveCount(1);
  const robots = page.locator('meta[name="robots"]');
  if (options.notFound === true) {
    await expect(robots).toHaveCount(2);
    await expect(page.locator('meta[name="robots"][content="noindex"]')).toHaveCount(1);
  } else {
    await expect(robots).toHaveCount(1);
  }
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
  await expectLinkShellHead(page);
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

test('link de lote: aprovar um por um até "Nada pendente"; a contagem fica num lugar só e a legenda longa sem espaço não alarga a tela', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const tag = suffix();
  const client = await planningClient(`Lote e2e ${tag}`, []);
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const posts: Seeded[] = [];
  // A primeira legenda é uma palavra longa sem espaço: o cartão não pode alargar a tela.
  const longCaption = `Primeirodolote${'w'.repeat(300)}${tag}`;
  for (const caption of [longCaption, `Segundo do lote ${tag}`]) {
    const post = await readyPost({
      clientId: client.id,
      accountId,
      caption,
      status: 'awaiting_client',
    });
    await pendingApproval(client.id, post.id);
    posts.push(post);
  }
  const token = await magicLink({ clientId: client.id, postId: null });

  await page.goto(`/aprovar/lote/${token}`);
  await expect(page.getByRole('heading', { name: 'Aprovações pendentes' })).toBeVisible();
  await expectLinkShellHead(page);
  await expect(page.getByTestId('batch-count')).toHaveText('2 aguardando você');
  // A contagem fica num lugar só (o cabeçalho não repete um número que não se atualiza).
  await expect(page.getByText(/aguardando você/)).toHaveCount(1);
  await expect(page.getByTestId('batch-post')).toHaveCount(2);
  await expect(page.getByTestId('batch-post').first()).toContainText(longCaption.slice(0, 200));
  await expectNoHorizontalOverflow(page);

  for (const remaining of [1, 0]) {
    const approve = page.getByRole('button', { name: 'Aprovar este' }).first();
    await waitForHydration(approve);
    await approve.click();
    await expect(page.getByTestId('batch-count')).toHaveText(`${remaining} aguardando você`);
    await expect(page.getByText(/aguardando você/)).toHaveCount(1);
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
    await expectLinkShellHead(page);
    await expect(page.getByRole('button', { name: 'Aprovar', exact: true })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
  }

  const response = await page.goto(`/aprovar/${magicToken()}`);
  expect(response?.status()).toBe(404);
  await expect(page.getByTestId('link-not-found')).toContainText('Link não encontrado');
  await expectLinkShellHead(page, { notFound: true });
  await expect(page.locator('a[href="/entrar"]')).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  expect((await postState(post.ulid)).status).toBe('awaiting_client');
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

  // Guarda o temporizador de 20 s do salvamento automático (sem armá-lo de verdade) para
  // dispará-lo na hora certa.
  await captureAutosaveTimer(page);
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

async function commentsOf(postId: number): Promise<{ body: string; internal: boolean }[]> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ body: string; is_internal: boolean }>(
      `select body, is_internal from comments
        where commentable_type = 'post' and commentable_id = $1 order by id`,
      [postId],
    );
    return rows.map((row) => ({ body: row.body, internal: row.is_internal }));
  });
}

async function linksOfPost(
  postId: number,
): Promise<{ recipient: string | null; revoked: boolean; version: number | null }[]> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{
      recipient_name: string | null;
      revoked_at: Date | null;
      bound_version: number | null;
    }>(
      'select recipient_name, revoked_at, bound_version from approval_links where post_id = $1 order by id',
      [postId],
    );
    return rows.map((row) => ({
      recipient: row.recipient_name,
      revoked: row.revoked_at !== null,
      version: row.bound_version,
    }));
  });
}

test('página do post: o comentário marcado "Interno" continua interno depois de um erro; o foco fica em "Comentar" e o cliente não vê pelo link', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Conversa e2e ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({
    clientId: client.id,
    accountId,
    caption: `Post da conversa ${tag}`,
    status: 'awaiting_client',
  });
  await pendingApproval(client.id, post.id);
  const token = await magicLink({ clientId: client.id, postId: post.id });

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/posts/${post.ulid}`);
  const body = page.getByLabel('Novo comentário');
  const internal = page.getByLabel('Interno — o cliente não vê');
  const submit = page.getByRole('button', { name: 'Comentar' });
  await waitForHydration(submit);

  // Marca "Interno" e envia vazio: o erro aparece e a marca continua (antes ela voltava
  // desmarcada e o texto seguinte saía público, para o cliente).
  await internal.check();
  await submit.click();
  await expect(page.getByText('Escreva o comentário antes de enviar.').first()).toBeVisible();
  await expect(internal).toBeChecked();
  // Erro de campo: o foco vai ao campo do comentário, lido com o erro
  // (TELAS-ERRO-DE-CAMPO-SEM-AVISO).
  await expect(body).toBeFocused();
  await expect(body).toHaveAccessibleDescription(/Escreva o comentário antes de enviar\./);
  const secret = `Segredo interno ${tag}`;
  await body.fill(secret);
  await submit.click();
  await expect(page.getByText('Comentário interno salvo — o cliente não vê.')).toBeVisible();
  await expect(submit).toBeFocused();
  // Depois de gravar, o campo volta vazio e a caixa desmarcada (decisão de APROVACAO-206).
  await expect(body).toHaveValue('');
  await expect(internal).not.toBeChecked();
  await expect(page.getByRole('region', { name: 'Conversa' })).toContainText(secret);

  const shared = `Recado para o cliente ${tag}`;
  await body.fill(shared);
  await submit.click();
  await expect(page.getByText('Comentário enviado.')).toBeVisible();
  await expect(submit).toBeFocused();
  expect(await commentsOf(post.id)).toEqual([
    { body: secret, internal: true },
    { body: shared, internal: false },
  ]);

  // O cliente, pelo link, vê o recado e nunca o interno.
  await page.context().clearCookies();
  await page.goto(`/aprovar/${token}`);
  const conversation = page.getByRole('region', { name: 'Conversa' });
  await expect(conversation).toContainText(shared);
  await expect(page.getByText(secret)).toHaveCount(0);
});

test('página do post: "Reemitir" num link só com nome (importado do Laravel): o diálogo e o retorno falam da pessoa, o link novo leva o nome, só os links dela caem e o avulso continua valendo (LT-01)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Link só com nome e2e ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({
    clientId: client.id,
    accountId,
    caption: `Post do link com nome ${tag}`,
    status: 'awaiting_client',
  });
  await pendingApproval(client.id, post.id);
  // Nome sem e-mail, como o importador traz do Laravel; e um link avulso de verdade.
  const anaUlid = newUlid();
  const biaUlid = newUlid();
  const avulsoUlid = newUlid();
  await magicLink({
    clientId: client.id,
    postId: post.id,
    recipientName: `Ana ${tag}`,
    ulid: anaUlid,
  });
  await magicLink({
    clientId: client.id,
    postId: post.id,
    recipientName: `Bia ${tag}`,
    ulid: biaUlid,
  });
  await magicLink({ clientId: client.id, postId: post.id, ulid: avulsoUlid });

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/posts/${post.ulid}`);
  await openSummary(page, 'Links enviados (3)');
  const links = page.getByTestId('approval-links');
  const ana = links.locator(`[data-link="${anaUlid}"]`);
  const reissue = ana.getByRole('button', { name: 'Reemitir' });
  await waitForHydration(reissue);
  await reissue.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(`Reemitir o link de Ana ${tag}?`);
  await expect(dialog).toContainText(
    'Os links desta pessoa para este post deixam de valer, inclusive um mais novo que ainda esteja valendo. Este link não tem e-mail: o novo aparece aqui para copiar ou mandar por WhatsApp.',
  );
  await dialog.getByRole('button', { name: 'Reemitir' }).click();

  const feedback = ana.getByTestId('reissue-feedback');
  await expect(feedback).toContainText(
    'Link novo emitido; os links anteriores desta pessoa para este post deixaram de valer. Copie o link abaixo ou mande por WhatsApp.',
  );
  await expect(feedback).not.toContainText('avulso');
  // O link novo é da Ana (o rótulo é o nome), não "Link avulso".
  await expect(feedback.getByLabel(`Link de aprovação de Ana ${tag}`)).toHaveValue(
    /\/aprovar\/[A-Za-z0-9]{64}$/,
  );
  await expect(reissue).toBeFocused();
  await expect(links.locator('summary')).toHaveText('Links enviados (4)');
  await expectNoHorizontalOverflow(page);
  expect(await linksOfPost(post.id)).toEqual([
    { recipient: `Ana ${tag}`, revoked: true, version: 1 },
    { recipient: `Bia ${tag}`, revoked: false, version: 1 },
    { recipient: null, revoked: false, version: 1 },
    { recipient: `Ana ${tag}`, revoked: false, version: 1 },
  ]);
});

test('página do post: quem pediu, destinatário, quem decidiu, nota e comentário longos sem espaço não alargam a tela', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Textos longos e2e ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({
    clientId: client.id,
    accountId,
    caption: `Post de textos longos ${tag}`,
    status: 'awaiting_client',
    version: 2,
  });
  const requester = await userId(E2E_USERS.longNames.email);
  const decider = `Decisor_${tag}_`.padEnd(120, 'd');
  const note = `Nota${'n'.repeat(400)}${tag}`;
  const comment = `Comentario${'c'.repeat(400)}${tag}`;
  const recipient = `Destinatario_${tag}_`.padEnd(192, 'r');
  await withDatabase(async (db) => {
    // Versão 1 com ajustes pedidos (a última decisão) e a versão 2 aguardando o cliente.
    await db.query(
      `insert into approvals (client_id, post_id, post_version, requested_at, due_at, status,
         decided_by_name, decided_at, decision_note, decided_via)
       values ($1, $2, 1, now() - interval '2 days', now(), 'changes_requested', $3,
         now() - interval '1 day', $4, 'magic_link')`,
      [client.id, post.id, decider, note],
    );
    await db.query(
      `insert into comments (client_id, commentable_type, commentable_id, user_id, body,
         is_internal, post_version)
       values ($1, 'post', $2, $3, $4, false, 2)`,
      [client.id, post.id, requester, comment],
    );
  });
  await pendingApproval(client.id, post.id, 2, requester);
  await magicLink({
    clientId: client.id,
    postId: post.id,
    boundVersion: 2,
    recipientName: recipient,
    recipientEmail: `destinatario-${tag}@cliente-com-dominio-bem-longo.test`,
  });

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/posts/${post.ulid}`);
  const panel = page.getByTestId('approval-panel');
  await expect(panel.getByTestId('approval-pending')).toContainText(E2E_USERS.longNames.name);
  await expect(panel.getByTestId('approval-last-decision')).toContainText(note);
  await expect(page.getByRole('region', { name: 'Conversa' })).toContainText(comment);
  await expectNoHorizontalOverflow(page);
  const links = await openSummary(page, 'Links enviados (1)');
  await expect(links).toContainText(recipient);
  await expectNoHorizontalOverflow(page);
});

test('"Remover acesso" de um aprovador: o diálogo e o retorno dizem que os links deixam de valer; o link do e-mail dele passa a "Link indisponível" e o de outro cliente continua', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Remover aprovador e2e ${tag}`, []);
  const other = await planningClient(`Outro cliente e2e ${tag}`, []);
  const approver = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Aprovador ${tag}`,
    tag,
  });
  await withDatabase((db) =>
    db.query("insert into client_user (client_id, user_id, role) values ($1, $2, 'client_admin')", [
      other.id,
      approver.id,
    ]),
  );
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const otherAccountId = await connectedAccount(other.id, `outra_${tag}`);
  const post = await readyPost({
    clientId: client.id,
    accountId,
    caption: `Post do aprovador ${tag}`,
    status: 'awaiting_client',
  });
  const otherPost = await readyPost({
    clientId: other.id,
    accountId: otherAccountId,
    caption: `Post do outro cliente ${tag}`,
    status: 'awaiting_client',
  });
  await pendingApproval(client.id, post.id);
  await pendingApproval(other.id, otherPost.id);
  const token = await magicLink({
    clientId: client.id,
    postId: post.id,
    recipientName: approver.name,
    recipientEmail: approver.email.toUpperCase(),
  });
  const otherToken = await magicLink({
    clientId: other.id,
    postId: otherPost.id,
    recipientName: approver.name,
    recipientEmail: approver.email,
  });

  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/clientes/${client.ulid}`);
  const row = page.getByRole('listitem').filter({ hasText: approver.email });
  const remove = row.getByRole('button', { name: 'Remover acesso' });
  await waitForHydration(remove);
  await remove.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(
    `Remover o acesso de ${approver.name} a ${client.name}? A pessoa deixa de ver este cliente na próxima página que abrir, e os links de aprovação e de galeria enviados a ela para este cliente deixam de valer.`,
  );
  await dialog.getByRole('button', { name: 'Remover acesso' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(
    `${approver.name} não tem mais acesso a ${client.name}. Os links de aprovação enviados a essa pessoa para este cliente deixaram de valer.`,
  );
  await expect(page.getByTestId('page-feedback')).toBeFocused();
  await expectNoHorizontalOverflow(page);

  // O link que estava no e-mail dele não abre mais (sem sessão: o link não olha quem está logado).
  await page.context().clearCookies();
  await page.goto(`/aprovar/${token}`);
  const unavailable = page.getByTestId('link-unavailable');
  await expect(unavailable).toContainText('Este link foi revogado pela agência.');
  await expect(unavailable).toContainText('Peça um link novo à equipe');
  await expect(page.getByRole('button', { name: 'Aprovar', exact: true })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  expect((await postState(post.ulid)).status).toBe('awaiting_client');

  // No outro cliente ele continua aprovador: o link abre com o botão de aprovar.
  await page.goto(`/aprovar/${otherToken}`);
  await expect(page.getByText(`Post do outro cliente ${tag}`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Aprovar', exact: true })).toBeVisible();
});

test('"Reemitir" na linha de quem não é mais aprovador: depois de "Remover acesso" a linha diz por quê, sem o botão; com a remoção chegando com a tela aberta, o servidor recusa e a linha diz o que fazer (VS-02)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Ex-aprovador e2e ${tag}`, []);
  // Nome longo sem espaço: a linha quebra sem alargar a tela a 390 px.
  const removed = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Aprovadora_${tag}_`.padEnd(120, 'a'),
    tag,
  });
  const late = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Tardio ${tag}`,
    tag,
  });
  const colleague = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Colega ${tag}`,
    tag,
  });
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({
    clientId: client.id,
    accountId,
    caption: `Post do ex-aprovador ${tag}`,
    status: 'awaiting_client',
  });
  await pendingApproval(client.id, post.id);
  const ulids = { removed: newUlid(), late: newUlid(), colleague: newUlid() };
  for (const [key, person] of [
    ['removed', removed],
    ['late', late],
    ['colleague', colleague],
  ] as const) {
    await magicLink({
      clientId: client.id,
      postId: post.id,
      recipientName: person.name,
      recipientEmail: person.email,
      ulid: ulids[key],
    });
  }

  // "Remover acesso" pela tela do cliente.
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/clientes/${client.ulid}`);
  const member = page.getByRole('listitem').filter({ hasText: removed.email });
  const remove = member.getByRole('button', { name: 'Remover acesso' });
  await waitForHydration(remove);
  await remove.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remover acesso' }).click();
  await expect(page.getByTestId('page-success')).toContainText(
    'Os links de aprovação enviados a essa pessoa para este cliente deixaram de valer.',
  );

  // Na página do post, a linha dela não oferece "Reemitir": diz por quê.
  await page.goto(`/painel/posts/${post.ulid}`);
  const links = await openSummary(page, 'Links enviados (3)');
  const removedRow = links.locator(`[data-link="${ulids.removed}"]`);
  await expect(removedRow).toContainText('Este link foi revogado pela agência.');
  await expect(removedRow.getByTestId('link-not-approver')).toHaveText(
    'Não é mais aprovador deste cliente',
  );
  await expect(removedRow.getByRole('button', { name: 'Reemitir' })).toHaveCount(0);
  await expect(removedRow.getByRole('button', { name: 'Revogar' })).toHaveCount(0);
  const colleagueRow = links.locator(`[data-link="${ulids.colleague}"]`);
  await expect(colleagueRow.getByRole('button', { name: 'Reemitir' })).toBeVisible();
  await expect(colleagueRow.getByTestId('link-not-approver')).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  // A remoção chega com a tela aberta (outra aba, outra pessoa): o botão ainda está na linha,
  // mas o servidor recusa sem emitir nada, e a linha diz o que aconteceu e o que fazer.
  const lateRow = links.locator(`[data-link="${ulids.late}"]`);
  const reissue = lateRow.getByRole('button', { name: 'Reemitir' });
  await waitForHydration(reissue);
  await withDatabase((db) =>
    db.query('delete from client_user where client_id = $1 and user_id = $2', [client.id, late.id]),
  );
  await reissue.click();
  await expect(page.getByRole('dialog')).toContainText('O novo vai por e-mail para ela');
  await page.getByRole('dialog').getByRole('button', { name: 'Reemitir' }).click();
  await expect(lateRow.getByTestId('reissue-feedback')).toContainText(
    'Esta pessoa não é mais aprovadora deste cliente, então o link não foi reemitido. Para pedir a aprovação a outra pessoa, envie o post para aprovação de novo.',
  );
  await expect(lateRow.getByTestId('issued-link-url')).toHaveCount(0);
  await expect(reissue).toBeFocused();
  await expectNoHorizontalOverflow(page);
  expect(await linksOfPost(post.id)).toEqual([
    { recipient: removed.name, revoked: true, version: 1 },
    { recipient: late.name, revoked: false, version: 1 },
    { recipient: colleague.name, revoked: false, version: 1 },
  ]);
});

/** Vídeo sem quadro de capa (o worker falhou ou ainda não rodou) anexado ao post, na posição dada. */
async function frameLessVideo(
  clientId: number,
  postId: number,
  position: number,
  status: 'failed' | 'pending',
): Promise<void> {
  await withDatabase(async (db) => {
    const mediaUlid = newUlid();
    const media = await db.query<{ id: string }>(
      `insert into media_assets (ulid, client_id, source, filename, mime_type, size_bytes, width,
         height, checksum, processing_status)
       values ($1, $2, 'upload', $3, 'video/mp4', 5000000, 1080, 1920, $4, $5) returning id`,
      [mediaUlid, clientId, `video-${mediaUlid}.mp4`, `${mediaUlid}${'0'.repeat(38)}`, status],
    );
    await db.query(
      'insert into post_media (post_id, media_asset_id, position) values ($1, $2, $3)',
      [postId, Number(media.rows[0]?.id), position],
    );
  });
}

/** Imagens que terminaram de carregar quebradas (naturalWidth 0) dentro do conteúdo. */
async function brokenImages(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      Array.from(document.querySelectorAll('main img')).filter(
        (img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth === 0,
      ).length,
  );
}

test('link mágico com vídeo sem quadro de capa: a tira do carrossel e a capa do lote mostram a reserva, nunca a imagem quebrada (TELAS-429)', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const tag = suffix();
  const client = await planningClient(`Vídeo sem capa e2e ${tag}`, []);
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const carousel = await readyPost({
    clientId: client.id,
    accountId,
    caption: `Carrossel com vídeo ${tag}`,
    status: 'awaiting_client',
  });
  await withDatabase((db) =>
    db.query("update posts set type = 'carousel' where id = $1", [carousel.id]),
  );
  await frameLessVideo(client.id, carousel.id, 1, 'failed');
  await frameLessVideo(client.id, carousel.id, 2, 'pending');
  await pendingApproval(client.id, carousel.id);
  const token = await magicLink({ clientId: client.id, postId: carousel.id });

  await page.goto(`/aprovar/${token}`);
  await expect(page.getByText(`Carrossel com vídeo ${tag}`)).toBeVisible();
  const thumbs = page.getByRole('list', { name: 'Todas as mídias do post' }).getByRole('listitem');
  await expect(thumbs).toHaveCount(3);
  // A imagem carrega; os dois vídeos mostram a reserva, com o símbolo de play.
  await expect
    .poll(() =>
      thumbs
        .first()
        .locator('img')
        .evaluate(
          (img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth,
        ),
    )
    .toBeGreaterThan(0);
  await expect(thumbs.nth(1)).toHaveText('Sem miniatura');
  await expect(thumbs.nth(2)).toHaveText('Processando…');
  await expect(thumbs.nth(1).locator('img')).toHaveCount(0);
  await expect(thumbs.nth(1).locator('svg.lucide-play')).toHaveCount(1);
  expect(await brokenImages(page)).toBe(0);
  await expectNoHorizontalOverflow(page);

  // Lote: um post só com o vídeo sem capa e outro com imagem.
  const videoOnly = await readyPost({
    clientId: client.id,
    accountId,
    caption: `Reel sem capa ${tag}`,
    status: 'awaiting_client',
  });
  await withDatabase(async (db) => {
    await db.query("update posts set type = 'reel' where id = $1", [videoOnly.id]);
    await db.query('delete from post_media where post_id = $1', [videoOnly.id]);
  });
  await frameLessVideo(client.id, videoOnly.id, 0, 'failed');
  await pendingApproval(client.id, videoOnly.id);
  const batchToken = await magicLink({ clientId: client.id, postId: null });

  await page.goto(`/aprovar/lote/${batchToken}`);
  await expect(page.getByTestId('batch-post')).toHaveCount(2);
  const reel = page.getByTestId('batch-post').filter({ hasText: `Reel sem capa ${tag}` });
  await expect(reel.getByText('Sem miniatura', { exact: true })).toBeVisible();
  await expect(reel.getByText('Vídeo', { exact: true })).toBeVisible();
  await expect(reel.locator('img')).toHaveCount(0);
  const withImage = page
    .getByTestId('batch-post')
    .filter({ hasText: `Carrossel com vídeo ${tag}` });
  await withImage.locator('img').scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      withImage
        .locator('img')
        .evaluate(
          (img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth,
        ),
    )
    .toBeGreaterThan(0);
  expect(await brokenImages(page)).toBe(0);
  await expectNoHorizontalOverflow(page);
});

/** Caminho de derivado que não existe no disco do e2e (o banco diz que existe; a rota responde 404). */
function missingDerivative(clientId: number): string {
  return `clients/${clientId}/derivados/${newUlid()}-sumiu.webp`;
}

/** Vídeo "pronto" cujo quadro de capa (miniatura e preview) sumiu do disco. */
async function videoWithMissingFrame(
  clientId: number,
  postId: number,
  position: number,
): Promise<void> {
  await withDatabase(async (db) => {
    const mediaUlid = newUlid();
    const missing = missingDerivative(clientId);
    const media = await db.query<{ id: string }>(
      `insert into media_assets (ulid, client_id, source, filename, mime_type, size_bytes, width,
         height, checksum, local_thumb_path, local_preview_path, processing_status)
       values ($1, $2, 'upload', $3, 'video/mp4', 5000000, 1080, 1920, $4, $5, $5, 'ready')
       returning id`,
      [mediaUlid, clientId, `video-${mediaUlid}.mp4`, `${mediaUlid}${'1'.repeat(38)}`, missing],
    );
    await db.query(
      'insert into post_media (post_id, media_asset_id, position) values ($1, $2, $3)',
      [postId, Number(media.rows[0]?.id), position],
    );
  });
}

/**
 * Segura o JavaScript da página (não o CSS: sem ele não há layout nem carga das imagens
 * `lazy`) até as `expected` respostas 404 da mídia do link chegarem: o erro das imagens
 * acontece antes da hidratação, quando o React ainda não ouve o evento `error` — o caso
 * comum, porque a imagem vem no HTML do servidor. Com teto, para nunca prender a página.
 */
async function holdScriptsUntilMediaFails(
  page: Page,
  expected: number,
): Promise<() => Promise<void>> {
  let failed = 0;
  let release: () => void = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const onResponse = (response: Response) => {
    if (response.url().includes('/aprovar/midia/') && response.status() === 404) {
      failed += 1;
      if (failed >= expected) {
        release();
      }
    }
  };
  page.on('response', onResponse);
  await page.route('**/_next/static/**', async (route: Route) => {
    if (route.request().resourceType() === 'script') {
      await Promise.race([released, new Promise((resolve) => setTimeout(resolve, 10_000))]);
    }
    await route.continue();
  });
  return async () => {
    page.off('response', onResponse);
    await page.unrouteAll({ behavior: 'wait' });
  };
}

test.describe('derivado ausente no disco', () => {
  // Sem o service worker: ele serve /_next/static do cache, por fora do `page.route`.
  test.use({ serviceWorkers: 'block' });

  test('link mágico e lote com o derivado ausente no disco: a imagem que falha antes da hidratação mostra a reserva, nunca a imagem quebrada (T-01, TELAS-429)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tag = suffix();
    const client = await planningClient(`Derivado sumido e2e ${tag}`, []);
    const accountId = await connectedAccount(client.id, `conta_${tag}`);
    // Carrossel: imagem sem o derivado no disco (posição 0), vídeo pronto sem o quadro de
    // capa no disco (1) e uma imagem que carrega (2, de outro post).
    const carousel = await readyPost({
      clientId: client.id,
      accountId,
      caption: `Carrossel sumido ${tag}`,
      status: 'awaiting_client',
    });
    const donor = await readyPost({ clientId: client.id, accountId, caption: `Doador ${tag}` });
    await withDatabase(async (db) => {
      await db.query("update posts set type = 'carousel' where id = $1", [carousel.id]);
      const missing = missingDerivative(client.id);
      await db.query(
        `update media_assets set local_thumb_path = $2, local_preview_path = $2
          where id = (select media_asset_id from post_media where post_id = $1 and position = 0)`,
        [carousel.id, missing],
      );
      await db.query('update post_media set post_id = $1, position = 2 where post_id = $2', [
        carousel.id,
        donor.id,
      ]);
    });
    await videoWithMissingFrame(client.id, carousel.id, 1);
    await pendingApproval(client.id, carousel.id);
    const token = await magicLink({ clientId: client.id, postId: carousel.id });

    // Prévia principal, miniatura 0 e miniatura 1: três 404 antes da hidratação.
    const releasePost = await holdScriptsUntilMediaFails(page, 3);
    await page.goto(`/aprovar/${token}`);
    await expect(page.getByText(`Carrossel sumido ${tag}`)).toBeVisible();
    await waitForHydration(page.getByRole('button', { name: 'Aprovar', exact: true }));
    await expect(page.getByText('Prévia indisponível', { exact: true })).toBeVisible();
    const thumbs = page
      .getByRole('list', { name: 'Todas as mídias do post' })
      .getByRole('listitem');
    await expect(thumbs).toHaveCount(3);
    await expect(thumbs.nth(0)).toHaveText('Sem miniatura');
    await expect(thumbs.nth(1)).toHaveText('Sem miniatura');
    await expect(thumbs.nth(1).locator('svg.lucide-play')).toHaveCount(1);
    await expect(thumbs.nth(0).locator('img')).toHaveCount(0);
    await expect(thumbs.nth(1).locator('img')).toHaveCount(0);
    // A imagem que chega continua imagem (a reserva não troca o que carregou).
    await expect
      .poll(() =>
        thumbs
          .nth(2)
          .locator('img')
          .evaluate(
            (img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth,
          ),
      )
      .toBeGreaterThan(0);
    await expect.poll(() => brokenImages(page)).toBe(0);
    await expectNoHorizontalOverflow(page);
    await releasePost();

    // Lote: o carrossel (capa sem o derivado), um reel com o vídeo sem o quadro no disco e
    // três posts cuja capa carrega (no celular o último fica longe, com a carga `lazy` adiada).
    const reel = await readyPost({
      clientId: client.id,
      accountId,
      caption: `Reel sumido ${tag}`,
      status: 'awaiting_client',
    });
    await withDatabase(async (db) => {
      await db.query("update posts set type = 'reel' where id = $1", [reel.id]);
      await db.query('delete from post_media where post_id = $1', [reel.id]);
    });
    await videoWithMissingFrame(client.id, reel.id, 0);
    await pendingApproval(client.id, reel.id);
    const good: string[] = [];
    for (let index = 1; index <= 3; index += 1) {
      const caption = `Capa boa ${index} ${tag}`;
      const post = await readyPost({
        clientId: client.id,
        accountId,
        caption,
        status: 'awaiting_client',
      });
      await pendingApproval(client.id, post.id);
      good.push(caption);
    }
    const batchToken = await magicLink({ clientId: client.id, postId: null });

    // As duas capas sem derivado: dois 404 antes da hidratação.
    const releaseBatch = await holdScriptsUntilMediaFails(page, 2);
    await page.goto(`/aprovar/lote/${batchToken}`);
    const cards = page.getByTestId('batch-post');
    await expect(cards).toHaveCount(5);
    await waitForHydration(cards.first().getByRole('button', { name: 'Aprovar este' }));
    const carouselCard = cards.filter({ hasText: `Carrossel sumido ${tag}` });
    await expect(carouselCard.getByText('Prévia indisponível', { exact: true })).toBeVisible();
    await expect(carouselCard.locator('img')).toHaveCount(0);
    const reelCard = cards.filter({ hasText: `Reel sumido ${tag}` });
    await expect(reelCard.getByText('Prévia indisponível', { exact: true })).toBeVisible();
    await expect(reelCard.getByText('Vídeo', { exact: true })).toBeVisible();
    await expect(reelCard.locator('img')).toHaveCount(0);
    for (const caption of good) {
      const card = cards.filter({ hasText: caption });
      await card.locator('img').scrollIntoViewIfNeeded();
      await expect
        .poll(() =>
          card
            .locator('img')
            .evaluate(
              (img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth,
            ),
        )
        .toBeGreaterThan(0);
      await expect(card.getByText('Prévia indisponível', { exact: true })).toHaveCount(0);
    }
    await expect.poll(() => brokenImages(page)).toBe(0);
    await expectNoHorizontalOverflow(page);
    await releaseBatch();
  });
});

test.describe('Server Action sem conexão ou com resposta inesperada', () => {
  // Sem o service worker: o `page.route` que derruba a Server Action (sem conexão, 502) não pode
  // ser contornado por ele; cada teste confere com `expectNoServiceWorker`.
  test.use({ serviceWorkers: 'block' });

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
    await expectNoServiceWorker(page);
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

  test('página do post sem conexão: "Comentar", "Enviar para aprovação" e "Revogar" dizem o que aconteceu, o texto e a marca "Interno" ficam e o foco nunca cai no <body>', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tag = suffix();
    const client = await planningClient(`Sem conexão e2e ${tag}`, [
      { email: DEMO.gestor.email, role: 'gestor' },
    ]);
    const accountId = await connectedAccount(client.id, `conta_${tag}`);
    const post = await readyPost({ clientId: client.id, accountId, caption: `Rascunho ${tag}` });
    const postPath = `/painel/posts/${post.ulid}`;

    await login(page, DEMO.gestor.email);
    await expect(page).toHaveURL(/\/painel$/);
    await page.goto(postPath);
    const conversation = page.getByRole('region', { name: 'Conversa' });
    const body = conversation.getByLabel('Novo comentário');
    const internal = conversation.getByLabel('Interno — o cliente não vê');
    const comment = conversation.getByRole('button', { name: 'Comentar' });
    const panel = page.getByTestId('approval-panel');
    const send = panel.getByTestId('approval-send');
    await expect(send).toHaveText('Enviar para aprovação');
    await waitForHydration(comment);
    await waitForHydration(send);

    // A Server Action não chega ao servidor (a rede caiu): nada de "Erro 500".
    const offline = (route: Route) =>
      route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue();
    await expectNoServiceWorker(page);
    await page.route(`**${postPath}`, offline);

    const text = `Comentário escrito sem rede ${tag}`;
    await body.fill(text);
    await internal.check();
    await comment.click();
    const commentLost = conversation.getByTestId('action-connection-lost');
    await expect(commentLost).toContainText(
      'Sem conexão com o servidor: não deu para confirmar se o comentário foi enviado.',
    );
    await expect(commentLost).toBeFocused();
    await expect(body).toHaveValue(text);
    await expect(internal).toBeChecked();
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await expectNoHorizontalOverflow(page);

    await send.click();
    const sendLost = panel.getByTestId('action-connection-lost');
    await expect(sendLost).toContainText(
      'Sem conexão com o servidor: não deu para confirmar se o post foi enviado.',
    );
    await expect(sendLost).toBeFocused();
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    // O comentário continua na tela, com o texto e a marca.
    await expect(body).toHaveValue(text);
    await expect(internal).toBeChecked();
    expect((await postState(post.ulid)).status).toBe('draft');
    expect(await commentsOf(post.id)).toEqual([]);
    await page.unrouteAll({ behavior: 'wait' });

    // Com a rede de volta: o mesmo botão envia, o aviso some e o comentário sai interno.
    await comment.click();
    await expect(
      conversation.getByText('Comentário interno salvo — o cliente não vê.'),
    ).toBeVisible();
    await expect(commentLost).toHaveCount(0);
    await expect(comment).toBeFocused();
    await expect(body).toHaveValue('');
    await expect(internal).not.toBeChecked();
    expect(await commentsOf(post.id)).toEqual([{ body: text, internal: true }]);

    await send.click();
    await expect(panel.getByTestId('approval-feedback')).toContainText(
      'Nenhum aprovador cadastrado para este cliente',
    );
    await expect(panel.getByTestId('issued-link-url')).toHaveValue(/\/aprovar\/[A-Za-z0-9]{64}$/);
    await expect(sendLost).toHaveCount(0);
    expect((await postState(post.ulid)).status).toBe('awaiting_client');

    // "Revogar" sem conexão: o aviso vai para o topo, como as outras recusas.
    const links = await openSummary(page, 'Links enviados (1)');
    await page.route(`**${postPath}`, offline);
    await links.getByRole('button', { name: 'Revogar' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Revogar' }).click();
    await expect(page.getByTestId('page-error')).toContainText(
      'Sem conexão com o servidor: não deu para confirmar se o link foi revogado.',
    );
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await expectFocusInside(page);
    await page.unrouteAll({ behavior: 'wait' });
    expect((await linksOfPost(post.id)).map((link) => link.revoked)).toEqual([false]);
  });

  test('composer sem conexão: "Enviar para aprovação" e "Salvar rascunho" dizem que não deu para confirmar, a legenda fica e o foco continua no botão', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tag = suffix();
    const client = await planningClient(`Composer sem conexão e2e ${tag}`, [
      { email: DEMO.gestor.email, role: 'gestor' },
    ]);
    const accountId = await connectedAccount(client.id, `conta_${tag}`);
    const post = await readyPost({ clientId: client.id, accountId, caption: `Rascunho ${tag}` });
    const editPath = `/painel/posts/${post.ulid}/editar`;

    await login(page, DEMO.gestor.email);
    await expect(page).toHaveURL(/\/painel$/);
    await page.goto(editPath);
    const caption = page.getByLabel('Legenda');
    await waitForHydration(caption);
    const send = page.getByTestId('send-for-approval');
    const save = page.getByRole('button', { name: 'Salvar rascunho' });
    await waitForHydration(send);

    const offline = (route: Route) =>
      route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue();
    await expectNoServiceWorker(page);
    await page.route(`**${editPath}`, offline);
    const text = `Legenda escrita sem rede ${tag}`;
    await caption.fill(text);

    await send.click();
    const feedback = page.getByTestId('save-feedback');
    await expect(feedback).toContainText(
      'Sem conexão com o servidor: não deu para confirmar se o post foi enviado para aprovação.',
    );
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await expect(caption).toHaveValue(text);
    await expect(send).toBeFocused();
    await expectNoHorizontalOverflow(page);

    await save.click();
    await expect(feedback).toContainText(
      'Sem conexão com o servidor: não deu para confirmar se o rascunho foi salvo.',
    );
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await expect(caption).toHaveValue(text);
    await expect(save).toBeFocused();
    expect(await postState(post.ulid)).toMatchObject({ status: 'draft', version: 1 });
    await page.unrouteAll({ behavior: 'wait' });

    // Com a rede de volta, o mesmo botão envia o que está na tela.
    await send.click();
    await expect(page).toHaveURL(new RegExp(`/painel/posts/${post.ulid}$`));
    expect(await postState(post.ulid)).toMatchObject({ status: 'awaiting_client', version: 2 });
  });

  test('resposta inesperada do servidor (502 em HTML, app reiniciando no deploy): "Comentar" e "Salvar rascunho" dizem que o servidor não respondeu direito, o texto fica e nada de "Erro 500" (B-21)', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tag = suffix();
    const client = await planningClient(`Resposta 502 e2e ${tag}`, [
      { email: DEMO.gestor.email, role: 'gestor' },
    ]);
    const accountId = await connectedAccount(client.id, `conta_${tag}`);
    const post = await readyPost({ clientId: client.id, accountId, caption: `Rascunho ${tag}` });
    const postPath = `/painel/posts/${post.ulid}`;
    const editPath = `${postPath}/editar`;
    // O Caddy responde no lugar do app (reiniciando): HTML, sem o cabeçalho da Server Action.
    const badGateway = (route: Route) =>
      route.request().method() === 'POST'
        ? route.fulfill({
            status: 502,
            contentType: 'text/html',
            body: '<html><body><h1>502 Bad Gateway</h1></body></html>',
          })
        : route.continue();

    await login(page, DEMO.gestor.email);
    await expect(page).toHaveURL(/\/painel$/);
    await page.goto(postPath);
    const conversation = page.getByRole('region', { name: 'Conversa' });
    const body = conversation.getByLabel('Novo comentário');
    const comment = conversation.getByRole('button', { name: 'Comentar' });
    await waitForHydration(comment);

    await expectNoServiceWorker(page);
    await page.route(`**${postPath}`, badGateway);
    const text = `Comentário durante o deploy ${tag}`;
    await body.fill(text);
    await comment.click();
    const commentLost = conversation.getByTestId('action-connection-lost');
    await expect(commentLost).toContainText(
      'O servidor não respondeu direito (ele pode estar sendo atualizado) e não deu para confirmar se o pedido chegou. Aguarde alguns instantes e tente de novo',
    );
    await expect(commentLost).toBeFocused();
    await expect(body).toHaveValue(text);
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 })).not.toHaveText(/Algo deu errado/);
    await expectNoHorizontalOverflow(page);
    expect(await commentsOf(post.id)).toEqual([]);
    await page.unrouteAll({ behavior: 'wait' });

    // O servidor voltou: o mesmo botão envia o texto que ficou.
    await comment.click();
    await expect(conversation.getByText('Comentário enviado.')).toBeVisible();
    await expect(commentLost).toHaveCount(0);
    expect(await commentsOf(post.id)).toEqual([{ body: text, internal: false }]);

    // Composer: "Salvar rascunho" com o 502 vira a recusa junto dos botões, a legenda fica.
    await page.goto(editPath);
    const caption = page.getByLabel('Legenda');
    await waitForHydration(caption);
    const save = page.getByRole('button', { name: 'Salvar rascunho' });
    await page.route(`**${editPath}`, badGateway);
    const legend = `Legenda durante o deploy ${tag}`;
    await caption.fill(legend);
    await save.click();
    const feedback = page.getByTestId('save-feedback');
    await expect(feedback).toContainText('O servidor não respondeu direito');
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await expect(caption).toHaveValue(legend);
    await expect(save).toBeFocused();
    expect(await postState(post.ulid)).toMatchObject({ status: 'draft', version: 1 });
    await page.unrouteAll({ behavior: 'wait' });

    await save.click();
    await expect(page.getByTestId('composer-status')).toContainText('versão 2');
    await expect(page.getByText('Rascunho salvo.', { exact: true }).last()).toBeVisible();
    expect((await postState(post.ulid)).version).toBe(2);
  });

  test('página do post: "Revogar" pela confirmação e "Reemitir" com o link novo; o foco nunca cai no <body>', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tag = suffix();
    const client = await planningClient(`Links da página e2e ${tag}`, [
      { email: DEMO.gestor.email, role: 'gestor' },
    ]);
    const accountId = await connectedAccount(client.id, `conta_${tag}`);
    const post = await readyPost({
      clientId: client.id,
      accountId,
      caption: `Post dos links ${tag}`,
      status: 'awaiting_client',
    });
    await pendingApproval(client.id, post.id);
    // Os dois são aprovadores do cliente: só quem ainda aprova tem "Reemitir" (VS-02).
    const ritaUser = await clientUser({
      clientId: client.id,
      role: 'client_admin',
      name: `Rita ${tag}`,
      tag,
    });
    const brunoUser = await clientUser({
      clientId: client.id,
      role: 'client_admin',
      name: `Bruno ${tag}`,
      tag,
    });
    const ritaUlid = newUlid();
    const brunoUlid = newUlid();
    await magicLink({
      clientId: client.id,
      postId: post.id,
      recipientName: ritaUser.name,
      recipientEmail: ritaUser.email,
      ulid: ritaUlid,
    });
    await magicLink({
      clientId: client.id,
      postId: post.id,
      recipientName: brunoUser.name,
      recipientEmail: brunoUser.email,
      ulid: brunoUlid,
    });

    await login(page, DEMO.gestor.email);
    await expect(page).toHaveURL(/\/painel$/);
    await page.goto(`/painel/posts/${post.ulid}`);
    await openSummary(page, 'Links enviados (2)');
    const links = page.getByTestId('approval-links');

    // Revogar: confirmação no diálogo; o retorno no topo recebe o foco (o botão some).
    const rita = links.locator(`[data-link="${ritaUlid}"]`);
    await rita.getByRole('button', { name: 'Revogar' }).click();
    const confirmRevoke = page.getByRole('dialog').getByRole('button', { name: 'Revogar' });
    await expect(page.getByRole('dialog')).toContainText(`Revogar o link de Rita ${tag}?`);
    await confirmRevoke.click();
    await expect(page.getByTestId('page-success')).toContainText('Link revogado.');
    await expect(rita).toContainText('Este link foi revogado pela agência.');
    await expect(rita.getByRole('button', { name: 'Revogar' })).toHaveCount(0);
    await expectFocusInside(page);

    // Reemitir sem conexão: o aviso fica na linha (sem afirmar que nada mudou) e o foco no botão.
    const bruno = links.locator(`[data-link="${brunoUlid}"]`);
    const reissue = bruno.getByRole('button', { name: 'Reemitir' });
    const postPath = `/painel/posts/${post.ulid}`;
    const offline = (route: Route) =>
      route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue();
    await expectNoServiceWorker(page);
    await page.route(`**${postPath}`, offline);
    await reissue.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Reemitir' }).click();
    await expect(bruno.getByTestId('reissue-feedback')).toContainText(
      'Sem conexão com o servidor: não deu para confirmar se o link foi reemitido.',
    );
    await expect(reissue).toBeFocused();
    await page.unroute(`**${postPath}`, offline);
    expect(await linksOfPost(post.id)).toHaveLength(2);

    // Reemitir: confirmação; o link novo vai por e-mail e aparece na linha para copiar, e o foco
    // volta ao botão.
    await reissue.click();
    await expect(page.getByRole('dialog')).toContainText(`Reemitir o link de Bruno ${tag}?`);
    await expect(page.getByRole('dialog')).toContainText('O novo vai por e-mail para ela');
    await page.getByRole('dialog').getByRole('button', { name: 'Reemitir' }).click();
    await expect(bruno.getByTestId('reissue-feedback')).toContainText(
      'Link novo emitido e enviado por e-mail; os links anteriores desta pessoa para este post deixaram de valer.',
    );
    const url = bruno.getByTestId('issued-link-url');
    await expect(url).toHaveValue(/\/aprovar\/[A-Za-z0-9]{64}$/);
    await expect(reissue).toBeFocused();
    await expect(links.locator('summary')).toHaveText('Links enviados (3)');
    await expectNoHorizontalOverflow(page);
    expect(await linksOfPost(post.id)).toEqual([
      { recipient: `Rita ${tag}`, revoked: true, version: 1 },
      { recipient: `Bruno ${tag}`, revoked: true, version: 1 },
      { recipient: `Bruno ${tag}`, revoked: false, version: 1 },
    ]);
    const firstPath = new URL(await url.inputValue()).pathname;

    // De novo pela linha antiga (já revogada): o diálogo diz que o link mais novo da pessoa
    // também cai, e cai mesmo — nunca ficam dois links válidos para o Bruno.
    await reissue.click();
    await expect(page.getByRole('dialog')).toContainText(
      'Os links desta pessoa para este post deixam de valer, inclusive um mais novo que ainda esteja valendo.',
    );
    await page.getByRole('dialog').getByRole('button', { name: 'Reemitir' }).click();
    await expect(links.locator('summary')).toHaveText('Links enviados (4)');
    await expect(url).not.toHaveValue(new RegExp(`${firstPath}$`));
    await expect(reissue).toBeFocused();
    expect(await linksOfPost(post.id)).toEqual([
      { recipient: `Rita ${tag}`, revoked: true, version: 1 },
      { recipient: `Bruno ${tag}`, revoked: true, version: 1 },
      { recipient: `Bruno ${tag}`, revoked: true, version: 1 },
      { recipient: `Bruno ${tag}`, revoked: false, version: 1 },
    ]);

    // O link da primeira reemissão não abre mais; o novo abre a tela de aprovação sem login.
    const path = new URL(await url.inputValue()).pathname;
    await page.context().clearCookies();
    await page.goto(firstPath);
    await expect(page.getByText('Este link foi revogado pela agência.')).toBeVisible();
    await page.goto(path);
    await expect(page.getByRole('heading', { name: 'Aprovar post' })).toBeVisible();
  });
});
