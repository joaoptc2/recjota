import type { Locator, Page } from '@playwright/test';
import { ulid as newUlid } from 'ulid';
import {
  clientUser,
  connectedAccount,
  expectFocusInside,
  magicToken,
  pendingApproval,
  postState,
  readyPost,
  type Seeded,
  sha256,
} from './approval-helpers';
import { textContrast } from './contrast-helpers';
import { expect, login, test, waitForHydration } from './fixtures';
import { expectFitsPhone } from './gallery-helpers';
import { ownerOfTest, planningClient, suffix, withDatabase } from './planning-helpers';

/**
 * Pessoas da aprovação com papel (ESPEC-FASE-5, trilha A1; FA.8 "E2E") no celular (390 px, e
 * 320 px no fim de cada tela) e no desktop: a agência cadastra uma pessoa sem conta e muda os
 * papéis (Decide, Revisa, Acompanha) na página do cliente; o visualizador do portal revisa e
 * comenta; o decisor vê "Comentários de revisores" no link e aprova; quem revisa ou acompanha pelo
 * link não vê os botões da decisão; "Gerar link para {pessoa}" na página do post. Cada teste grava
 * os próprios dados num cliente próprio (sufixo aleatório).
 */

const M = {
  anyDecider: 'Qualquer decisor aprova. A primeira decisão vale para todos.',
  noDecider: 'Sem decisor: os pedidos saem com link avulso, para você mandar pelo WhatsApp.',
  noModule:
    'Sem o módulo Aprovações: não recebe pedidos nem decide. Para ele decidir, libere Aprovações em Editar acesso.',
  viewerCannotDecide:
    'Esta pessoa só vê o portal, então não pode decidir. Mude o acesso dela para Aprovador e depois volte aqui.',
  emailTaken:
    'Já existe uma pessoa com este e-mail neste cliente. Mude o papel dela na lista em vez de cadastrar de novo.',
  emailIsMember:
    'Este e-mail já tem acesso ao portal deste cliente. Mude o papel da pessoa na lista.',
  reviewBanner: 'Você foi convidado a revisar. Comente o que achar; quem decide é a clínica.',
  viewBanner: 'Para acompanhar. Você não precisa fazer nada.',
} as const;

async function expectContrast(locator: Locator, what: string): Promise<void> {
  const ratio = await textContrast(locator);
  expect(ratio, `contraste de ${what}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
}

/** Pessoa sem conta gravada direto no banco (os pedidos do teste já saem com ela). */
async function approvalGuest(seed: {
  clientId: number;
  name: string;
  role: 'decider' | 'reviewer' | 'follower';
  receivesEmail?: boolean;
}): Promise<{ name: string; email: string }> {
  const email = `pessoa-${suffix()}@sem-conta-e2e.test`;
  await withDatabase((db) =>
    db.query(
      `insert into approval_guests (ulid, client_id, name, email, role, receives_email)
       values ($1, $2, $3, $4, $5, $6)`,
      [newUlid(), seed.clientId, seed.name, email, seed.role, seed.receivesEmail ?? true],
    ),
  );
  return { name: seed.name, email };
}

/** Link mágico com destinatário e acesso conhecidos (o e-mail não sai no e2e). */
async function personLink(seed: {
  clientId: number;
  post: Seeded;
  recipient: { name: string; email: string };
  access: 'decide' | 'comment' | 'view';
}): Promise<string> {
  const token = magicToken();
  await withDatabase((db) =>
    db.query(
      `insert into approval_links (ulid, token, client_id, post_id, scope, expires_at, max_uses,
         recipient_name, recipient_email, bound_version, access)
       values ($1, $2, $3, $4, 'single_post', now() + interval '72 hours', 20, $5, $6, 1, $7)`,
      [
        newUlid(),
        sha256(token),
        seed.clientId,
        seed.post.id,
        seed.recipient.name,
        seed.recipient.email,
        seed.access,
      ],
    ),
  );
  return token;
}

async function awaitingPost(clientId: number, tag: string, caption: string): Promise<Seeded> {
  const post = await readyPost({
    clientId,
    accountId: await connectedAccount(clientId, `conta_${tag}`),
    caption,
    status: 'awaiting_client',
  });
  await pendingApproval(clientId, post.id);
  return post;
}

async function openClientPage(page: Page, clientUlid: string, label: string): Promise<Locator> {
  await login(page, await ownerOfTest(label));
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/clientes/${clientUlid}`);
  const section = page.getByTestId('approval-people');
  await expect(section.getByRole('heading', { name: 'Pessoas da aprovação' })).toBeVisible();
  return section;
}

