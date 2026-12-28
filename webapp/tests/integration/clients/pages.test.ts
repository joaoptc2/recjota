import { eq } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import EditClientPage from '@/app/painel/clientes/[ulid]/editar/page';
import ClientPage from '@/app/painel/clientes/[ulid]/page';
import NewClientPage from '@/app/painel/clientes/novo/page';
import ClientsPage from '@/app/painel/clientes/page';
import SettingsPage from '@/app/painel/configuracoes/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { clients, systemHeartbeats } from '@/server/db/schema';
import { getRedis } from '@/server/jobs/queues';
import { putFlash } from '@/server/lib/flash';
import { deleteClientDataAction } from '@/server/modules/lgpd/form-actions';
import { AppModule, ClientStatus, RoleName } from '@/shared/enums';
import { CLIENT_ROUTES, withPanelNotice } from '@/shared/panel-notices';
import { LGPD_MESSAGES } from '@/shared/rules/lgpd';
import { HEARTBEAT_NAME } from '@/shared/rules/system-health';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createInvitation,
  createPost,
  createSocialAccount,
  createUser,
} from '../../helpers/factories';
import { expectRedirect, fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
// Componentes cliente com useRouter (logo) fora do roteador do Next.
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => undefined }),
}));

/**
 * As telas renderizadas no servidor (Server Components) com o usuário do
 * cookie: textos, estados vazios e 403/404 — o que o Laravel testava com
 * `$this->get(...)->assertSee(...)`.
 */

const NO_SEARCH = Promise.resolve({});

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

async function html(element: Promise<unknown>): Promise<string> {
  return renderToStaticMarkup((await element) as Parameters<typeof renderToStaticMarkup>[0]);
}

/** Código do erro HTTP do Next (`forbidden()` → 403, `notFound()` → 404). */
async function httpError(promise: Promise<unknown>): Promise<number | null> {
  try {
    await promise;
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest === 'string' && digest.startsWith('NEXT_HTTP_ERROR_FALLBACK;')) {
      return Number(digest.split(';')[1]);
    }
    throw error;
  }
  return null;
}

function detail(ulid: string) {
  return ClientPage({ params: Promise.resolve({ ulid }), searchParams: NO_SEARCH });
}

// O next.config.ts liga experimental.authInterrupts, que define esta variável no build.
beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

