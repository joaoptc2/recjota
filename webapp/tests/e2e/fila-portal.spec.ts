import type { Page, Route } from '@playwright/test';
import {
  addComment,
  approvalsOfPost,
  brandClient,
  clientUser,
  connectedAccount,
  expectFocusInside,
  pendingApproval,
  postState,
  readyPost,
  requireInternalReview,
} from './approval-helpers';
import {
  DEMO,
  expect,
  expectNoServiceWorker,
  isMobile,
  login,
  test,
  waitForHydration,
} from './fixtures';
import { expectNoHorizontalOverflow, planningClient, suffix } from './planning-helpers';

/**
 * Fila de aprovação e portal do cliente (Fase B, passo D2) no celular
 * (390 px) e no desktop: o gestor envia da revisão interna pela fila, o
 * cliente decide pelo portal e vê a conversa sem os comentários internos,
 * "Aprovar todos", o white-label (cor e logo do cliente), o visualizador que
 * só vê, textos longos sem espaço e o foco, que nunca cai no `<body>`. Cada
 * teste usa um cliente próprio (sufixo aleatório) com usuários do cliente
 * próprios — o portal deles só mostra o que o teste gravou.
 */

async function card(page: Page, postUlid: string) {
  const locator = page.locator(`[data-testid="queue-card"][data-post="${postUlid}"]`);
  await expect(locator).toBeVisible();
  return locator;
}