test('página do cliente: cadastrar pessoa sem conta (e-mail repetido recusado), mudar papéis com e sem conta, visualizador sem "Decide", remover; contraste, foco e sem rolagem lateral', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const tag = suffix();
  const client = await planningClient(`Papéis ${tag}`, []);
  const ana = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Ana ${tag}`,
    tag,
  });
  const vera = await clientUser({
    clientId: client.id,
    role: 'client_viewer',
    name: `Vera ${tag}`,
    tag,
  });
  const nilo = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Nilo ${tag}`,
    tag,
  });
  // Sem o módulo Aprovações: aparece na lista com o motivo, mas não conta como decisor.
  await withDatabase((db) =>
    db.query(`update users set modules = '{conteudo}' where id = $1`, [nilo.id]),
  );
  const gui = { name: `Gui ${tag}`, email: `gui-${tag}@sem-conta-e2e.test` };

  const section = await openClientPage(page, client.ulid, 'a1-pessoas');
  const row = (name: string) => section.getByTestId('approval-person').filter({ hasText: name });
  await expect(section).toContainText(M.anyDecider);
  await expect(row(ana.name)).toContainText('Com conta');
  await expect(row(ana.name)).toContainText('Decide');
  await expect(row(ana.name)).toContainText('Recebe e-mail: Sim');
  await expect(row(vera.name)).toContainText('Revisa');
  await expect(row(vera.name)).toContainText('Recebe e-mail: Não');
  await expect(row(nilo.name)).toContainText(M.noModule);
  // A seção não repete o e-mail de quem tem conta (está em "Pessoas com acesso").
  await expect(section).not.toContainText(ana.email);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expectContrast(section.getByText(M.anyDecider), `a regra (${scheme})`);
    await expectContrast(row(nilo.name).getByText(M.noModule), `o motivo (${scheme})`);
    await expectContrast(row(ana.name).getByText('Recebe e-mail: Sim'), `a linha (${scheme})`);
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await expectFitsPhone(page);

  // Adicionar pessoa sem conta: o diálogo cabe no celular; o retorno vai ao aviso do topo.
  const add = section.getByRole('button', { name: 'Adicionar pessoa sem conta' });
  await waitForHydration(add);
  await add.click();
  let dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Adicionar pessoa sem conta' })).toBeVisible();
  await dialog.getByLabel('Nome', { exact: true }).fill(gui.name);
  await dialog.getByLabel('E-mail', { exact: true }).fill(gui.email);
  await dialog.getByLabel('WhatsApp (opcional)').fill('81 99999-0000');
  await dialog.getByLabel('Papel na aprovação').selectOption('reviewer');
  await expect(dialog.getByLabel('Recebe os e-mails da aprovação')).toBeChecked();
  await expectFitsPhone(page);
  await dialog.getByRole('button', { name: 'Adicionar pessoa' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(
    `${gui.name} entrou nas pessoas da aprovação.`,
  );
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expectFocusInside(page);
  await expect(row(gui.name)).toContainText('Sem conta');
  await expect(row(gui.name)).toContainText('Revisa');
  await expect(row(gui.name)).toContainText('Recebe e-mail: Sim');
  await expect(row(gui.name)).toContainText(`${gui.email} · WhatsApp 81999990000`);

  // O mesmo e-mail (em maiúsculas) e o e-mail de quem já tem conta: recusados no diálogo, que
  // fica aberto com o que foi digitado.
  await add.click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Nome', { exact: true }).fill(`Repetida ${tag}`);
  await dialog.getByLabel('E-mail', { exact: true }).fill(gui.email.toUpperCase());
  await dialog.getByRole('button', { name: 'Adicionar pessoa' }).click();
  await expect(dialog).toContainText(M.emailTaken);
  await expectFocusInside(page);
  await expect(dialog.getByLabel('Nome', { exact: true })).toHaveValue(`Repetida ${tag}`);
  await dialog.getByLabel('E-mail', { exact: true }).fill(ana.email);
  await dialog.getByRole('button', { name: 'Adicionar pessoa' }).click();
  await expect(dialog).toContainText(M.emailIsMember);
  await expectFitsPhone(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(add).toBeFocused();
  await expect(section.getByTestId('approval-person')).toHaveCount(4);

  // Mudar o papel de quem tem conta: a Ana passa a acompanhar; sem decisor com e-mail, a faixa avisa.
  const anaRole = row(ana.name).getByRole('button', {
    name: `Mudar papel de ${ana.name} na aprovação`,
  });
  await anaRole.click();
  dialog = page.getByRole('dialog');
  await expect(
    dialog.getByRole('heading', { name: `Papel de ${ana.name} na aprovação` }),
  ).toBeVisible();
  await dialog.getByLabel('Papel na aprovação').selectOption('follower');
  await dialog.getByRole('button', { name: 'Salvar papel' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(
    `${ana.name}: Acompanha, recebe e-mail.`,
  );
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expectFocusInside(page);
  await expect(row(ana.name)).toContainText('Acompanha');
  await expect(section).toContainText(M.noDecider);

  // O visualizador do portal não decide: a opção nem aparece, e o diálogo diz o que fazer.
  await row(vera.name)
    .getByRole('button', { name: `Mudar papel de ${vera.name} na aprovação` })
    .click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Papel na aprovação').locator('option')).toHaveText([
    'Padrão da conta',
    'Revisa',
    'Acompanha',
  ]);
  await expect(dialog).toContainText(M.viewerCannotDecide);
  await expectFitsPhone(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // A pessoa sem conta passa a decidir: volta a haver decisor, e a faixa some.
  await row(gui.name)
    .getByRole('button', { name: `Mudar papel de ${gui.name} na aprovação` })
    .click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: `Dados de ${gui.name}` })).toBeVisible();
  await expect(dialog.getByLabel('E-mail', { exact: true })).toHaveValue(gui.email);
  await dialog.getByLabel('Papel na aprovação').selectOption('decider');
  await dialog.getByRole('button', { name: 'Salvar dados' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(`Dados de ${gui.name} salvos.`);
  await expect(row(gui.name)).toContainText('Decide');
  await expect(section).not.toContainText(M.noDecider);

  // Remover (com confirmação): a linha sai, e o foco vai ao aviso do topo.
  await row(gui.name)
    .getByRole('button', { name: `Remover ${gui.name}` })
    .click();
  dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(
    `Remover ${gui.name} das pessoas da aprovação? Os links que ela tem deixam de valer na hora.`,
  );
  await dialog.getByRole('button', { name: 'Remover' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(
    `${gui.name} saiu das pessoas da aprovação. Os links que ela tinha deixaram de valer.`,
  );
  await expect(row(gui.name)).toHaveCount(0);
  await expect(page.getByTestId('page-feedback')).toBeFocused();
  await expectFitsPhone(page);
});

test('revisor comenta pelo portal; quem revisa ou acompanha pelo link só vê; o decisor vê "Comentários de revisores" e aprova', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const tag = suffix();
  const client = await planningClient(`Revisão ${tag}`, []);
  const ana = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Ana ${tag}`,
    tag,
  });
  const vera = await clientUser({
    clientId: client.id,
    role: 'client_viewer',
    name: `Vera ${tag}`,
    tag,
  });
  const rui = await approvalGuest({ clientId: client.id, name: `Rui ${tag}`, role: 'reviewer' });
  const flavia = await approvalGuest({
    clientId: client.id,
    name: `Flávia ${tag}`,
    role: 'follower',
  });
  const post = await awaitingPost(client.id, tag, `Legenda para revisar ${tag}`);
  const decideToken = await personLink({
    clientId: client.id,
    post,
    recipient: ana,
    access: 'decide',
  });
  const reviewToken = await personLink({
    clientId: client.id,
    post,
    recipient: rui,
    access: 'comment',
  });
  const followToken = await personLink({
    clientId: client.id,
    post,
    recipient: flavia,
    access: 'view',
  });

  // O visualizador do portal revisa: a faixa diz quem decide; comenta sem os botões da decisão.
  await login(page, vera.email);
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto('/portal/aprovacoes');
  const card = page.locator(`[data-testid="queue-card"][data-post="${post.ulid}"]`);
  await expect(card).toContainText(
    `Você revisa este cliente: comente o que achar. Quem decide: ${ana.name}.`,
  );
  await expect(card.getByTestId('queue-approve')).toHaveCount(0);
  const open = card.getByTestId('queue-toggle');
  await waitForHydration(open);
  await open.click();
  const panel = card.getByTestId('queue-panel');
  await panel.getByLabel('Novo comentário').fill(`Faltou o telefone ${tag}`);
  const comment = panel.getByRole('button', { name: 'Comentar' });
  await comment.click();
  await expect(panel.getByText('Comentário enviado.')).toBeVisible();
  await expect(comment).toBeFocused();
  await expectFitsPhone(page);
  await page.context().clearCookies();

  // Quem revisa pelo link: título "Revisar post" (na aba também), a faixa, sem decidir.
  await page.goto(`/aprovar/${reviewToken}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Revisar post');
  await expect(page).toHaveTitle(`Revisar post — ${client.name}`);
  await expect(page.getByTestId('link-access-banner')).toHaveText(M.reviewBanner);
  await expect(page.getByRole('button', { name: 'Aprovar', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('reviewer-comments')).toHaveCount(0);
  await expectFitsPhone(page);

  // Quem acompanha: "Acompanhar post", só a faixa.
  await page.goto(`/aprovar/${followToken}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Acompanhar post');
  await expect(page).toHaveTitle(`Acompanhar post — ${client.name}`);
  await expect(page.getByTestId('link-access-banner')).toHaveText(M.viewBanner);
  await expect(page.getByRole('button', { name: 'Aprovar', exact: true })).toHaveCount(0);
  await expectFitsPhone(page);
  expect(await postState(post.ulid)).toMatchObject({ status: 'awaiting_client' });

  // O decisor: vê quantos revisores comentaram (e a conversa) e aprova.
  await page.goto(`/aprovar/${decideToken}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Aprovar post');
  await expect(page).toHaveTitle(`Aprovar post — ${client.name}`);
  await expect(page.getByTestId('link-access-banner')).toHaveCount(0);
  await expect(page.getByTestId('reviewer-comments')).toHaveText(
    'Comentários de revisores (1) — leia na conversa abaixo antes de decidir.',
  );
  await expectContrast(page.getByTestId('reviewer-comments'), 'Comentários de revisores');
  await expect(page.getByRole('region', { name: 'Conversa' })).toContainText(
    `Faltou o telefone ${tag}`,
  );
  await expectFitsPhone(page);
  const approve = page.getByRole('button', { name: 'Aprovar', exact: true });
  await waitForHydration(approve);
  await approve.click();
  await expect(page.getByTestId('decision-success')).toHaveText(
    'Aprovado. A equipe já foi avisada.',
  );
  await expect(page.getByTestId('decision-feedback')).toBeFocused();
  expect(await postState(post.ulid)).toMatchObject({
    status: 'approved',
    approvalStatus: 'approved',
  });
});

test('página do post: "Link para cada pessoa" gera o link com o acesso do papel; sem o módulo Aprovações, o motivo no lugar do botão', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const tag = suffix();
  const client = await planningClient(`Links ${tag}`, []);
  await clientUser({ clientId: client.id, role: 'client_admin', name: `Ana ${tag}`, tag });
  const nilo = await clientUser({
    clientId: client.id,
    role: 'client_admin',
    name: `Nilo ${tag}`,
    tag,
  });
  await withDatabase((db) =>
    db.query(`update users set modules = '{conteudo}' where id = $1`, [nilo.id]),
  );
  const rui = await approvalGuest({
    clientId: client.id,
    name: `Rui ${tag}`,
    role: 'reviewer',
    receivesEmail: false,
  });
  const post = await awaitingPost(client.id, tag, `Legenda do post ${tag}`);

  await login(page, await ownerOfTest('a1-links'));
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/posts/${post.ulid}`);
  const people = page.getByTestId('person-links');
  const summary = people.locator('summary');
  await waitForHydration(summary);
  await summary.click();
  const ruiRow = people.getByTestId('person-link').filter({ hasText: rui.name });
  await expect(ruiRow).toContainText('Sem conta · Revisa · Acesso: Só comenta');
  const niloRow = people.getByTestId('person-link').filter({ hasText: nilo.name });
  // O mesmo texto da recusa (409) de "Gerar link" e da reemissão (revisão adversarial, A.6 item 5).
  const noModuleForLink = `${nilo.name} não tem o módulo Aprovações. Libere o módulo em Editar acesso e gere o link de novo.`;
  await expect(niloRow).toContainText(noModuleForLink);
  await expect(niloRow.getByRole('button')).toHaveCount(0);
  await expectContrast(niloRow.getByText(noModuleForLink), 'o motivo sem o módulo');

  const generate = ruiRow.getByRole('button', { name: `Gerar link para ${rui.name}` });
  await generate.click();
  await expect(ruiRow).toContainText(
    `Link de ${rui.name} emitido (só comenta); os links anteriores desta pessoa para este post deixaram de valer. Copie o link abaixo ou mande por WhatsApp.`,
  );
  await expect(ruiRow.getByTestId('issued-link-url')).toHaveValue(/\/aprovar\/[A-Za-z0-9]{64}$/);
  await expectFocusInside(page);
  // A lista de links enviados mostra o acesso de cada um.
  const sent = page.getByTestId('approval-links');
  await sent.locator('summary').click();
  await expect(
    sent.getByTestId('approval-link').filter({ hasText: rui.name }).getByTestId('link-access'),
  ).toHaveText('Acesso: Só comenta');
  await expectFitsPhone(page);

  // O link gerado só revisa.
  const url = new URL(await ruiRow.getByTestId('issued-link-url').inputValue());
  await page.goto(url.pathname);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Revisar post');
  await expect(page.getByRole('button', { name: 'Aprovar', exact: true })).toHaveCount(0);
});
