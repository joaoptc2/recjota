import type { Page, TestInfo } from '@playwright/test';
import { DEMO, E2E_USERS, expect, login, test } from './fixtures';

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

function unique(testInfo: TestInfo, label: string): string {
  return `${label} ${testInfo.project.name} ${Date.now().toString(36)}`;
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
  const email = `aprovador-${testInfo.project.name}-${Date.now().toString(36)}@cliente.test`;

  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  const ulid = await createClientAsOwner(page, name);

  await expect(page.getByText('Cliente cadastrado. Agora configure a aprovação')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name })).toBeAttached();
  await expect(page.getByText(`${name} LTDA`, { exact: true })).toBeVisible();
  const approval = page.getByRole('region', { name: 'Configuração de aprovação' });
  await expect(approval.getByText('America/Manaus')).toBeVisible();
  await expect(approval.getByText('Ainda sem configuração salva')).toBeVisible();
  // Blocos de módulos futuros dizem o que vem e quando, sem inventar dado.
  await expect(
    page.getByText('A conexão com o Instagram chega na Fase C da nova versão'),
  ).toBeVisible();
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

  // Cancelar pede confirmação e mostra o retorno no topo.
  await pending.getByRole('button', { name: 'Cancelar' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancelar convite' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(
    `Convite de ${email} cancelado. O link deixou de funcionar.`,
  );
  await expect(page.getByRole('listitem').filter({ hasText: email })).toHaveCount(0);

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

  // Na lista, o cliente novo aparece com a situação e o fuso.
  await page.goto('/painel/clientes');
  await expect(page.getByText(name).filter({ visible: true }).first()).toBeVisible();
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

  await page.getByRole('textbox', { name: 'Cor primária' }).fill('roxo');
  await page.getByRole('button', { name: 'Salvar dados da agência' }).click();
  await expect(
    page.getByText('A cor precisa estar no formato #RRGGBB, por exemplo #4F46E5.'),
  ).toBeVisible();
  // Nada mudou: o nome da agência continua o do .env do e2e.
  await page.reload();
  await expect(page.getByLabel('Nome da agência')).toHaveValue('Agência Demo');
});

test('owner troca o papel de uma pessoa do cliente e o retorno aparece no topo', async ({
  page,
  isMobile,
}) => {
  // Muda um usuário do seed: só num projeto, para os dois não disputarem o mesmo registro.
  test.skip(isMobile, 'roda só no desktop');
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/clientes');
  await page.getByRole('link', { name: 'Bonsai Studio' }).filter({ visible: true }).first().click();
  const julia = page.getByRole('listitem').filter({ hasText: 'leitor@bonsai.test' });
  await expect(julia).toContainText('Visualizador do cliente');

  await julia.getByLabel('Papel de Júlia do Bonsai').selectOption('client_admin');
  await julia.getByRole('button', { name: 'Mudar papel' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(
    'Júlia do Bonsai agora é Aprovador do cliente.',
  );
  await expect(julia).toContainText('Aprovador do cliente');

  await julia.getByLabel('Papel de Júlia do Bonsai').selectOption('client_viewer');
  await julia.getByRole('button', { name: 'Mudar papel' }).click();
  await expect(page.getByTestId('page-success')).toHaveText(
    'Júlia do Bonsai agora é Visualizador do cliente.',
  );
});

test('Configurações: desativar pede confirmação, reativar não; retornos no alerta do topo (AUTH-122, AUTH-123, TELAS-083)', async ({
  page,
}, testInfo) => {
  const target = E2E_USERS.toggleTarget(testInfo.project.name);
  await login(page, DEMO.owner.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/configuracoes');
  const row = page.getByTestId('agency-user').filter({ hasText: target.email });
  await expect(row).toContainText('Ativo');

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

  // Reativar não pede confirmação.
  await row.getByRole('button', { name: 'Ativar' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('page-success')).toHaveText(`${target.name} reativado(a).`);
  await expect(row.getByRole('button', { name: 'Desativar' })).toBeVisible();
});

test('Configurações: admin que tenta desativar o proprietário recebe o erro no alerta vermelho do topo (AUTH-121, AUTH-329)', async ({
  page,
}) => {
  await login(page, E2E_USERS.admin.email);
  await expect(page).toHaveURL(/\/painel$/);
  await page.goto('/painel/configuracoes');
  const owner = page.getByTestId('agency-user').filter({ hasText: DEMO.owner.email });
  // O botão aparece pela policy (update); a regra de owner recusa ao confirmar.
  await owner.getByRole('button', { name: 'Desativar' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Desativar' }).click();
  await expect(page.getByTestId('page-error')).toHaveText(
    'Só o proprietário da agência pode desativar outro proprietário.',
  );
  await expect(owner).toContainText('Ativo');
  await expect(owner).not.toContainText('Desativado');
});
