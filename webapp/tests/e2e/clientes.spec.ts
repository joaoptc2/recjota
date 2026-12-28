import { randomBytes } from 'node:crypto';
import type { Locator, Page, Route, TestInfo } from '@playwright/test';
import { ulid as newUlid } from 'ulid';
import {
  DEMO,
  E2E_USERS,
  expect,
  expectNoServiceWorker,
  isMobile,
  login,
  test,
  waitForHydration,
} from './fixtures';
import {
  agencyMemberOfTest,
  ownerOfTest,
  planningClient,
  suffix,
  withDatabase,
} from './planning-helpers';

/**
 * Fluxos de clientes e usuários (Fase B, passo 1), no celular (390 px) e no
 * desktop. Os dois projetos rodam contra o mesmo banco: nomes e e-mails
 * levam o projeto e a hora para não colidirem.
 */

/** PNG 24×12 verde-azulado (logo de teste, gerado com o sharp). */
const LOGO_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABgAAAAMCAIAAAD3UuoiAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAHElEQVQokWPgL8ujCmIYNYh/NIz4R9NRGc5AAABuKRFwk0kk1gAAAABJRU5ErkJggg==',
  'base64',
);

const GESTOR_EMAIL = 'gestor@agencia.test';

/** Projeto, hora e sufixo aleatório: dois testes no mesmo milissegundo não colidem. */
function unique(testInfo: TestInfo, label: string): string {
  return `${label} ${testInfo.project.name} ${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
}

/** Owner cadastra um cliente pela tela e devolve o ULID da URL. */
async function createClientAsOwner(page: Page, name: string): Promise<string> {
  await page.goto('/painel/clientes');
  await page.getByRole('link', { name: 'Novo cliente' }).click();
  await expect(page).toHaveURL(/\/painel\/clientes\/novo$/);
  await page.getByLabel('Nome do cliente').fill(name);
  await page.getByLabel('Razão social (opcional)').fill(`${name} LTDA`);
  await page.getByLabel('Fuso horário').selectOption('America/Manaus');
  await page.getByRole('textbox', { name: 'Cor do cliente (opcional)' }).fill('#0f766e');
  await page.getByRole('button', { name: 'Cadastrar cliente' }).click();
  await expect(page).toHaveURL(/\/painel\/clientes\/[0-9A-HJKMNP-TV-Z]{26}\?aviso=cliente-criado$/);
  // O aviso que chega pela URL recebe o foco (o botão ficou na página anterior, B-22).
  await expect(page.getByTestId('page-feedback')).toBeFocused();
  const match = /\/painel\/clientes\/([0-9A-HJKMNP-TV-Z]{26})/.exec(page.url());
  if (match?.[1] === undefined) {
    throw new Error(`ULID não encontrado na URL ${page.url()}`);
  }
  return match[1];
}

test('owner cria cliente, edita dados, logo e configuração e convida um usuário do cliente', async ({
  page,
}, testInfo) => {
  // Com apóstrofo: as confirmações (diálogo) funcionam com qualquer nome (CLIENTES-197).
  const name = unique(testInfo, "Padaria D'Ouro");
  const email = `aprovador-${testInfo.project.name}-${Date.now().toString(36)}${randomBytes(2).toString('hex')}@cliente.test`;

  // Owner só deste teste: o limite de 30 convites por hora é por pessoa, e com o owner do seed
  // as repetições (`--repeat-each`) e os outros testes que convidam o esgotavam.
  await login(page, await ownerOfTest('clientes'));
  await expect(page).toHaveURL(/\/painel$/);
  const ulid = await createClientAsOwner(page, name);

  await expect(page.getByText('Cliente cadastrado. Agora configure a aprovação')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name })).toBeAttached();
  await expect(page.getByText(`${name} LTDA`, { exact: true })).toBeVisible();
  const approval = page.getByRole('region', { name: 'Configuração de aprovação' });
  await expect(approval.getByText('America/Manaus')).toBeVisible();
  await expect(approval.getByText('Ainda sem configuração salva')).toBeVisible();
  // Contas do Instagram (Fase C, passo C1): sem conta, o estado vazio diz o próximo passo.
  const accounts = page.getByRole('region', { name: 'Contas conectadas' });
  await expect(accounts.getByText('Nenhuma conta conectada')).toBeVisible();
  await expect(accounts.getByRole('link', { name: 'Conectar Instagram' })).toBeVisible();
  // Arquivos na nuvem (passo C3): sem conexão, o vazio diz o próximo passo.
  const cloud = page.getByRole('region', { name: 'Arquivos na nuvem' });
  await expect(cloud.getByText('Nenhuma nuvem conectada')).toBeVisible();
  await expect(cloud.getByRole('link', { name: 'Conectar Google Drive' })).toBeVisible();
  await expect(cloud.getByRole('link', { name: 'Conectar OneDrive' })).toBeVisible();
  await expect(page.getByText('Ninguém vinculado a este cliente')).toBeVisible();

  // Configuração de aprovação.
  await page.getByRole('link', { name: 'Editar configuração' }).click();
  await expect(page).toHaveURL(new RegExp(`/painel/clientes/${ulid}/editar#aprovacao$`));
  await page
    .getByLabel('Revisão interna antes: a equipe revisa antes de enviar ao cliente')
    .check();
  await page.getByLabel('Prazo de decisão (horas)').fill('0');
  await page.getByRole('button', { name: 'Salvar configuração de aprovação' }).click();
  await expect(
    page.getByText('O prazo de decisão precisa ser de pelo menos 1 hora.'),
  ).toBeVisible();
  // Erro de campo: o foco vai ao campo recusado, que o leitor de tela lê com a
  // mensagem (TELAS-ERRO-DE-CAMPO-SEM-AVISO; sucesso e erro geral seguem no botão).
  await expect(page.getByLabel('Prazo de decisão (horas)')).toBeFocused();
  await expect(page.getByLabel('Prazo de decisão (horas)')).toHaveAccessibleDescription(
    /O prazo de decisão precisa ser de pelo menos 1 hora\./,
  );
  await page.getByLabel('Prazo de decisão (horas)').fill('24');
  await page.getByRole('button', { name: 'Salvar configuração de aprovação' }).click();
  await expect(
    page.getByText('Configuração de aprovação salva. Ela vale para os próximos posts'),
  ).toBeVisible();

  // Dados do cliente.
  await page.getByLabel('Observações (opcional)').fill('Atende de terça a domingo.');
  await page.getByLabel('Situação').selectOption('paused');
  await page.getByRole('button', { name: 'Salvar dados do cliente' }).click();
  await expect(page.getByText('Dados do cliente salvos.')).toBeVisible();
  // Os campos são recriados com o que foi gravado; o botão fica montado e com o foco.
  await expect(page.getByRole('button', { name: 'Salvar dados do cliente' })).toBeFocused();

  // Foto grande (≈ 9 MB, acima até do teto de 3 MB do proxy): o erro aparece no
  // campo, sem página de erro 500 (CLIENTES-186).
  const bigPhoto = { name: 'foto.png', mimeType: 'image/png', buffer: Buffer.alloc(9_737_426) };
  const tooLarge = 'A logo pode ter no máximo 2 MB. Reduza a imagem e envie de novo.';
  await page.getByLabel('Arquivo da logo').setInputFiles(bigPhoto);
  await page.getByRole('button', { name: 'Enviar logo' }).click();
  await expect(page.getByText(tooLarge)).toBeVisible();
  await expect(page.getByText('Algo deu errado')).toHaveCount(0);
  // E o servidor recusa o mesmo arquivo enviado direto (sem a conferência do navegador): 413.
  const direct = await page.request.post(`/api/clientes/${ulid}/logo`, {
    headers: { Origin: new URL(page.url()).origin, Accept: 'application/json' },
    multipart: { logo: bigPhoto },
  });
  expect(direct.status()).toBe(413);
  expect(await direct.json()).toMatchObject({ ok: false, errors: { logo: [tooLarge] } });

  // Logo: o servidor confere o tipo e grava em WebP; a imagem vem da rota com a policy.
  await page.getByLabel('Arquivo da logo').setInputFiles({
    name: 'logo.png',
    mimeType: 'image/png',
    buffer: LOGO_PNG,
  });
  await page.getByRole('button', { name: 'Enviar logo' }).click();
  await expect(page.getByText('Logo salva.')).toBeVisible();
  const logo = page.getByRole('img', { name: `Logo de ${name}` });
  await expect(logo).toBeVisible();
  await expect
    .poll(() => logo.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await expect(page.getByText(tooLarge)).toHaveCount(0);

  // Remover a logo pede confirmação num diálogo, com o nome (e o apóstrofo) intacto.
  await page.getByRole('button', { name: 'Remover logo' }).click();
  const removeLogo = page.getByRole('dialog');
  await expect(removeLogo).toContainText(
    `Remover a logo de ${name}? O portal volta a mostrar a inicial.`,
  );
  await removeLogo.getByRole('button', { name: 'Remover logo' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(
    'Logo removida. O portal volta a mostrar a inicial do cliente.',
  );
  await expect(page.getByRole('img', { name: `Logo de ${name}` })).toHaveCount(0);

  // De volta ao cliente: a configuração e os dados novos aparecem.
  await page.getByRole('link', { name }).first().click();
  await expect(page).toHaveURL(new RegExp(`/painel/clientes/${ulid}$`));
  await expect(approval.getByText('24 h')).toBeVisible();
  await expect(page.getByText('Atende de terça a domingo.')).toBeVisible();
  await expect(page.getByText('Pausado').first()).toBeVisible();

  // Convite de um aprovador do cliente.
  const invite = page.getByTestId('client-invite-form');
  await invite.getByLabel('Nome (opcional)').fill('Marina Aprovadora');
  await invite.getByLabel('E-mail').fill(email.toUpperCase());
  await expect(invite.getByLabel('Papel')).toHaveValue('client_admin');
  await invite.getByLabel('Papel').selectOption('client_viewer');
  await invite.getByRole('button', { name: 'Enviar convite' }).click();
  await expect(
    page.getByText(`Convite enviado para ${email}. O link vale por 7 dias.`),
  ).toBeVisible();
  const pending = page.getByRole('listitem').filter({ hasText: email });
  await expect(pending).toContainText('Visualizador do cliente');
  // Nome e e-mail limpos; o papel escolhido continua (AUTH-041).
  await expect(invite.getByLabel('E-mail')).toHaveValue('');
  await expect(invite.getByLabel('Nome (opcional)')).toHaveValue('');
  await expect(invite.getByLabel('Papel')).toHaveValue('client_viewer');
  // Os campos são recriados limpos, mas o botão continua montado e com o foco de quem enviou
  // (o formulário inteiro recriado o largava no <body>).
  await expect(invite.getByRole('button', { name: 'Enviar convite' })).toBeFocused();

  // Cancelar pede confirmação e mostra o retorno no topo.
  await pending.getByRole('button', { name: 'Cancelar' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancelar convite' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(
    `Convite de ${email} cancelado. O link deixou de funcionar.`,
  );
  await expect(page.getByRole('listitem').filter({ hasText: email })).toHaveCount(0);
  // A linha saiu com o botão que abriu a confirmação: o foco vai para o retorno no topo, não
  // para o <body> (ARQUITETURA §15, "Foco em controle que fica indisponível").
  await expect(page.getByTestId('page-feedback')).toBeFocused();

  // Dar acesso a alguém da equipe e remover, com a confirmação no diálogo.
  await page
    .getByLabel('Pessoa da equipe')
    .selectOption({ label: `${DEMO.criador.name} · Criador de conteúdo · ${DEMO.criador.email}` });
  await page.getByRole('button', { name: 'Dar acesso' }).click();
  await expect(page.getByText(`${DEMO.criador.name} agora tem acesso a ${name}.`)).toBeVisible();
  const carla = page.getByRole('listitem').filter({ hasText: DEMO.criador.email });
  await carla.getByRole('button', { name: 'Remover acesso' }).click();
  const unlink = page.getByRole('dialog');
  await expect(unlink).toContainText(
    `Remover o acesso de ${DEMO.criador.name} a ${name}? A pessoa deixa de ver este cliente na próxima página que abrir.`,
  );
  await unlink.getByRole('button', { name: 'Remover acesso' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(
    `${DEMO.criador.name} não tem mais acesso a ${name}.`,
  );
  await expect(page.getByRole('listitem').filter({ hasText: DEMO.criador.email })).toHaveCount(0);
  await expect(page.getByTestId('page-feedback')).toBeFocused();

  // Na lista, o cliente novo aparece com a situação e o fuso.
  await page.goto('/painel/clientes');
  await expect(page.getByText(name).filter({ visible: true }).first()).toBeVisible();
});

test('título da aba no 403 e no 404: cliente, editar cliente e evento (nunca o título do not-found no 403)', async ({
  page,
}) => {
  const tag = suffix();
  const own = await planningClient(`Título próprio ${tag}`, [
    { email: GESTOR_EMAIL, role: 'gestor' },
  ]);
  const foreign = await planningClient(`Título alheio ${tag}`, []);
  const [ownEvent, foreignEvent] = await withDatabase(async (db) => {
    const ids: string[] = [];
    for (const [clientId, title] of [
      [own.id, `Pauta ${tag}`],
      [foreign.id, `Evento alheio ${tag}`],
    ] as const) {
      const ulid = newUlid();
      await db.query(
        `insert into calendar_events (ulid, client_id, title, type, starts_at)
         values ($1, $2, $3, 'meeting', '2031-03-10T17:00:00Z')`,
        [ulid, clientId, title],
      );
      ids.push(ulid);
    }
    return ids;
  });
  const missing = newUlid();

  await login(page, GESTOR_EMAIL);
  await expect(page).toHaveURL(/\/painel$/);
  const cases: Array<[string, number, string]> = [
    [`/painel/clientes/${own.ulid}`, 200, own.name],
    [`/painel/clientes/${foreign.ulid}`, 403, 'Você não tem acesso a isto'],
    [`/painel/clientes/${missing}`, 404, 'Página não encontrada'],
    [`/painel/clientes/${own.ulid}/editar`, 200, `Editar ${own.name}`],
    [`/painel/clientes/${foreign.ulid}/editar`, 403, 'Você não tem acesso a isto'],
    [`/painel/clientes/${missing}/editar`, 404, 'Página não encontrada'],
    [`/painel/calendario/eventos/${ownEvent}`, 200, `Pauta ${tag}`],
    [`/painel/calendario/eventos/${foreignEvent}`, 403, 'Você não tem acesso a isto'],
    [`/painel/calendario/eventos/${missing}`, 404, 'Página não encontrada'],
  ];
  for (const [path, status, title] of cases) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(status);
    await expect(page, path).toHaveTitle(`${title} — Agência Demo`);
  }
  await expect(page.getByText(`Evento alheio ${tag}`)).toHaveCount(0);
});

/**
 * B-26: as páginas que tinham `metadata` fixo e negam pela própria página
 * (post, editar post, editar campanha, o `?cliente=` alheio, as áreas que o
 * papel não abre) mandavam o título certo no HTML, mas o título fixo da
 * página chegava no payload do React e trocava a aba depois da hidratação
 * ("Post — Agência Demo" no 403). O `toHaveTitle` espera o título final.
 */
test('título da aba no 403 e no 404 das páginas com leitura própria: post, editar post e campanha, ?cliente= alheio, áreas do papel (B-26)', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const tag = suffix();
  const own = await planningClient(`Título B26 próprio ${tag}`, [
    { email: GESTOR_EMAIL, role: 'gestor' },
  ]);
  const foreign = await planningClient(`Título B26 alheio ${tag}`, []);
  const [ownPost, foreignPost, ownCampaign, foreignCampaign] = await withDatabase(async (db) => {
    const ulids: string[] = [];
    for (const clientId of [own.id, foreign.id]) {
      const ulid = newUlid();
      await db.query(
        `insert into posts (ulid, client_id, type, caption, status, approval_status, current_version)
         values ($1, $2, 'feed_image', $3, 'draft', 'pending', 1)`,
        [ulid, clientId, `Post B26 ${tag}`],
      );
      ulids.push(ulid);
    }
    for (const clientId of [own.id, foreign.id]) {
      const ulid = newUlid();
      await db.query(
        `insert into campaigns (ulid, client_id, name, color) values ($1, $2, $3, '#6366F1')`,
        [ulid, clientId, `Campanha B26 ${tag}`],
      );
      ulids.push(ulid);
    }
    return ulids;
  });
  const missing = newUlid();
  const denied = 'Você não tem acesso a isto';
  const absent = 'Página não encontrada';

  await login(page, GESTOR_EMAIL);
  await expect(page).toHaveURL(/\/painel$/);
  const withClient = (path: string, ulid: string) => `${path}?cliente=${ulid}`;
  const cases: Array<[string, number, string]> = [
    [`/painel/posts/${ownPost}`, 200, 'Post'],
    [`/painel/posts/${foreignPost}`, 403, denied],
    [`/painel/posts/${missing}`, 404, absent],
    [`/painel/posts/${ownPost}/editar`, 200, 'Editar post'],
    [`/painel/posts/${foreignPost}/editar`, 403, denied],
    [`/painel/posts/${missing}/editar`, 404, absent],
    [`/painel/campanhas/${ownCampaign}/editar`, 200, 'Editar campanha'],
    [`/painel/campanhas/${foreignCampaign}/editar`, 403, denied],
    [`/painel/campanhas/${missing}/editar`, 404, absent],
    [withClient('/painel/posts/novo', own.ulid), 200, 'Novo post'],
    [withClient('/painel/posts/novo', missing), 404, absent],
    [withClient('/painel/biblioteca', own.ulid), 200, 'Biblioteca'],
    [withClient('/painel/tarefas', missing), 404, absent],
    // A gestora não cadastra cliente nem abre Configurações (papel).
    ['/painel/clientes/novo', 403, denied],
    ['/painel/configuracoes', 403, denied],
  ];
  for (const path of [
    '/painel/posts/novo',
    '/painel/biblioteca',
    '/painel/tarefas',
    '/painel/calendario',
    '/painel/aprovacoes',
    '/painel/campanhas',
    '/painel/campanhas/nova',
    '/painel/briefings',
    '/painel/briefings/novo',
    '/painel/calendario/eventos/novo',
  ]) {
    cases.push([withClient(path, foreign.ulid), 403, denied]);
  }
  for (const [path, status, title] of cases) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(status);
    // Suave: a falha lista todas as páginas com o título errado de uma vez.
    await expect.soft(page, path).toHaveTitle(`${title} — Agência Demo`);
  }
  await expect(page.getByText(foreign.name)).toHaveCount(0);

  // A criadora sem cliente: as áreas que dependem de um cliente vinculado negam.
  await page.context().clearCookies();
  await login(page, E2E_USERS.noClient.email);
  await expect(page).toHaveURL(/\/painel$/);
  for (const path of ['/painel/integracoes', '/painel/configuracoes', `/painel/posts/${ownPost}`]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(403);
    await expect.soft(page, path).toHaveTitle(`${denied} — Agência Demo`);
  }
});

test('gestor não vê cliente de que não participa e recebe 403 pelo endereço direto', async ({
  page,
}, testInfo) => {
  const name = unique(testInfo, 'Sigiloso');
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  const ulid = await createClientAsOwner(page, name);

  await page.context().clearCookies();
  await login(page, GESTOR_EMAIL);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/clientes');
  await expect(page.getByText('Acme Café').filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(name)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Novo cliente' })).toHaveCount(0);

  for (const path of [`/painel/clientes/${ulid}`, `/painel/clientes/${ulid}/editar`]) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(403);
    await expect(page.getByRole('heading', { name: 'Você não tem acesso a isto' })).toBeVisible();
    await expect(page.getByText(name)).toHaveCount(0);
  }
  // Cadastro de cliente é só de owner/admin.
  expect((await page.goto('/painel/clientes/novo'))?.status()).toBe(403);
  // Logo de cliente alheio: 403 também na rota da imagem.
  expect((await page.request.get(`/api/clientes/${ulid}/logo`)).status()).toBe(403);
});

test('client_admin que abre /painel/clientes volta para o portal', async ({ page }) => {
  await login(page, DEMO.acmeAdmin.email);
  await expect(page).toHaveURL(/\/portal$/);
  await page.goto('/painel/clientes');
  await expect(page).toHaveURL(/\/portal$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Seu painel' })).toBeVisible();
});

test('Configurações: owner vê equipe e convites; cor inválida mostra o erro sem salvar', async ({
  page,
}) => {
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/configuracoes');
  for (const section of [
    'Saúde do sistema',
    'Dados e branding da agência',
    'Usuários da agência',
    'Convites pendentes',
  ]) {
    await expect(page.getByRole('heading', { name: section })).toBeVisible();
  }
  const me = page.getByTestId('agency-user').filter({ hasText: DEMO.owner.email });
  await expect(me).toContainText('(você)');
  await expect(me.getByRole('button', { name: 'Desativar' })).toHaveCount(0);
  const gestor = page.getByTestId('agency-user').filter({ hasText: GESTOR_EMAIL });
  await expect(gestor).toContainText('Gestor de contas');
  await expect(gestor.getByRole('button', { name: 'Desativar' })).toBeVisible();

  // Um e-mail de suporte válido (o do .env do e2e vem vazio): só a cor é recusada.
  await page.getByLabel('E-mail de suporte').fill('suporte@agencia-demo.test');
  await page.getByRole('textbox', { name: 'Cor primária' }).fill('roxo');
  await page.getByRole('button', { name: 'Salvar dados da agência' }).click();
  await expect(
    page.getByText('A cor precisa estar no formato #RRGGBB, por exemplo #0A0A0A.'),
  ).toBeVisible();
  // O foco vai ao campo recusado, lido com a mensagem (TELAS-ERRO-DE-CAMPO-SEM-AVISO).
  await expect(page.getByRole('textbox', { name: 'Cor primária' })).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'Cor primária' })).toHaveAccessibleDescription(
    /A cor precisa estar no formato #RRGGBB/,
  );
  // Nada mudou: o nome da agência continua o do .env do e2e.
  await page.reload();
  await expect(page.getByLabel('Nome da agência')).toHaveValue('Agência Demo');
});