test('gestor envia da revisão interna pela fila: o link sai no topo, o foco não cai no <body> e o post vai ao cliente', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Fila e2e ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  await requireInternalReview(client.id);
  const approver = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Aprovadora ${tag}`,
    tag,
  });
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({
    clientId: client.id,
    accountId,
    caption: `Revisado pela equipe ${tag}`,
    status: 'in_review',
  });

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/aprovacoes?cliente=${client.ulid}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Aprovações' })).toBeAttached();
  const item = await card(page, post.ulid);
  await expect(item).toContainText('Em revisão interna');
  await expect(item.getByTestId('queue-card-client')).toHaveText(client.name);
  const nav = page.getByRole('navigation', { name: 'Situação dos posts na fila' });
  await expect(nav.getByRole('link', { name: 'Pendentes' })).toHaveAttribute(
    'aria-current',
    'page',
  );

  const send = item.getByTestId('queue-send');
  await expect(send).toHaveText('Enviar ao cliente');
  await waitForHydration(send);
  await send.focus();
  await page.keyboard.press('Enter');

  await expect(page.getByTestId('page-success')).toHaveText('Link enviado para 1 pessoa(s).');
  const links = page.getByTestId('queue-issued-links');
  await expect(links.getByTestId('issued-link-url')).toHaveValue(/\/aprovar\/[A-Za-z0-9]{64}$/);
  await expect(links).toContainText(approver.name);
  await expectFocusInside(page);
  expect(await postState(post.ulid)).toMatchObject({ status: 'awaiting_client' });
  // Na fila relida, o post aguarda o cliente e o botão passa a reenviar.
  await expect(item).toContainText('Aguardando cliente');
  await expect(item.getByTestId('queue-send')).toHaveText('Reenviar link');
  await expect(item).toContainText('responder até');
  await expectNoHorizontalOverflow(page);

  // Trocar de filtro: o retorno do topo some, os links emitidos continuam (APROVACAO-313).
  const changes = nav.getByRole('link', { name: 'Com ajustes' });
  await waitForHydration(changes);
  await changes.click();
  await expect(page).toHaveURL(new RegExp(`cliente=${client.ulid}&filtro=ajustes$`));
  await expect(page.getByTestId('queue-empty')).toContainText('Troque o filtro acima');
  await expect(page.getByTestId('page-success')).toHaveCount(0);
  await expect(links.getByTestId('issued-link-url')).toHaveValue(/\/aprovar\//);
  // Fechar os links leva o foco para a lista, não para o <body>.
  const close = page.getByRole('button', { name: 'Fechar os links emitidos' });
  await waitForHydration(close);
  await close.click();
  await expect(page.getByTestId('queue-issued-links')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Posts da fila' })).toBeFocused();
});

test('filtros da fila pelo teclado: o foco fica no filtro escolhido, na agência e no portal (nunca no <body>)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Filtros e2e ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  const approver = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Filtro ${tag}`,
    tag,
  });

  /** Tab até o filtro (foco pelo teclado), Enter, espera o endereço e confere o foco. */
  async function chooseByKeyboard(name: string, url: RegExp) {
    const nav = page.getByRole('navigation', { name: 'Situação dos posts na fila' });
    const link = nav.getByRole('link', { name });
    await waitForHydration(link);
    await link.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(url);
    await expect(link).toHaveAttribute('aria-current', 'page');
    await expect(link).toBeFocused();
    await expectFocusInside(page);
  }

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/aprovacoes?cliente=${client.ulid}`);
  await expect(page.getByTestId('approval-queue')).toBeVisible();
  await chooseByKeyboard('Reprovados', new RegExp(`cliente=${client.ulid}&filtro=reprovados$`));
  await expect(page.getByTestId('queue-empty')).toContainText('Troque o filtro acima');
  await chooseByKeyboard('Pendentes', new RegExp(`aprovacoes\\?cliente=${client.ulid}$`));

  await page.context().clearCookies();
  await login(page, approver.email);
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto('/portal/aprovacoes');
  await expect(page.getByTestId('approval-queue')).toBeVisible();
  await chooseByKeyboard('Com ajustes', /\/portal\/aprovacoes\?filtro=ajustes$/);
  await chooseByKeyboard('Aprovados', /\/portal\/aprovacoes\?filtro=prontos$/);
  await chooseByKeyboard('Pendentes', /\/portal\/aprovacoes$/);
});

test('agência: o seletor mantém o filtro; enviar em "Com ajustes" tira o post da lista e os links ficam no topo; Revogar e Reemitir no painel', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Ajustes e2e ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  const approver = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Rita ${tag}`,
    tag,
  });
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({
    clientId: client.id,
    accountId,
    caption: `Ajustado pela equipe ${tag}`,
    status: 'changes_requested',
  });

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/aprovacoes?filtro=ajustes');
  // Seletor de cliente: formulário GET com "Ver" (sem handler inline), que mantém o filtro.
  await page.getByLabel('Cliente', { exact: true }).selectOption(client.ulid);
  await page.getByRole('button', { name: 'Ver' }).click();
  await expect(page).toHaveURL(new RegExp(`filtro=ajustes&cliente=${client.ulid}$`));
  const nav = page.getByRole('navigation', { name: 'Situação dos posts na fila' });
  await expect(nav.getByRole('link', { name: 'Com ajustes' })).toHaveAttribute(
    'aria-current',
    'page',
  );

  const item = await card(page, post.ulid);
  const send = item.getByTestId('queue-send');
  await expect(send).toHaveText('Enviar para aprovação');
  await waitForHydration(send);
  await send.click();
  // O post foi ao cliente e saiu de "Com ajustes": o retorno e os links ficam no topo, e o foco
  // vai para o retorno (no Laravel a tela quebrava ao esvaziar a lista, APROVACAO-286).
  await expect(page.getByTestId('page-success')).toHaveText('Link enviado para 1 pessoa(s).');
  await expect(page.getByTestId('queue-empty')).toBeVisible();
  const issued = page.getByTestId('queue-issued-links');
  await expect(issued.getByTestId('issued-link-url')).toHaveValue(/\/aprovar\/[A-Za-z0-9]{64}$/);
  await expect(issued.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute(
    'href',
    /^https:\/\/wa\.me\/\?text=/,
  );
  await expectFocusInside(page);
  expect(await postState(post.ulid)).toMatchObject({ status: 'awaiting_client' });

  // Em "Pendentes", o painel lista o link enviado com "Revogar" e "Reemitir".
  const pending = nav.getByRole('link', { name: 'Pendentes' });
  await waitForHydration(pending);
  await pending.click();
  await expect(page).toHaveURL(new RegExp(`cliente=${client.ulid}$`));
  const awaiting = await card(page, post.ulid);
  const toggle = awaiting.getByTestId('queue-toggle');
  await waitForHydration(toggle);
  await toggle.click();
  const links = awaiting.getByTestId('approval-links');
  await links.locator('summary').click();
  await expect(links).toHaveAttribute('open', '');
  await expect(links.getByTestId('approval-link')).toHaveCount(1);
  const linkUlid = await links.getByTestId('approval-link').getAttribute('data-link');
  const row = links.locator(`[data-link="${linkUlid}"]`);
  await expect(row).toContainText(approver.name);
  await row.getByRole('button', { name: 'Revogar' }).click();
  await expect(page.getByRole('dialog')).toContainText(`Revogar o link de ${approver.name}?`);
  await page.getByRole('dialog').getByRole('button', { name: 'Revogar' }).click();
  await expect(page.getByTestId('page-success')).toContainText('Link revogado.');
  await expect(row).toContainText('Este link foi revogado pela agência.');
  await expectFocusInside(page);

  const reissue = row.getByRole('button', { name: 'Reemitir' });
  await reissue.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reemitir' }).click();
  await expect(row.getByTestId('reissue-feedback')).toContainText('Link novo emitido');
  await expect(row.getByTestId('issued-link-url')).toHaveValue(/\/aprovar\/[A-Za-z0-9]{64}$/);
  await expect(reissue).toBeFocused();
  await expect(links.locator('summary')).toHaveText('Links enviados (2)');
  await expectNoHorizontalOverflow(page);
});