describe('telas de clientes', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('lista: título, tabela no desktop e cartões no celular, rótulo de aprovação, contagens e fuso (CLIENTES-134 a CLIENTES-136)', async () => {
    const acme = await createClient({ name: 'Acme Café', settings: { approvalRequired: true } });
    await createClient({
      name: 'Bonsai Studio',
      status: ClientStatus.Paused,
      timezone: 'America/Manaus',
    });
    await createSocialAccount({ clientId: acme.id });
    await createPost({ clientId: acme.id });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const page = await html(ClientsPage({ searchParams: NO_SEARCH }));
    expect(page).toContain('Clientes');
    expect(page).toContain('Perfis atendidos pela agência');
    expect(page).toContain('Novo cliente');
    expect(page).toContain(`href="/painel/clientes/${acme.ulid}"`);
    expect(page).toContain('aprovação obrigatória');
    for (const header of ['Cliente', 'Status', 'Fuso', 'Contas', 'Posts']) {
      expect(page).toContain(`>${header}</th>`);
    }
    expect(page).toContain('1 conta(s) · 1 post(s) · America/Sao_Paulo');
    expect(page).toContain('0 conta(s) · 0 post(s) · America/Manaus');
    expect(page).toContain('>Pausado</span>');
    expect(page.indexOf('Acme Café')).toBeLessThan(page.indexOf('Bonsai Studio'));
  });

  it('estados vazios: quem depende de vínculo pede vínculo; owner/admin é convidado a cadastrar (CLIENTES-137, CLIENTES-281)', async () => {
    // TELAS-251 (`test_criador_nao_ve_cliente_ao_qual_nao_esta_vinculado`): o cliente existe, o
    // criador sem vínculo não o vê.
    const bonsai = await createClient({ name: 'Bonsai Studio' });
    const criador = await createUser({ role: RoleName.Criador });
    await signIn(criador.id);
    const empty = await html(ClientsPage({ searchParams: NO_SEARCH }));
    expect(empty).toContain('Nenhum cliente atribuído a você');
    expect(empty).not.toContain('Bonsai Studio');
    expect(empty).toContain(
      'Peça a um administrador para vincular você a um cliente. O vínculo é o que define tudo o que você enxerga no sistema.',
    );
    expect(empty).not.toContain('Novo cliente');

    // Sem cliente nenhum (o único arquivado): owner/admin é convidado a cadastrar.
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, bonsai.id));
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const ownerEmpty = await html(ClientsPage({ searchParams: NO_SEARCH }));
    expect(ownerEmpty).toContain('Nenhum cliente cadastrado');
    expect(ownerEmpty).toContain('href="/painel/clientes/novo"');
    expect(ownerEmpty).not.toContain('Nenhum cliente atribuído a você');
  });

  it('gestor vê só os clientes vinculados e recebe 403 no detalhe e na edição do alheio; owner abre qualquer um', async () => {
    const a = await createClient({ name: 'Cliente A' });
    const b = await createClient({ name: 'Cliente B' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [a] });
    await signIn(gestor.id);
    const list = await html(ClientsPage({ searchParams: NO_SEARCH }));
    expect(list).toContain('Cliente A');
    expect(list).not.toContain('Cliente B');

    expect(await httpError(detail(b.ulid))).toBe(403);
    expect(
      await httpError(
        EditClientPage({ params: Promise.resolve({ ulid: b.ulid }), searchParams: NO_SEARCH }),
      ),
    ).toBe(403);
    expect(await httpError(NewClientPage())).toBe(403);
    expect(await httpError(detail('01ARZ3NDEKTSV4RRFFQ69G5FAV'))).toBe(404);

    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    expect(await html(detail(b.ulid))).toContain('Cliente B');
  });

  it('usuário do portal que abre o painel de clientes vai para /portal (CLIENTES-122, CLIENTES-256)', async () => {
    const client = await createClient();
    const acmeAdmin = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await signIn(acmeAdmin.id);
    await expectRedirect(ClientsPage({ searchParams: NO_SEARCH }), '/portal');
    resetFakeRequest();
    await expectRedirect(ClientsPage({ searchParams: NO_SEARCH }), '/entrar');
  });

  it('detalhe: "Dados do cliente" mostra situação, CNPJ ou CPF, início do contrato, cor e observações; vazio, "—" e "a da agência" (divergência, CLIENTES-283)', async () => {
    const full = await createClient({
      name: 'Acme Café',
      status: ClientStatus.Paused,
      document: '12.345.678/0001-90',
      contractStart: '2026-02-01',
      brandColors: { primary: '#1a2b3c' },
      notes: 'Cliente desde a feira.',
    });
    const empty = await createClient({
      name: 'Sem Dados',
      document: null,
      contractStart: null,
      brandColors: null,
      notes: null,
    });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const page = await html(detail(full.ulid));
    const block = page.slice(
      page.indexOf('id="dados"'),
      page.indexOf('</section>', page.indexOf('id="dados"')),
    );
    expect(block).toContain('>Situação</dt>');
    expect(block).toContain('>Pausado<');
    expect(block).toContain('>CNPJ ou CPF</dt><dd class="mt-0.5">12.345.678/0001-90</dd>');
    expect(block).toContain('>Início do contrato</dt><dd class="mt-0.5">01/02/2026</dd>');
    expect(block).toContain('>#1A2B3C</span>');
    expect(block).toContain('background-color:#1A2B3C');
    expect(block).toContain('>Observações</dt>');
    expect(block).toContain('Cliente desde a feira.');

    const blank = await html(detail(empty.ulid));
    const blankBlock = blank.slice(
      blank.indexOf('id="dados"'),
      blank.indexOf('</section>', blank.indexOf('id="dados"')),
    );
    expect(blankBlock).toContain('>CNPJ ou CPF</dt><dd class="mt-0.5">—</dd>');
    expect(blankBlock).toContain('>Início do contrato</dt><dd class="mt-0.5">—</dd>');
    expect(blankBlock).toContain('a da agência');
    expect(blankBlock).not.toContain('>Observações</dt>');
  });

  it('detalhe: configuração de aprovação, blocos futuros sem dado inventado, pessoas e convites (CLIENTES-138, CLIENTES-139, CLIENTES-149)', async () => {
    const client = await createClient({
      name: 'Acme Café',
      legalName: null,
      settings: { approvalDeadlineHours: 24, autoPublishOnApproval: true },
    });
    await createUser({ role: RoleName.ClientAdmin, name: 'Marcos', clients: [client] });
    await createUser({
      role: RoleName.ClientViewer,
      name: 'Bia',
      isActive: false,
      clients: [client],
    });
    await createInvitation({
      email: 'convite@acme.test',
      role: RoleName.ClientViewer,
      type: 'client',
      clientId: client.id,
    });
    // Desde a Fase C (passo C1) a conta do Instagram aparece no bloco "Contas conectadas".
    await createSocialAccount({ clientId: client.id, username: 'acme_ig' });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const page = await html(
      ClientPage({
        params: Promise.resolve({ ulid: client.ulid }),
        searchParams: Promise.resolve({ aviso: 'cliente-criado' }),
      }),
    );
    expect(page).toContain('Acme Café');
    expect(page).toContain('Perfil do cliente');
    expect(page).toContain('Cliente cadastrado. Agora configure a aprovação');
    for (const label of [
      'Aprovação obrigatória',
      'Revisão interna antes',
      'Prazo de decisão',
      'Publicar ao aprovar',
      'Fuso de exibição',
    ]) {
      expect(page).toContain(label);
    }
    // Fase 5 (A1, A-D5): "Aprovadores mínimos" saiu; a primeira decisão vale para todos.
    expect(page).not.toContain('Aprovadores mínimos');
    expect(page).toContain('Qualquer decisor aprova. A primeira decisão vale para todos.');
    expect(page).toContain('Pessoas da aprovação');
    expect(page).toContain('24 h');
    expect(page).toContain('Editar configuração');
    expect(page).toContain('Editar cliente');
    expect(page).not.toContain('A conexão com o Instagram chega');
    expect(page).toContain('Contas conectadas');
    expect(page).toContain('@acme_ig');
    expect(page).toContain('Conectar Instagram');
    // Desde o passo C3 a nuvem é de verdade: "Arquivos na nuvem" com os botões de conectar.
    expect(page).not.toContain('Google Drive e OneDrive chega');
    expect(page).toContain('Arquivos na nuvem');
    expect(page).toContain(`href="/painel/integracoes/nuvem/google/conectar/${client.ulid}"`);
    expect(page).toContain(`href="/painel/integracoes/nuvem/microsoft/conectar/${client.ulid}"`);
    expect(page).toContain('Nenhuma nuvem conectada');
    expect(page).toContain(
      'Conecte o Google Drive ou o OneDrive do cliente para escolher imagens e vídeos direto de lá, sem baixar e subir de novo. O original continua na nuvem; aqui fica só a miniatura.',
    );
    // Desde o passo de posts: os últimos posts de verdade (aqui, nenhum) e o "Novo post".
    expect(page).toContain('Últimos posts');
    expect(page).toContain('Nenhum post ainda');
    expect(page).toContain('/painel/posts/novo?cliente=');
    // Desde o passo D3b a LGPD é de verdade (§30): o owner exporta e exclui.
    expect(page).not.toContain('A exportação e a exclusão de dados chegam');
    expect(page).toContain('Dados do cliente (LGPD)');
    expect(page).toContain(
      'Exportar tudo que o sistema guarda sobre este cliente, ou apagar de vez.',
    );
    expect(page).toContain(`action="/painel/clientes/${client.ulid}/exportar-dados"`);
    expect(page).toContain('Exportar dados (.zip)');
    // As notas internas vão no zip (decisão, CLIENTES-288): a tela avisa.
    expect(page).toContain(
      'O arquivo inclui os comentários internos da equipe e o registro técnico das publicações: revise antes de entregar ao cliente.',
    );
    expect(page).toContain(
      'Exclusão definitiva: posts, mídias, relatórios, contas e os usuários do portal que só pertencem a este cliente. Não pode ser desfeita.',
    );
    expect(page).toContain('Digite o nome do cliente para confirmar');
    expect(page).toContain('placeholder="Acme Café"');
    expect(page).toContain('maxLength="255"');
    expect(page).toContain('Excluir definitivamente');
    expect(page).toContain('Pessoas com acesso');
    expect(page).toContain('Aprovador do cliente');
    expect(page).toContain('Visualizador do cliente');
    expect(page).toContain('>Desativado</span>');
    expect(page).toContain('convite@acme.test');
    expect(page).toContain('Convidar pessoa');
  });

  it('lista depois da exclusão definitiva: o aviso de leitura única (?retorno=) com a mensagem do Laravel; o aviso fixo sem Redis; id alheio não mostra nada (CLIENTES-095)', async () => {
    await createClient({ name: 'Cliente que fica' });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const message =
      'Cliente "Padaria Central" excluído definitivamente: 8 arquivo(s) e 1 usuário(s) do portal removidos. Isto não pode ser desfeito.';
    const id = await putFlash(owner.id, { tone: 'success', message });
    const page = await html(ClientsPage({ searchParams: Promise.resolve({ retorno: id ?? '' }) }));
    expect(page).toContain('excluído definitivamente: 8 arquivo(s) e 1 usuário(s)');
    expect(page).toContain('Cliente que fica');
    // Leitura única: a segunda abertura não mostra de novo.
    const again = await html(ClientsPage({ searchParams: Promise.resolve({ retorno: id ?? '' }) }));
    expect(again).not.toContain('excluído definitivamente: 8');

    // Id alheio: o aviso de outra pessoa (outro owner) não aparece para quem abre o link.
    const otherOwner = await createUser({ role: RoleName.Owner });
    const foreign = await putFlash(otherOwner.id, {
      tone: 'success',
      message: 'Cliente "Segredo Alheio" excluído definitivamente: 3 arquivo(s).',
    });
    const foreignPage = await html(
      ClientsPage({ searchParams: Promise.resolve({ retorno: foreign ?? '' }) }),
    );
    expect(foreignPage).not.toContain('Segredo Alheio');
    expect(foreignPage).toContain('Cliente que fica');

    // Redis fora na hora de guardar o aviso: a exclusão volta com a chave fixa, e a lista mostra
    // o texto genérico (sem o nome e as contagens, que só cabem no aviso de leitura única).
    const doomed = await createClient({ name: 'Padaria Que Sai' });
    const redisSet = vi
      .spyOn(getRedis(), 'set')
      .mockRejectedValueOnce(new Error('Redis fora no teste'));
    const form = new FormData();
    form.set('confirmacao', 'Padaria Que Sai');
    const result = await deleteClientDataAction(doomed.ulid, form);
    redisSet.mockRestore();
    expect(result).toMatchObject({
      ok: true,
      redirectTo: withPanelNotice(CLIENT_ROUTES.list, 'cliente-excluido'),
    });
    const fixedDeleted = await html(
      ClientsPage({ searchParams: Promise.resolve({ aviso: 'cliente-excluido' }) }),
    );
    expect(fixedDeleted).toContain('Cliente excluído definitivamente. Isto não pode ser desfeito.');
    expect(fixedDeleted).not.toContain('Padaria Que Sai');

    const fixed = await html(
      ClientsPage({ searchParams: Promise.resolve({ aviso: 'cliente-ja-excluido' }) }),
    );
    expect(fixed).toContain('Este cliente já tinha sido excluído');
  });

  it('LGPD por papel: gestor e admin exportam mas não veem a exclusão (só o owner, `delete`); criador não vê a seção (CLIENTES-127, CLIENTES-150)', async () => {
    const client = await createClient({ name: 'Acme' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const admin = await createUser({ role: RoleName.Admin });
    for (const user of [gestor, admin]) {
      await signIn(user.id);
      const page = await html(detail(client.ulid));
      expect(page, user.email).toContain('Dados do cliente (LGPD)');
      expect(page, user.email).toContain('Exportar dados (.zip)');
      expect(page, user.email).not.toContain('Excluir definitivamente');
      expect(page, user.email).not.toContain('Digite o nome do cliente para confirmar');
      expect(page, user.email).not.toContain('Exclusão definitiva:');
    }
  });

  it('LGPD com módulos restritos (SEG-01): o gestor sem todos os módulos do papel vê "Exportar dados (.zip)" desabilitado e o motivo', async () => {
    const client = await createClient({ name: 'Acme' });
    const restricted = await createUser({
      role: RoleName.Gestor,
      clients: [client],
      modules: [AppModule.Clientes, AppModule.Conteudo],
    });
    await signIn(restricted.id);
    const page = await html(detail(client.ulid));
    expect(page).toContain('Exportar dados (.zip)');
    expect(page).toContain(LGPD_MESSAGES.exportNeedsAllModules);
    expect(page).toMatch(/<button[^>]*disabled=""[^>]*aria-describedby="exportar-bloqueado"/);

    const full = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(full.id);
    const open = await html(detail(client.ulid));
    expect(open).toContain('Exportar dados (.zip)');
    expect(open).not.toContain(LGPD_MESSAGES.exportNeedsAllModules);
  });

  it('detalhe para o criador: sem editar, sem LGPD, sem convidar; sem vínculo, estado vazio que diz o próximo passo', async () => {
    const client = await createClient({ name: 'Acme' });
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    await signIn(criador.id);
    const page = await html(detail(client.ulid));
    expect(page).not.toContain('Editar cliente');
    expect(page).not.toContain('Editar configuração');
    expect(page).not.toContain('Dados do cliente (LGPD)');
    expect(page).not.toContain('Convidar pessoa');
    expect(page).toContain('Ainda sem configuração salva');
    expect(page).toContain('Peça a um gestor de contas para ajustar.');

    const lonely = await createClient({ name: 'Sem Ninguém' });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const empty = await html(detail(lonely.ulid));
    expect(empty).toContain('Ninguém vinculado a este cliente');
    expect(empty).toContain('Nenhum convite pendente');
  });

  it('edição: formulários de dados, logo e configuração para quem pode `update`', async () => {
    const client = await createClient({ name: 'Acme' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);
    const page = await html(
      EditClientPage({ params: Promise.resolve({ ulid: client.ulid }), searchParams: NO_SEARCH }),
    );
    for (const text of [
      'Salvar dados do cliente',
      'Arquivo da logo',
      'Enviar logo',
      'Salvar configuração de aprovação',
      'Prazo de decisão (horas)',
      'aria-label="Escolher cor"',
    ]) {
      expect(page).toContain(text);
    }
    // O envio da logo vai ao route handler (sem JavaScript, envio nativo do formulário).
    const logoForm = /<form[^>]*>/g.exec(page.slice(page.indexOf('Arquivo da logo') - 2000))?.[0];
    expect(logoForm).toContain(`action="/api/clientes/${client.ulid}/logo"`);
    expect(logoForm).toContain('method="post"');
    expect(logoForm).toContain('encType="multipart/form-data"');
    expect(page).not.toContain('data-testid="page-success"');
    expect(page).not.toContain('data-testid="page-error"');
  });

  it('edição: aviso e erro do envio da logo sem JavaScript, só por chave conhecida', async () => {
    const client = await createClient({ name: 'Acme' });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const edit = (query: Record<string, string>) =>
      html(
        EditClientPage({
          params: Promise.resolve({ ulid: client.ulid }),
          searchParams: Promise.resolve(query),
        }),
      );
    const saved = await edit({ aviso: 'logo-salva' });
    expect(saved).toContain('data-testid="page-success"');
    expect(saved).toContain('Logo salva. Ela aparece no portal do cliente');
    const refused = await edit({ erro: 'logo-recusada' });
    expect(refused).toContain('data-testid="page-error"');
    expect(refused).toContain(
      'A logo não foi salva: envie uma imagem PNG, JPEG ou WebP de até 2 MB e tente de novo.',
    );
    const forged = await edit({ erro: 'Sua conta foi bloqueada', aviso: 'qualquer' });
    expect(forged).not.toContain('page-error');
    expect(forged).not.toContain('page-success');
    expect(forged).not.toContain('Sua conta foi bloqueada');
  });

  it('texto secundário no tema claro com contraste AA: nada de slate-400 sem a variante escura', async () => {
    const acme = await createClient({ name: 'Acme', settings: { approvalRequired: true } });
    const owner = await createUser({ role: RoleName.Owner });
    await createUser({ role: RoleName.ClientAdmin, clients: [acme] });
    const { attachUserToClient } = await import('../../helpers/factories');
    await attachUserToClient(owner, acme, { role: RoleName.Owner });
    await signIn(owner.id);
    const pages = [
      await html(ClientsPage({ searchParams: NO_SEARCH })),
      await html(detail(acme.ulid)),
      await html(SettingsPage()),
    ];
    for (const page of pages) {
      const lowContrast = [...page.matchAll(/class="([^"]*)"/g)]
        .map((match) => match[1] ?? '')
        .filter((classes) => classes.split(/\s+/).includes('text-slate-400'));
      expect(lowContrast).toEqual([]);
    }
    expect(pages[0]).toContain('aprovação obrigatória');
    expect(pages[1]).toContain('(você)');
    expect(pages[2]).toContain('(você)');
  });
});

describe('tela de Configurações', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('owner e admin abrem com as seções na ordem do Laravel (CLIENTES-150, CLIENTES-212)', async () => {
    const owner = await createUser({ role: RoleName.Owner, name: 'Ana Owner' });
    await createUser({ role: RoleName.Gestor, name: 'Gabriel' });
    await createUser({ role: RoleName.Criador, name: 'Inativa', isActive: false });
    await createInvitation({ email: 'pendente@x.test', role: RoleName.Criador });
    // Batimento recente, como no Laravel: a página não mostra o aviso de worker parado.
    await getDb()
      .insert(systemHeartbeats)
      .values({ name: HEARTBEAT_NAME, lastRunAt: new Date(Date.now() - 60_000) });
    await signIn(owner.id);
    const page = await html(SettingsPage());
    const order = [
      'Saúde do sistema',
      'Dados e branding da agência',
      'Usuários da agência',
      'Convites pendentes',
    ].map((title) => page.indexOf(title));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    expect(page).toContain('Agência, equipe e saúde do sistema');
    expect(page).toContain('Aparecem no painel, nos e-mails e nos relatórios.');
    expect(page).toContain('Desativar bloqueia o acesso sem apagar histórico.');
    expect(page).toContain('Registro público é desabilitado: toda pessoa entra por convite.');
    expect(page).toContain('(você)');
    expect(page).toContain('Salvar dados da agência');
    expect(page).toContain('Enviar convite');
    expect(page).toContain('pendente@x.test');
    expect(page).toContain('>Ativo</span>');
    expect(page).toContain('>Desativado</span>');
    expect(page).toContain('data-testid="system-health"');
    expect(page).not.toContain('O worker não bate');
    expect(page).not.toContain('data-testid="worker-stopped"');
    expect(page).not.toContain('data-testid="worker-never"');

    const admin = await createUser({ role: RoleName.Admin });
    await signIn(admin.id);
    expect(await html(SettingsPage())).toContain('Usuários da agência');
  });

  it('"Mudar papel": cada rótulo aponta para o próprio select, mesmo com nomes iguais ou acentuados', async () => {
    const owner = await createUser({ role: RoleName.Owner, name: 'Dona' });
    await createUser({ role: RoleName.Gestor, name: 'Ana Souza' });
    await createUser({ role: RoleName.Criador, name: 'Ana Souza' });
    await createUser({ role: RoleName.Gestor, name: 'Júlia' });
    await signIn(owner.id);
    const page = await html(SettingsPage());
    const labels = [
      ...page.matchAll(/<label for="([^"]+)" class="sr-only">Papel de ([^<]+)<\/label>/g),
    ];
    expect(labels.map((match) => match[2])).toEqual(['Ana Souza', 'Ana Souza', 'Júlia']);
    const ids = labels.map((match) => match[1] ?? '');
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) {
      expect(page).toContain(`id="${id}" name="role"`);
    }
  });

  it('gestor e criador recebem 403; usuário do cliente vai para /portal (CLIENTES-123, CLIENTES-213)', async () => {
    const client = await createClient();
    for (const role of [RoleName.Gestor, RoleName.Criador]) {
      const user = await createUser({ role, clients: [client] });
      await signIn(user.id);
      expect(await httpError(SettingsPage())).toBe(403);
    }
    const clientAdmin = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await signIn(clientAdmin.id);
    await expectRedirect(SettingsPage(), '/portal');
  });

  it('sem convites pendentes, o estado vazio diz como convidar (AUTH-189)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const page = await html(SettingsPage());
    expect(page).toContain('Nenhum convite pendente');
    expect(page).toContain(
      'Preencha o e-mail e o papel acima para convidar alguém da equipe. O link chega por e-mail e vale por 7 dias.',
    );
  });
});