test('owner troca o papel de uma pessoa do cliente e o retorno aparece no topo', async ({
  page,
}) => {
  // Cliente e pessoa só deste teste (sufixo aleatório): as repetições em paralelo e os dois
  // projetos não disputam o mesmo registro (lição 1; antes era a Júlia do seed, só no desktop).
  const tag = suffix();
  const client = await planningClient(`Papel ${tag}`, []);
  const person = { name: `Júlia ${tag}`, email: `leitora-${tag}@cliente-e2e.test` };
  await withDatabase(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into users (ulid, name, email, email_verified_at, password, type, role, timezone,
         locale, is_active)
       select $1, $2, $3, now(), password, 'client', 'client_viewer', 'America/Sao_Paulo',
         'pt_BR', true
         from users where email = $4
       returning id`,
      [newUlid(), person.name, person.email, DEMO.owner.email],
    );
    await db.query(
      `insert into client_user (client_id, user_id, role) values ($1, $2, 'client_viewer')`,
      [client.id, Number(rows[0]?.id)],
    );
  });
  await login(page, await ownerOfTest('papel'));
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/clientes/${client.ulid}`);
  const julia = page.getByRole('listitem').filter({ hasText: person.email });
  await expect(julia).toContainText('Visualizador do cliente');

  await waitForHydration(julia.getByRole('button', { name: 'Mudar papel' }));
  await julia.getByLabel(`Papel de ${person.name}`).selectOption('client_admin');
  // Pelo teclado: o botão continua montado e focado quando o papel muda (só a lista é recriada).
  const change = julia.getByRole('button', { name: /^(Mudar papel|Salvando…)$/ });
  await change.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('page-success')).toHaveText(
    `${person.name} agora é Aprovador do cliente.`,
  );
  await expect(julia).toContainText('Aprovador do cliente');
  await expect(julia.getByLabel(`Papel de ${person.name}`)).toHaveValue('client_admin');
  await expect(change).toHaveText('Mudar papel');
  await expect(change).toBeFocused();

  await julia.getByLabel(`Papel de ${person.name}`).selectOption('client_viewer');
  await julia.getByRole('button', { name: 'Mudar papel' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(
    `${person.name} agora é Visualizador do cliente. Os links de aprovação enviados a essa pessoa deixaram de valer.`,
  );
});

/** O foco nunca cai no `<body>` depois de uma ação da lista (lição 8). */
async function expectFocusKept(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.activeElement !== null && document.activeElement !== document.body,
      ),
    )
    .toBe(true);
}