test('cliente decide pelo portal e vê a conversa sem os comentários internos; a nota obrigatória fica junto do campo', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Portal e2e ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  const approver = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Aprovador ${tag}`,
    tag,
  });
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({
    clientId: client.id,
    accountId,
    caption: `Post para o cliente ${tag}`,
    status: 'awaiting_client',
  });
  await pendingApproval(client.id, post.id);
  await addComment({
    clientId: client.id,
    postId: post.id,
    body: `SEGREDO DA AGENCIA ${tag}`,
    internal: true,
    userEmail: DEMO.gestor.email,
  });
  await addComment({
    clientId: client.id,
    postId: post.id,
    body: `Recado para o cliente ${tag}`,
    userEmail: DEMO.gestor.email,
  });

  await login(page, approver.email);
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page).toHaveTitle(`Seu painel — ${client.name}`);
  await expect(page.getByTestId('portal-awaiting')).toContainText('1 post aguarda sua aprovação');
  await expect(page.getByTestId('portal-awaiting')).toContainText('O prazo mais próximo é');
  await expect(page.getByTestId('portal-awaiting-list')).toContainText(
    `Post para o cliente ${tag}`,
  );
  const decideLink = page.getByRole('link', { name: 'Decidir em Aprovações' });
  await waitForHydration(decideLink);
  await decideLink.click();
  await expect(page).toHaveURL(/\/portal\/aprovacoes$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Aprovações' })).toBeVisible();

  const item = await card(page, post.ulid);
  const open = item.getByTestId('queue-toggle');
  await expect(open).toHaveText('Abrir');
  await waitForHydration(open);
  await open.click();
  await expect(open).toHaveAttribute('aria-expanded', 'true');
  await expect(open).toHaveText('Fechar');
  await expect(open).toBeFocused();
  const panel = item.getByTestId('queue-panel');
  const conversation = panel.getByTestId('queue-conversation');
  await expect(conversation).toContainText(`Recado para o cliente ${tag}`);
  await expect(conversation).not.toContainText('SEGREDO');
  await expect(panel.getByLabel('Interno — o cliente não vê')).toHaveCount(0);
  // A imagem do post carrega pela rota autenticada (o cliente tem sessão).
  await expect
    .poll(() =>
      panel
        .locator('img')
        .first()
        .evaluate((image: HTMLImageElement) => (image.complete ? image.naturalWidth : 0)),
    )
    .toBeGreaterThan(0);

  // Pedir ajustes sem texto: o erro fica junto do campo, que recebe o foco e o leitor de tela
  // lê com o erro (ARQUITETURA §15, "Erro de campo depois do envio").
  const changes = panel.getByRole('button', { name: 'Solicitar ajustes' });
  await changes.click();
  await expect(panel.getByText('Descreva o ajuste desejado.')).toBeVisible();
  await expect(panel.getByLabel('Comentário da decisão')).toHaveAttribute('aria-invalid', 'true');
  await expect(panel.getByLabel('Comentário da decisão')).toBeFocused();
  await expect(panel.getByLabel('Comentário da decisão')).toHaveAccessibleDescription(
    'Descreva o ajuste desejado.',
  );
  await panel.getByLabel('Comentário da decisão').fill(`Troque a foto ${tag}`);
  await changes.click();

  await expect(page.getByTestId('page-success')).toHaveText(
    'Decisão registrada. A equipe foi avisada.',
  );
  // O post saiu de "Pendentes": o foco vai para o retorno, não para o <body>.
  await expect(page.getByTestId('queue-empty')).toContainText('Nada nesta lista');
  await expect(page.getByTestId('page-feedback')).toBeFocused();
  expect(await approvalsOfPost(post.id)).toEqual([
    { status: 'changes_requested', via: 'portal', note: `Troque a foto ${tag}` },
  ]);
  expect(await postState(post.ulid)).toMatchObject({ status: 'changes_requested' });

  // A nota virou mensagem da conversa, que o cliente vê em "Com ajustes" e na página do post.
  await page.goto('/portal/aprovacoes?filtro=ajustes');
  const changed = await card(page, post.ulid);
  const reopen = changed.getByTestId('queue-toggle');
  await waitForHydration(reopen);
  await reopen.click();
  await expect(changed.getByTestId('queue-conversation')).toContainText(`Troque a foto ${tag}`);
  await page.goto(`/portal/posts/${post.ulid}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Post para revisão' })).toBeVisible();
  await expect(page.getByTestId('portal-post-comments')).toContainText(`Troque a foto ${tag}`);
  await expect(page.getByTestId('portal-post-comments')).not.toContainText('SEGREDO');
  await expectNoHorizontalOverflow(page);
});