async function isActiveInDatabase(email: string): Promise<boolean | null> {
  return withDatabase(async (db) => {
    const { rows } = await db.query<{ is_active: boolean }>(
      'select is_active from users where email = $1',
      [email],
    );
    return rows[0]?.is_active ?? null;
  });
}

test('Configurações: desativar pede confirmação, reativar não; retornos no alerta do topo (AUTH-122, AUTH-123, TELAS-083)', async ({
  page,
}) => {
  // Alvo e dona só deste teste: as repetições em paralelo não mexem no mesmo registro (lição 1).
  const target = await agencyMemberOfTest('toggle');
  await login(page, await ownerOfTest('toggle'));
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/configuracoes');
  const row = page.getByTestId('agency-user').filter({ hasText: target.email });
  await expect(row).toContainText('Ativo');

  // O diálogo de confirmação é do React: clicar antes de hidratar não abre nada.
  await waitForHydration(row.getByRole('button', { name: 'Desativar' }));
  await row.getByRole('button', { name: 'Desativar' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(
    `Desativar ${target.name}? A pessoa perde o acesso imediatamente.`,
  );
  await dialog.getByRole('button', { name: 'Desativar' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(
    `${target.name} desativado(a). Ele(a) não consegue mais entrar; nada foi apagado.`,
  );
  await expect(row).toContainText('Desativado');
  await expectFocusKept(page);

  // Reativar não pede confirmação.
  await row.getByRole('button', { name: 'Ativar' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('page-success')).toHaveText(`${target.name} reativado(a).`);
  await expect(row.getByRole('button', { name: 'Desativar' })).toBeVisible();
  await expectFocusKept(page);
  expect(await isActiveInDatabase(target.email)).toBe(true);
});

test('Configurações com a página desatualizada: "Desativar" num usuário que outra aba já desativou não o reativa; a mensagem diz o estado atual e a tela se atualiza (revisão E4)', async ({
  page,
}) => {
  const target = await agencyMemberOfTest('aba-velha');
  await login(page, await ownerOfTest('aba-velha'));
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/configuracoes');
  // A outra aba (mesma sessão) abre a lista com a pessoa ainda ativa.
  const other = await page.context().newPage();
  await other.goto('/painel/configuracoes');
  const staleRow = page.getByTestId('agency-user').filter({ hasText: target.email });
  const otherRow = other.getByTestId('agency-user').filter({ hasText: target.email });
  await expect(staleRow).toContainText('Ativo');
  await expect(otherRow).toContainText('Ativo');

  // Na outra aba, alguém desativa.
  await waitForHydration(otherRow.getByRole('button', { name: 'Desativar' }));
  await otherRow.getByRole('button', { name: 'Desativar' }).click();
  await other.getByRole('dialog').getByRole('button', { name: 'Desativar' }).click();
  await expect(other.getByTestId('page-success')).toHaveText(
    `${target.name} desativado(a). Ele(a) não consegue mais entrar; nada foi apagado.`,
  );
  await other.close();

  // A primeira aba, sem recarregar, ainda mostra "Ativo" e o botão "Desativar".
  await expect(staleRow).toContainText('Ativo');
  await waitForHydration(staleRow.getByRole('button', { name: 'Desativar' }));
  await staleRow.getByRole('button', { name: 'Desativar' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Desativar' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(
    `${target.name} já estava desativado(a). Nada mudou.`,
  );
  // A tela passa ao estado real; a pessoa continua desativada.
  await expect(staleRow).toContainText('Desativado');
  await expect(staleRow.getByRole('button', { name: 'Ativar' })).toBeVisible();
  await expectFocusKept(page);
  expect(await isActiveInDatabase(target.email)).toBe(false);
});

test('Configurações: admin que tenta desativar o proprietário recebe o erro no alerta vermelho do topo (AUTH-121, AUTH-329)', async ({
  page,
}) => {
  await login(page, E2E_USERS.admin.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/configuracoes');
  const owner = page.getByTestId('agency-user').filter({ hasText: DEMO.owner.email });
  // O botão aparece pela policy (update); a regra de owner recusa ao confirmar.
  await waitForHydration(owner.getByRole('button', { name: 'Desativar' }));
  await owner.getByRole('button', { name: 'Desativar' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Desativar' }).click();
  await expect(page.getByTestId('page-error')).toHaveText(
    'Só o proprietário da agência pode desativar outro proprietário.',
  );
  await expect(owner).toContainText('Ativo');
  await expect(owner).not.toContainText('Desativado');
});

/**
 * O aviso do topo inteiro na área visível, entre o cabeçalho fixo (celular) e a barra inferior
 * (revisão E5, CONFIG-AVISO-FORA-DA-TELA-390). Mede dois quadros depois de o diálogo fechar: o
 * `focus()` com que o Radix devolvia o foco ao botão rolava a página de volta até ele logo depois.
 */
async function expectFeedbackOnScreen(page: Page, testId: 'page-success' | 'page-error') {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const alert = page.getByTestId(testId);
  await expect(alert).toBeInViewport({ ratio: 1 });
  const box = await alert.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const header = document.querySelector('header');
    const sticky = header !== null && getComputedStyle(header).position === 'sticky';
    const nav = document.querySelector('[data-testid="bottom-nav"]')?.getBoundingClientRect();
    return {
      top: rect.top,
      bottom: rect.bottom,
      limitTop: sticky ? (header?.getBoundingClientRect().bottom ?? 0) : 0,
      limitBottom: nav !== undefined && nav.height > 0 ? nav.top : window.innerHeight,
    };
  });
  expect(box.top, 'atrás do cabeçalho').toBeGreaterThanOrEqual(box.limitTop - 0.5);
  expect(box.bottom, 'atrás da barra inferior').toBeLessThanOrEqual(box.limitBottom + 0.5);
}

/** Leva o botão à tela e confere o cenário: o topo da página (onde o aviso aparece) ficou fora. */
async function scrollFarFromFeedback(page: Page, button: Locator) {
  await waitForHydration(button);
  await button.scrollIntoViewIfNeeded();
  const feedbackBottom = await page
    .getByTestId('page-feedback')
    .evaluate((element) => element.getBoundingClientRect().bottom);
  expect(feedbackBottom, 'a linha precisa estar longe do aviso do topo').toBeLessThan(0);
}

test('Configurações com a pessoa no fim da lista: depois de confirmar "Desativar" no diálogo, o aviso do topo fica na área visível, fora do cabeçalho fixo e da barra inferior, com o foco nele — o neutro "já estava desativado(a)" e o normal (revisão E5, CONFIG-AVISO-FORA-DA-TELA-390)', async ({
  page,
}) => {
  // Alvos só deste teste, com nome que fica no fim da lista (em ordem de nome).
  const stale = await agencyMemberOfTest('fim-neutro', { lastInList: true });
  const normal = await agencyMemberOfTest('fim', { lastInList: true });
  await login(page, await ownerOfTest('aviso-fim'));
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/configuracoes');

  for (const [target, message] of [
    [stale, `${stale.name} já estava desativado(a). Nada mudou.`],
    [normal, `${normal.name} desativado(a). Ele(a) não consegue mais entrar; nada foi apagado.`],
  ] as const) {
    const row = page.getByTestId('agency-user').filter({ hasText: target.email });
    await expect(row).toContainText('Ativo');
    if (target === stale) {
      // Outra pessoa a desativou depois que a página abriu: a tela ainda mostra "Desativar".
      await withDatabase((db) =>
        db.query('update users set is_active = false where email = $1', [stale.email]),
      );
    }
    const button = row.getByRole('button', { name: 'Desativar' });
    await scrollFarFromFeedback(page, button);
    await button.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Desativar' }).click();
    await expect(page.getByTestId('page-success')).toHaveText(message);
    // A linha relida troca o botão que abriu o diálogo por "Ativar": o foco vai ao aviso.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Ativar' })).toBeVisible();
    await expect(page.getByTestId('page-feedback')).toBeFocused();
    await expectFeedbackOnScreen(page, 'page-success');
    await expect(page.getByTestId('page-feedback')).toBeFocused();
  }
  expect(await isActiveInDatabase(stale.email)).toBe(false);
  expect(await isActiveInDatabase(normal.email)).toBe(false);
});

test('Configurações, recusa com o botão que continua na página, fora da área visível: o admin que tenta desativar um proprietário no fim da lista vê o erro do topo na área visível, e o foco volta ao botão que escolheu, sem a página rolar de volta (revisão E5, CONFIG-AVISO-FORA-DA-TELA-390)', async ({
  page,
}) => {
  const owner = await agencyMemberOfTest('dono-fim', { lastInList: true, role: 'owner' });
  await login(page, E2E_USERS.admin.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/configuracoes');
  const row = page.getByTestId('agency-user').filter({ hasText: owner.email });
  const button = row.getByRole('button', { name: 'Desativar' });
  await scrollFarFromFeedback(page, button);
  await button.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Desativar' }).click();
  await expect(page.getByTestId('page-error')).toHaveText(
    'Só o proprietário da agência pode desativar outro proprietário.',
  );
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(button).toBeFocused();
  await expectFeedbackOnScreen(page, 'page-error');
  // O botão continua na página, fora da área visível: a página não rolou de volta até ele (a
  // regressão que o CONFIG-AVISO-FORA-DA-TELA-390 corrigiu tirava o aviso da tela).
  await expect(button).not.toBeInViewport();
  await expect(button).toBeFocused();
  expect(await isActiveInDatabase(owner.email)).toBe(true);
});

test('página do cliente, convite no fim da página: depois de confirmar "Cancelar convite" no diálogo, o aviso do topo fica na área visível, fora das barras fixas, com o foco nele (revisão E5, CONFIG-AVISO-FORA-DA-TELA-390)', async ({
  page,
}) => {
  const client = await planningClient(`Cliente Aviso ${suffix()}`);
  const email = `convite-fim-${suffix()}@cliente-e2e.test`;
  await withDatabase((db) =>
    db.query(
      `insert into invitations (ulid, token, email, name, type, role, client_id, expires_at)
       values ($1, $2, $3, 'Convidada do fim', 'client', 'client_viewer', $4,
               now() + interval '7 days')`,
      [newUlid(), randomBytes(32).toString('hex'), email, client.id],
    ),
  );
  await login(page, await ownerOfTest('aviso-convite'));
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto(`/painel/clientes/${client.ulid}`);
  const pending = page.getByRole('listitem').filter({ hasText: email });
  const cancel = pending.getByRole('button', { name: 'Cancelar' });
  await scrollFarFromFeedback(page, cancel);
  await cancel.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancelar convite' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(
    `Convite de ${email} cancelado. O link deixou de funcionar.`,
  );
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(pending).toHaveCount(0);
  await expect(page.getByTestId('page-feedback')).toBeFocused();
  await expectFeedbackOnScreen(page, 'page-success');
  await expect(page.getByTestId('page-feedback')).toBeFocused();
});

test('texto além do limite: o campo para no maxLength e um corpo acima de 1 MB não vira a página de erro 500', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const tooLarge =
    'O formulário ficou grande demais para enviar (o limite é de 1 MB): algum campo tem texto demais. Resuma o texto e tente de novo.';
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  const ulid = await createClientAsOwner(page, unique(testInfo, 'Limites'));
  await page.goto(`/painel/clientes/${ulid}/editar`);

  // Colar mais que o limite do schema: o navegador para nos 10.000 caracteres.
  for (const label of ['Observações (opcional)', 'Diretrizes da marca (opcional)']) {
    const field = page.getByLabel(label);
    await expect(field).toHaveAttribute('maxlength', '10000');
    await field.fill('a'.repeat(10_050));
    await expect
      .poll(() => field.evaluate((el: HTMLTextAreaElement) => el.value.length))
      .toBe(10_000);
  }
  await page.getByRole('button', { name: 'Salvar dados do cliente' }).click();
  await expect(page.getByText('Dados do cliente salvos.')).toBeVisible();
  // Os campos são recriados com o que foi gravado; o botão fica montado e com o foco.
  await expect(page.getByRole('button', { name: 'Salvar dados do cliente' })).toBeFocused();

  // Sem o maxLength (página alterada, extensão do navegador): 1,1 MB num campo. O Next
  // recusaria o corpo antes do caso de uso (413) e a tela iria para o "Erro 500"; o
  // formulário barra o envio e diz o que fazer.
  const forms = [
    ['Observações (opcional)', 'Salvar dados do cliente'],
    ['Diretrizes da marca (opcional)', 'Salvar configuração de aprovação'],
  ] as const;
  for (const [index, [label, button]] of forms.entries()) {
    const field = page.getByLabel(label);
    // A conferência roda no onSubmit do React: sem hidratar, o envio nativo sairia.
    await waitForHydration(field);
    await field.evaluate((el: HTMLTextAreaElement) => {
      el.removeAttribute('maxlength');
      el.value = 'b'.repeat(1_100_000);
    });
    await page.getByRole('button', { name: button }).click();
    // Cada formulário mostra o aviso no próprio alerta (o do anterior continua na tela).
    await expect(page.getByText(tooLarge)).toHaveCount(index + 1);
    await expect(page.getByText(tooLarge).nth(index)).toBeVisible();
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/painel/clientes/${ulid}/editar(#.*)?$`));
  }
});

/** A página não rola de lado (regra mobile-first: nada passa da largura da janela). */
async function expectNoHorizontalScroll(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    )
    .toBe(0);
}

/** O conteúdo não passa da largura do próprio elemento (texto vazando ou cortado no cartão). */
async function expectFits(locator: Locator): Promise<void> {
  await expect.poll(() => locator.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
}

test('nomes, e-mails e endereços longos sem espaço não alargam as telas de clientes e Configurações', async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  const tag = `${testInfo.project.name}_${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
  // "Zz" no começo: fica depois dos clientes que os outros testes abrem primeiro.
  const name = `Zz_Cliente_${tag}_`.padEnd(120, 'n');
  const inviteName = `Convidado_${tag}_`.padEnd(200, 'c');
  const inviteEmail = `aprovador.${tag}@cliente-com-um-dominio-bem-comprido-para-teste.test`;
  const notesUrl =
    'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789?usp=sharing';
  const guidelinesUrl =
    'https://www.exemplo-de-marca.com.br/manual-da-marca/versao-final-aprovada-2026.pdf';
  const person = E2E_USERS.longNames;

  // Owner só deste teste (o limite de convites por hora é por pessoa).
  await login(page, await ownerOfTest('clientes'));
  await expect(page).toHaveURL(/\/painel$/);
  const ulid = await createClientAsOwner(page, name);
  await expectNoHorizontalScroll(page);

  // Edição: o "← <cliente>" (BackLink) leva o nome longo.
  await page.goto(`/painel/clientes/${ulid}/editar`);
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByLabel('Observações (opcional)').fill(`Drive: ${notesUrl}`);
  await page.getByRole('button', { name: 'Salvar dados do cliente' }).click();
  await expect(page.getByText('Dados do cliente salvos.')).toBeVisible();
  // Os campos são recriados com o que foi gravado; o botão fica montado e com o foco.
  await expect(page.getByRole('button', { name: 'Salvar dados do cliente' })).toBeFocused();
  await page.getByLabel('Diretrizes da marca (opcional)').fill(`Manual: ${guidelinesUrl}`);
  await page.getByRole('button', { name: 'Salvar configuração de aprovação' }).click();
  await expect(page.getByText('Configuração de aprovação salva.')).toBeVisible();
  await expectNoHorizontalScroll(page);

  // Detalhe: observações e diretrizes com endereço longo, convite com nome e e-mail longos e
  // pessoa da equipe de nome longo no seletor e na lista de quem tem acesso.
  await page.goto(`/painel/clientes/${ulid}`);
  await expect(page.getByText(`Drive: ${notesUrl}`)).toBeVisible();
  await expect(page.getByText(`Manual: ${guidelinesUrl}`)).toBeVisible();
  await expectNoHorizontalScroll(page);

  const invite = page.getByTestId('client-invite-form');
  await invite.getByLabel('Nome (opcional)').fill(inviteName);
  await invite.getByLabel('E-mail').fill(inviteEmail);
  await invite.getByRole('button', { name: 'Enviar convite' }).click();
  await expect(
    page.getByText(`Convite enviado para ${inviteEmail}. O link vale por 7 dias.`),
  ).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: inviteEmail })).toBeVisible();
  await expectNoHorizontalScroll(page);

  await page.getByLabel('Pessoa da equipe').selectOption({
    label: `${person.name} · Criador de conteúdo · ${person.email}`,
  });
  await page.getByRole('button', { name: 'Dar acesso' }).click();
  await expect(page.getByText(`${person.name} agora tem acesso a ${name}.`)).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: person.email })).toBeVisible();
  await expectNoHorizontalScroll(page);
  for (const section of await page.locator('main section').all()) {
    await expectFits(section);
  }

  // Lista de clientes: cartão no celular; no desktop a tabela cabe no cartão (overflow-hidden),
  // sem cortar as colunas da direita.
  await page.goto('/painel/clientes');
  await expect(page.getByRole('link', { name }).filter({ visible: true })).toBeVisible();
  await expectNoHorizontalScroll(page);
  if (!isMobile(page)) {
    await expectFits(page.locator('main .card').filter({ has: page.locator('table') }));
  }

  // Configurações: o convite (com o nome do cliente) e a pessoa da equipe com e-mail longo.
  await page.goto('/painel/configuracoes');
  await expect(
    page.getByTestId('pending-invitation').filter({ hasText: inviteEmail }),
  ).toContainText(name);
  await expect(page.getByTestId('agency-user').filter({ hasText: person.email })).toBeVisible();
  await expectNoHorizontalScroll(page);
  for (const section of await page.locator('main section').all()) {
    await expectFits(section);
  }

  // A própria pessoa de nome longo: o nome na barra lateral (desktop) e no menu (celular).
  await page.context().clearCookies();
  await login(page, person.email);
  await expect(page).toHaveURL(/\/painel$/);
  await expectNoHorizontalScroll(page);
  if (isMobile(page)) {
    const menu = page.getByRole('button', { name: 'Abrir menu' });
    await waitForHydration(menu);
    await menu.click();
    const drawer = page.getByRole('dialog');
    await expect(drawer.getByText(person.name)).toBeVisible();
    await expectFits(drawer);
  } else {
    await expect(page.getByTestId('user-name')).toHaveText(person.name);
    await expectFits(page.locator('aside'));
  }
  await expectNoHorizontalScroll(page);
});

/** Server Action que não chega ao servidor (a rede caiu no meio). */
const offline = (route: Route) =>
  route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue();

test.describe('cadastro e convite sem conexão', () => {
  // Sem o service worker: o `page.route` que derruba a Server Action não pode ser contornado por
  // ele; o teste confere com `expectNoServiceWorker`.
  test.use({ serviceWorkers: 'block' });

  test('sem conexão: "Cadastrar cliente" e "Enviar convite" guardam o que foi preenchido, dizem o que aconteceu e o foco fica no aviso; o aviso do cliente cadastrado recebe o foco (B-19, B-22)', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const name = unique(testInfo, 'Cliente sem rede');
    const email = `sem-rede-${testInfo.project.name}-${Date.now().toString(36)}${randomBytes(2).toString('hex')}@cliente.test`;

    // Owner só deste teste (o limite de convites por hora é por pessoa).
    await login(page, await ownerOfTest('clientes'));
    await expect(page).toHaveURL(/\/painel$/);
    await page.goto('/painel/clientes/novo');
    const nameField = page.getByLabel('Nome do cliente');
    await waitForHydration(nameField);
    await nameField.fill(name);
    await page.getByLabel('Razão social (opcional)').fill(`${name} LTDA`);
    await page.getByLabel('Fuso horário').selectOption('America/Manaus');
    await page.getByLabel('Observações (opcional)').fill('Texto digitado sem rede.');

    await expectNoServiceWorker(page);
    await page.route((url) => url.pathname === '/painel/clientes/novo', offline);
    const submit = page.getByRole('button', { name: 'Cadastrar cliente' });
    await submit.click();
    const lost = page.getByTestId('action-connection-lost');
    await expect(lost).toContainText(
      'Sem conexão com o servidor: não deu para confirmar se o cadastro foi feito. O que você preencheu continua aqui.',
    );
    await expect(lost).toBeFocused();
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    // O formulário foi montado de novo com o que estava nos campos.
    await expect(page.getByLabel('Nome do cliente')).toHaveValue(name);
    await expect(page.getByLabel('Razão social (opcional)')).toHaveValue(`${name} LTDA`);
    await expect(page.getByLabel('Fuso horário')).toHaveValue('America/Manaus');
    await expect(page.getByLabel('Observações (opcional)')).toHaveValue('Texto digitado sem rede.');
    await expectNoHorizontalScroll(page);
    const before = await withDatabase(async (db) => {
      const { rows } = await db.query('select 1 from clients where name = $1', [name]);
      return rows.length;
    });
    expect(before).toBe(0);
    await page.unrouteAll({ behavior: 'wait' });

    // Com a rede de volta, pelo teclado: a página do cliente chega com o aviso, que recebe o foco.
    await submit.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(
      /\/painel\/clientes\/[0-9A-HJKMNP-TV-Z]{26}\?aviso=cliente-criado$/,
    );
    await expect(page.getByTestId('page-success')).toContainText('Cliente cadastrado.');
    await expect(page.getByTestId('page-feedback')).toBeFocused();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
    const ulid = /\/painel\/clientes\/([0-9A-HJKMNP-TV-Z]{26})/.exec(page.url())?.[1] ?? '';

    // Convite do cliente sem conexão: os campos e o papel ficam, o aviso fica junto do botão.
    const invite = page.getByTestId('client-invite-form');
    await waitForHydration(invite.getByLabel('E-mail'));
    await invite.getByLabel('Nome (opcional)').fill('Rita Sem Rede');
    await invite.getByLabel('E-mail').fill(email);
    await invite.getByLabel('Papel').selectOption('client_viewer');
    await page.route((url) => url.pathname === `/painel/clientes/${ulid}`, offline);
    await invite.getByRole('button', { name: 'Enviar convite' }).click();
    const inviteLost = invite.getByTestId('action-connection-lost');
    await expect(inviteLost).toContainText(
      'Sem conexão com o servidor: não deu para confirmar se o formulário foi enviado. O que você preencheu continua aqui: confira a conexão e envie de novo.',
    );
    await expect(inviteLost).toBeFocused();
    await expect(invite.getByLabel('Nome (opcional)')).toHaveValue('Rita Sem Rede');
    await expect(invite.getByLabel('E-mail')).toHaveValue(email);
    await expect(invite.getByLabel('Papel')).toHaveValue('client_viewer');
    await expect(page.getByText('Algo deu errado do nosso lado')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    await page.unrouteAll({ behavior: 'wait' });

    await invite.getByRole('button', { name: 'Enviar convite' }).click();
    await expect(
      page.getByText(`Convite enviado para ${email}. O link vale por 7 dias.`),
    ).toBeVisible();
    await expect(inviteLost).toHaveCount(0);
    await expect(invite.getByRole('button', { name: 'Enviar convite' })).toBeFocused();
  });
});

test('CNPJ ou CPF do cliente: teclado de texto, pontuação ao sair do campo, letras do CNPJ novo, erro com o foco no campo e o documento formatado na página (ESPEC-FASE-5, D-D1 a D-D3)', async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/clientes/novo');
  const field = page.getByLabel('CNPJ ou CPF (opcional)');
  await waitForHydration(field);
  // CNPJ primeiro: dica, placeholder e teclado de texto (o CNPJ novo tem letras).
  await expect(
    page.getByText(
      'Quase todo cliente é empresa: digite o CNPJ. Para médico sem empresa, use o CPF. A pontuação entra sozinha.',
    ),
  ).toBeVisible();
  await expect(field).toHaveAttribute('placeholder', '00.000.000/0000-00');
  await expect(field).toHaveAttribute('inputmode', 'text');
  await expect(field).toHaveAttribute('autocapitalize', 'characters');
  await expect(field).toHaveAttribute('spellcheck', 'false');
  await expect(field).toHaveAttribute('autocomplete', 'off');

  // Só números: a pontuação entra ao sair do campo; CNPJ novo em minúsculas vira maiúsculas.
  await field.fill('12345678000195');
  await field.press('Tab');
  await expect(field).toHaveValue('12.345.678/0001-95');
  await field.fill('12abc34501de35');
  await field.press('Tab');
  await expect(field).toHaveValue('12.ABC.345/01DE-35');
  // Inválido fica como foi digitado (sem máscara que esconda o erro).
  await field.fill('12.345.678/0001-90');
  await field.press('Tab');
  await expect(field).toHaveValue('12.345.678/0001-90');

  // Enviar com o dígito errado: a mensagem do campo diz o que fazer e o foco vai ao campo.
  const name = unique(testInfo, 'Documento');
  await page.getByLabel('Nome do cliente').fill(name);
  await page.getByRole('button', { name: 'Cadastrar cliente' }).click();
  const invalid =
    'Este CNPJ ou CPF não é válido. Confira os números (e as letras, no CNPJ novo) e tente de novo.';
  await expect(page.getByText(invalid)).toBeVisible();
  const again = page.getByLabel('CNPJ ou CPF (opcional)');
  await expect(again).toBeFocused();
  await expect(again).toHaveAttribute('aria-invalid', 'true');
  await expect(again).toHaveAccessibleDescription(new RegExp(invalid.slice(0, 30)));
  await expect(again).toHaveValue('12.345.678/0001-90');
  await expect(page).toHaveURL(/\/painel\/clientes\/novo$/);

  // Tamanho errado: a mensagem diz quantos caracteres cada documento tem.
  await again.fill('1234-5678');
  await page.getByRole('button', { name: 'Cadastrar cliente' }).click();
  await expect(
    page.getByText(
      'O CNPJ tem 14 caracteres e o CPF tem 11. Você digitou 8. Confira e tente de novo.',
    ),
  ).toBeVisible();

  // Nada passa da largura a 320 px com o erro na tela.
  const original = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 800 });
  await expectNoHorizontalScroll(page);
  if (original !== null) {
    await page.setViewportSize(original);
  }

  // CPF válido colado com espaços: grava e a página mostra o documento formatado.
  await page.getByLabel('CNPJ ou CPF (opcional)').fill(' 529 982 247 25 ');
  await page.getByRole('button', { name: 'Cadastrar cliente' }).click();
  await expect(page).toHaveURL(/\/painel\/clientes\/[0-9A-HJKMNP-TV-Z]{26}\?aviso=cliente-criado$/);
  await expect(page.getByText('529.982.247-25').first()).toBeVisible();
  const ulid = /\/painel\/clientes\/([0-9A-HJKMNP-TV-Z]{26})/.exec(page.url())?.[1];
  expect(ulid).toBeDefined();
  const stored = await withDatabase(async (db) => {
    const { rows } = await db.query<{ document: string | null }>(
      'select document from clients where ulid = $1',
      [ulid],
    );
    return rows[0]?.document;
  });
  expect(stored).toBe('52998224725');
  await page.goto(`/painel/clientes/${ulid}/editar`);
  await expect(page.getByLabel('CNPJ ou CPF (opcional)')).toHaveValue('529.982.247-25');
});