test('white-label: a logo do cliente no cabeçalho do portal; sem logo, a inicial na cor do cliente com contraste', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  // Cor clara: a letra da inicial passa a ser preta (no Laravel era sempre branca).
  const yellow = await planningClient(`Amarelo ${tag}`, []);
  await brandClient(yellow.id, { color: '#FDE047' });
  const yellowUser = await clientUser({
    clientId: yellow.id,
    role: 'client_admin',
    name: `Pessoa ${tag}`,
    tag,
  });
  await login(page, yellowUser.email);
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByTestId('portal-client')).toHaveText(yellow.name);
  const initial = page.getByTestId('portal-initial');
  await expect(initial).toHaveText('A');
  await expect(initial).toHaveCSS('background-color', 'rgb(253, 224, 71)');
  await expect(initial).toHaveCSS('color', 'rgb(0, 0, 0)');
  const ratio = await initial.evaluate((element) => {
    const channels = (value: string) => (value.match(/\d+/g) ?? []).slice(0, 3).map(Number);
    const luminance = (rgb: number[]) => {
      const [r = 0, g = 0, b = 0] = rgb.map((v) => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const style = getComputedStyle(element);
    const a = luminance(channels(style.backgroundColor));
    const b = luminance(channels(style.color));
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  expect(ratio).toBeGreaterThanOrEqual(4.5);
  // Nada técnico no portal; o menu leva a "Seu painel".
  const nav = isMobile(page)
    ? page.getByRole('navigation', { name: 'Navegação inferior' })
    : page.getByRole('navigation', { name: 'Navegação do portal' });
  // Fotos (Fase 2) na barra do celular; Pagamentos (Fase 4) e Contratos (Fase 3), só do
  // client_admin, Relatórios e Pedidos (Fase 5, trilha A2: pedidos de material, só no menu do
  // topo) ficam no menu do desktop (decisão I2).
  await expect(nav.getByRole('link')).toHaveText(
    isMobile(page)
      ? ['Seu painel', 'Calendário', 'Aprovações', 'Fotos']
      : [
          'Seu painel',
          'Calendário',
          'Aprovações',
          'Fotos',
          'Pagamentos',
          'Contratos',
          'Relatórios',
          'Pedidos',
        ],
  );
  await expect(nav.getByRole('link', { name: 'Seu painel' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  for (const technical of ['Integrações', 'Configurações', 'Clientes', 'Saúde do sistema']) {
    await expect(page.getByText(technical, { exact: true })).toHaveCount(0);
  }

  // Com logo: a imagem do cliente, servida pela rota autenticada, no lugar da inicial.
  await page.context().clearCookies();
  const logo = await planningClient(`Com logo ${tag}`, []);
  await brandClient(logo.id, { color: '#4F46E5', logo: true });
  const logoUser = await clientUser({
    clientId: logo.id,
    role: 'client_viewer',
    name: `Leitora ${tag}`,
    tag,
  });
  await login(page, logoUser.email);
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByTestId('portal-initial')).toHaveCount(0);
  await expect
    .poll(() =>
      page
        .getByTestId('portal-logo')
        .evaluate((image: HTMLImageElement) => (image.complete ? image.naturalWidth : 0)),
    )
    .toBeGreaterThan(0);
  // Relatórios sem coleta ainda: o vazio do portal (o próximo passo), sem número inventado.
  await page.goto('/portal/relatorios');
  await expect(page.getByTestId('metrics-empty')).toContainText(
    'Ainda não há métricas para este período',
  );
  await expect(page.getByTestId('metrics-stats')).toHaveCount(0);
  await expect(page.getByText('Exportar CSV')).toHaveCount(0);
});

test('visualizador do cliente só vê: sem "Aprovar", sem "Aprovar todos" e sem decidir; comenta; post de outro cliente → 403', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Leitura ${tag}`, []);
  const viewer = await clientUser({
    clientId: client.id,
    role: 'client_viewer',
    name: `Leitor ${tag}`,
    tag,
  });
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({
    clientId: client.id,
    accountId,
    caption: `Só para ver ${tag}`,
    status: 'awaiting_client',
  });
  await pendingApproval(client.id, post.id);
  const draft = await readyPost({ clientId: client.id, accountId, caption: `Rascunho ${tag}` });
  const other = await planningClient(`Outro ${tag}`, []);
  const foreign = await readyPost({
    clientId: other.id,
    accountId: await connectedAccount(other.id, `outra_${tag}`),
    caption: `Alheio ${tag}`,
    status: 'awaiting_client',
  });

  await login(page, viewer.email);
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByTestId('portal-awaiting')).toContainText('1 post aguarda aprovação');
  await expect(page.getByRole('link', { name: 'Ver em Aprovações' })).toBeVisible();
  await page.goto('/portal/aprovacoes');
  const item = await card(page, post.ulid);
  // Fase 5 (A1): o visualizador revisa; a faixa do papel diz o que ele faz (sem decisor cadastrado,
  // sem a lista de quem decide).
  await expect(item).toContainText('Você revisa este cliente: comente o que achar.');
  await expect(item.getByTestId('queue-approve')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Aprovar todos' })).toHaveCount(0);
  const open = item.getByTestId('queue-toggle');
  await waitForHydration(open);
  await open.click();
  const panel = item.getByTestId('queue-panel');
  await expect(panel.getByLabel('Comentário da decisão')).toHaveCount(0);
  await panel.getByLabel('Novo comentário').fill(`Gostei muito ${tag}`);
  const comment = panel.getByRole('button', { name: 'Comentar' });
  await comment.click();
  await expect(panel.getByText('Comentário enviado.')).toBeVisible();
  await expect(panel.getByTestId('queue-conversation')).toContainText(`Gostei muito ${tag}`);
  await expect(comment).toBeFocused();
  expect(await postState(post.ulid)).toMatchObject({ status: 'awaiting_client' });

  // Isolamento: post de outro cliente pelo ULID → 403; rascunho do próprio → 404 do portal. O
  // título da aba acompanha a tela (antes o 404 ficava com "Post para revisão").
  await page.goto(`/portal/posts/${post.ulid}`);
  await expect(page).toHaveTitle(`Post para revisão — ${client.name}`);
  const forbidden = await page.goto(`/portal/posts/${foreign.ulid}`);
  expect(forbidden?.status()).toBe(403);
  await expect(page).toHaveTitle(`Você não tem acesso a isto — ${client.name}`);
  const hidden = await page.goto(`/portal/posts/${draft.ulid}`);
  expect(hidden?.status()).toBe(404);
  await expect(page.getByTestId('portal-post-not-found')).toContainText('Post não disponível');
  await expect(page.getByRole('link', { name: 'Ir para o seu painel' })).toBeVisible();
  await expect(page).toHaveTitle(`Post não disponível — ${client.name}`);
});

test('nome do cliente e legenda longos sem espaço não alargam a tela (fila da agência, painel, fila e página do post do portal)', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const tag = suffix();
  const longName = `Cliente_${tag}_`.padEnd(160, 'n');
  const longWord = `legendasemespaco${'q'.repeat(300)}${tag}`;
  const client = await planningClient(longName, [{ email: DEMO.gestor.email, role: 'gestor' }]);
  const approver = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Pessoa_${tag}_`.padEnd(120, 'p'),
    tag,
  });
  const accountId = await connectedAccount(client.id, `conta_${tag}`);
  const post = await readyPost({
    clientId: client.id,
    accountId,
    caption: longWord,
    status: 'awaiting_client',
  });
  await pendingApproval(client.id, post.id);
  await addComment({
    clientId: client.id,
    postId: post.id,
    body: `comentario${'c'.repeat(300)}`,
    guestName: `Convidado_${tag}_`.padEnd(140, 'g'),
  });

  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/aprovacoes?cliente=${client.ulid}`);
  const agencyCard = await card(page, post.ulid);
  const open = agencyCard.getByTestId('queue-toggle');
  await waitForHydration(open);
  await open.click();
  await expect(agencyCard.getByTestId('queue-panel')).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.context().clearCookies();
  await login(page, approver.email);
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByTestId('portal-awaiting-list')).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.goto('/portal/aprovacoes');
  const portalCard = await card(page, post.ulid);
  const portalOpen = portalCard.getByTestId('queue-toggle');
  await waitForHydration(portalOpen);
  await portalOpen.click();
  await expect(portalCard.getByTestId('queue-panel')).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.goto(`/portal/posts/${post.ulid}`);
  await expect(page.getByTestId('portal-post-caption')).toHaveText(longWord);
  await expectNoHorizontalOverflow(page);
});

test('Voltar do navegador desfaz a troca de aba da fila (TELAS-422)', async ({ page }) => {
  const tag = suffix();
  const client = await planningClient(`Fila voltar e2e ${tag}`, [
    { email: DEMO.gestor.email, role: 'gestor' },
  ]);
  await login(page, DEMO.gestor.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/aprovacoes?cliente=${client.ulid}`);
  await expect(page.getByTestId('approval-queue')).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Situação dos posts na fila' });
  const pending = nav.getByRole('link', { name: 'Pendentes' });
  const rejected = nav.getByRole('link', { name: 'Reprovados' });
  const changes = nav.getByRole('link', { name: 'Com ajustes' });
  await waitForHydration(rejected);

  // Os filtros são links: cada troca cria entrada no histórico (no Laravel, o #[Url] trocava
  // a URL sem empilhar e o Voltar saía da fila).
  await rejected.click();
  await expect(page).toHaveURL(/filtro=reprovados$/);
  await expect(rejected).toHaveAttribute('aria-current', 'page');
  await changes.click();
  await expect(page).toHaveURL(/filtro=ajustes$/);
  await expect(changes).toHaveAttribute('aria-current', 'page');

  await page.goBack();
  await expect(page).toHaveURL(/filtro=reprovados$/);
  await expect(rejected).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('queue-empty')).toContainText('Troque o filtro acima');
  await expectFocusInside(page);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`aprovacoes\\?cliente=${client.ulid}$`));
  await expect(pending).toHaveAttribute('aria-current', 'page');
  await expectFocusInside(page);
  await page.goForward();
  await expect(page).toHaveURL(/filtro=reprovados$/);
  await expect(rejected).toHaveAttribute('aria-current', 'page');
});

test('post aguardando sem pedido da versão atual (aprovado e editado depois): "Seu painel" leva a "Ver em Aprovações" e o post só convida a comentar; com o pedido, "Decidir em Aprovações" e o caminho para decidir', async ({
  page,
}) => {
  const tag = suffix();
  const client = await planningClient(`Sem pedido ${tag}`, []);
  const accountId = await connectedAccount(client.id, `sem_pedido_${tag}`);
  const approver = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Aprovadora ${tag}`,
    tag,
  });
  // Aguardando o cliente, sem pedido pendente da versão atual (o pedido da versão anterior já foi
  // decidido; a equipe ainda vai pedir de novo): não há o que decidir agora.
  const post = await readyPost({
    clientId: client.id,
    accountId,
    caption: `Editado depois ${tag}`,
    status: 'awaiting_client',
  });

  await login(page, approver.email);
  await expect(page).toHaveURL(/\/portal$/);
  // A faixa conta o post como no Laravel; o caminho é "Ver", não "Decidir".
  await expect(page.getByTestId('portal-awaiting')).toContainText('1 post aguarda sua aprovação');
  await expect(page.getByRole('link', { name: 'Ver em Aprovações' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Decidir em Aprovações' })).toHaveCount(0);
  await page.goto(`/portal/posts/${post.ulid}`);
  await expect(page.getByText('Escreva abaixo para falar com a equipe.')).toBeVisible();
  await expect(
    page.getByText('Para aprovar, pedir ajustes ou reprovar, use Aprovações.'),
  ).toHaveCount(0);

  // A equipe pede a aprovação da versão atual: agora há o que decidir.
  await pendingApproval(client.id, post.id);
  await page.goto('/portal');
  await expect(page.getByRole('link', { name: 'Decidir em Aprovações' })).toBeVisible();
  await page.goto(`/portal/posts/${post.ulid}`);
  await expect(
    page.getByText(
      'Escreva abaixo para falar com a equipe. Para aprovar, pedir ajustes ou reprovar, use Aprovações.',
    ),
  ).toBeVisible();
});

test.describe('fila com a Server Action derrubada', () => {
  // Sem o service worker: o `page.route` que derruba a Server Action não pode ser contornado por
  // ele; cada teste confere com `expectNoServiceWorker`.
  test.use({ serviceWorkers: 'block' });

  test('conversa da fila: a caixa "Interno" continua marcada ao fechar o painel e ao abrir outro post (TELAS-129); sem conexão, o texto e a marca ficam e o foco vai para o aviso', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tag = suffix();
    const client = await planningClient(`Interno e2e ${tag}`, [
      { email: DEMO.gestor.email, role: 'gestor' },
    ]);
    const accountId = await connectedAccount(client.id, `conta_${tag}`);
    const first = await readyPost({
      clientId: client.id,
      accountId,
      caption: `Primeiro ${tag}`,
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

    await login(page, DEMO.gestor.email);
    await expect(page).toHaveURL(/\/painel$/);
    await page.goto(`/painel/aprovacoes?cliente=${client.ulid}`);
    const firstCard = await card(page, first.ulid);
    const secondCard = await card(page, second.ulid);
    const firstToggle = firstCard.getByTestId('queue-toggle');
    await waitForHydration(firstToggle);

    // Marca "Interno", fecha e reabre: a caixa continua marcada (como o `$comentarioInterno`).
    await firstToggle.click();
    const firstInternal = firstCard.getByLabel('Interno — o cliente não vê');
    await firstInternal.check();
    await firstToggle.click();
    await expect(firstCard.getByTestId('queue-panel')).toHaveCount(0);
    await firstToggle.click();
    await expect(firstInternal).toBeChecked();

    // Abrir o outro post fecha este; a caixa do outro painel vem marcada.
    await secondCard.getByTestId('queue-toggle').click();
    await expect(firstCard.getByTestId('queue-panel')).toHaveCount(0);
    const conversation = secondCard.getByTestId('queue-conversation');
    const internal = conversation.getByLabel('Interno — o cliente não vê');
    const body = conversation.getByLabel('Novo comentário');
    const submit = conversation.getByRole('button', { name: 'Comentar' });
    await expect(internal).toBeChecked();
    await waitForHydration(submit);

    // Erro de validação (comentário vazio): a marca continua (APROVACAO-103) e o foco vai ao
    // campo do comentário, lido com o erro (TELAS-ERRO-DE-CAMPO-SEM-AVISO).
    await submit.click();
    await expect(
      conversation.getByText('Escreva o comentário antes de enviar.').first(),
    ).toBeVisible();
    await expect(internal).toBeChecked();
    await expect(body).toBeFocused();
    await expect(body).toHaveAccessibleDescription(/Escreva o comentário antes de enviar\./);

    // Sem conexão: o aviso junto do botão recebe o foco; o texto e a marca ficam.
    const offline = (route: Route) =>
      route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue();
    await expectNoServiceWorker(page);
    await page.route((url) => url.pathname === '/painel/aprovacoes', offline);
    const text = `Só para a equipe ${tag}`;
    await body.fill(text);
    await submit.click();
    const lost = conversation.getByTestId('action-connection-lost');
    await expect(lost).toContainText(
      'Sem conexão com o servidor: não deu para confirmar se o comentário foi enviado.',
    );
    await expect(lost).toBeFocused();
    await expect(body).toHaveValue(text);
    await expect(internal).toBeChecked();
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    await page.unrouteAll({ behavior: 'wait' });

    await submit.click();
    await expect(
      conversation.getByText('Comentário interno salvo — o cliente não vê.'),
    ).toBeVisible();
    await expect(lost).toHaveCount(0);
    await expect(submit).toBeFocused();
    // Depois de gravar, a caixa volta desmarcada (APROVACAO-206) — também no outro cartão.
    await expect(body).toHaveValue('');
    await expect(internal).not.toBeChecked();
    await expect(conversation).toContainText(text);
    await firstToggle.click();
    await expect(firstCard.getByLabel('Interno — o cliente não vê')).not.toBeChecked();
  });

  test('"Aprovar" de um toque (duplo clique decide uma vez) e "Aprovar todos" com confirmação; o foco vai para o retorno', async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tag = suffix();
    const client = await planningClient(`Aprovar todos ${tag}`, []);
    const approver = await clientUser({
      clientId: client.id,
      role: 'client_admin',
      name: `Aprovador ${tag}`,
      tag,
    });
    const accountId = await connectedAccount(client.id, `conta_${tag}`);
    const posts = [];
    for (let i = 1; i <= 3; i++) {
      const post = await readyPost({
        clientId: client.id,
        accountId,
        caption: `Post ${i} ${tag}`,
        status: 'awaiting_client',
      });
      await pendingApproval(client.id, post.id);
      posts.push(post);
    }
    const [first, second, third] = posts;
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error('posts não criados');
    }

    await login(page, approver.email);
    await expect(page).toHaveURL(/\/portal$/);
    await page.goto('/portal/aprovacoes');
    // Fechar o painel limpa o comentário da decisão (APROVACAO-128/TELAS-129): reabrir mostra o
    // campo vazio e o "Aprovar" do cartão fechado não leva o texto esquecido.
    const thirdCard = await card(page, third.ulid);
    const thirdToggle = thirdCard.getByTestId('queue-toggle');
    await waitForHydration(thirdToggle);
    await thirdToggle.click();
    await thirdCard.getByLabel('Comentário da decisão').fill(`Esquecido ${tag}`);
    await thirdCard.getByLabel('Novo comentário').fill(`Rascunho da conversa ${tag}`);
    await thirdToggle.click();
    await expect(thirdCard.getByTestId('queue-panel')).toHaveCount(0);
    await expect(thirdToggle).toBeFocused();
    await thirdToggle.click();
    await expect(thirdCard.getByLabel('Comentário da decisão')).toHaveValue('');
    await expect(thirdCard.getByLabel('Novo comentário')).toHaveValue('');

    // O comentário digitado no painel de outro post não vai junto do "Aprovar" deste (APROVACAO-283),
    // e abrir outro cartão limpa o do anterior.
    await thirdCard.getByLabel('Comentário da decisão').fill(`Esquecido ${tag}`);
    const secondCard = await card(page, second.ulid);
    const secondToggle = secondCard.getByTestId('queue-toggle');
    await waitForHydration(secondToggle);
    await secondToggle.click();
    await expect(thirdCard.getByTestId('queue-panel')).toHaveCount(0);
    await secondCard.getByLabel('Comentário da decisão').fill(`Só do segundo ${tag}`);

    // Sem conexão: o aviso fica no cartão (sem afirmar que nada mudou) e o foco no botão.
    const firstCard = await card(page, first.ulid);
    const quick = firstCard.getByTestId('queue-approve');
    await waitForHydration(quick);
    const offline = (route: Route) =>
      route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue();
    await expectNoServiceWorker(page);
    await page.route('**/portal/aprovacoes', offline);
    await quick.click();
    await expect(firstCard.getByTestId('queue-card-error')).toContainText(
      'Sem conexão com o servidor: não deu para confirmar se a ação chegou.',
    );
    await expect(quick).toBeFocused();
    await page.unroute('**/portal/aprovacoes', offline);
    expect(await approvalsOfPost(first.id)).toEqual([{ status: 'pending', via: null, note: null }]);

    await quick.dblclick();
    await expect(page.getByTestId('page-success')).toHaveText(
      'Decisão registrada. A equipe foi avisada.',
    );
    await expect(page.locator(`[data-post="${first.ulid}"]`)).toHaveCount(0);
    await expectFocusInside(page);
    expect(await approvalsOfPost(first.id)).toEqual([
      { status: 'approved', via: 'portal', note: null },
    ]);

    const all = page.getByRole('button', { name: 'Aprovar todos' });
    await waitForHydration(all);
    await all.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Aprovar todos os posts pendentes?');
    await expect(dialog).toContainText('Os 2 posts desta lista');
    await dialog.getByRole('button', { name: 'Aprovar todos' }).click();
    await expect(page.getByTestId('page-success')).toHaveText('2 post(s) aprovado(s).');
    await expect(page.getByTestId('queue-empty')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Aprovar todos' })).toHaveCount(0);
    await expectFocusInside(page);
    for (const post of [second, third]) {
      expect(await postState(post.ulid)).toMatchObject({ status: 'approved', approvedVersion: 1 });
      expect(await approvalsOfPost(post.id)).toEqual([
        { status: 'approved', via: 'portal', note: null },
      ]);
    }
    // Os aprovados aparecem em "Aprovados" e nas próximas publicações do painel.
    await page.goto('/portal/aprovacoes?filtro=prontos');
    await expect(page.getByTestId('queue-card')).toHaveCount(3);
    await page.goto('/portal');
    await expect(page.getByTestId('portal-nothing-awaiting')).toContainText(
      'Nada esperando por você',
    );
    await expect(page.getByTestId('portal-upcoming').getByRole('link')).toHaveCount(3);
  });
});
