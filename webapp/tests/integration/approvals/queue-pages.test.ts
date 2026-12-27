import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { aprovarTodos, decidirNaFila, enviarPelaFila } from '@/app/_actions/approvals';
import AgencyApprovalsPage from '@/app/painel/aprovacoes/page';
import PainelLayout from '@/app/painel/layout';
import PortalHomePage from '@/app/portal/(inicio)/page';
import PortalApprovalsPage from '@/app/portal/aprovacoes/page';
import PortalLayout, { generateMetadata as portalLayoutMetadata } from '@/app/portal/layout';
import PortalPostNotFound, {
  metadata as portalPostNotFoundMetadata,
} from '@/app/portal/posts/[ulid]/not-found';
import PortalPostPage, {
  generateMetadata as portalPostMetadata,
} from '@/app/portal/posts/[ulid]/page';
import PortalReportsPage from '@/app/portal/relatorios/page';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { ApprovalStatus, DecisionChannel, PostStatus, RoleName } from '@/shared/enums';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import {
  approvalScenario,
  approvalsOf,
  commentsOf,
  readyPost,
  reloadPost,
} from '../../helpers/approvals';
import { resetDb, resetRedis } from '../../helpers/db';
import { createApproval, createComment, createPost, createUser } from '../../helpers/factories';
import { useInlineMail } from '../../helpers/mail';
import { expectRedirect, fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh: () => undefined,
}));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  usePathname: () => '/portal',
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined }),
}));

/**
 * As telas da fila e do portal renderizadas no servidor como o Next as
 * entrega (passo D2): `/painel/aprovacoes`, `/portal`, `/portal/aprovacoes`,
 * `/portal/posts/<ulid>`, `/portal/relatorios` e a casca do portal, mais as
 * Server Actions da fila (decidir, aprovar todos, enviar).
 */

type Element = Parameters<typeof renderToStaticMarkup>[0];

function markup(element: unknown): string {
  return renderToStaticMarkup(element as Element).replaceAll('<!-- -->', '');
}

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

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

function form(fields: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      data.append(key, item);
    }
  }
  return data;
}

const params = (value: Record<string, string> = {}) => ({ searchParams: Promise.resolve(value) });

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

describe('telas da fila e do portal', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('as duas filas abrem com "Aprovações" (APROVACAO-227, TELAS-283)', async () => {
    const s = await approvalScenario();
    const post = await createPost({
      clientId: s.client.id,
      state: 'awaitingClient',
      caption: 'Post da fila',
    });
    await createApproval({ post });
    await signIn(s.gestor.id);
    const agency = markup(await AgencyApprovalsPage(params()));
    expect(agency).toContain('Aprovações');
    expect(agency).toContain('Post da fila');
    expect(agency).toContain('Reenviar link');
    expect(agency).toContain('Ver post');
    expect(agency).toContain('Acme Café');

    if (s.approver === undefined) throw new Error('sem aprovador');
    await signIn(s.approver.id);
    const portal = markup(await PortalApprovalsPage(params()));
    expect(portal).toContain('Aprovações');
    expect(portal).toContain('O que precisa da sua decisão');
    expect(portal).toContain('Post da fila');
    expect(portal).toContain('Aprovar todos');
    expect(portal).toContain('>Aprovar</button>');
    expect(portal).not.toContain('Reenviar link');
    expect(portal).not.toContain('Ver post');
  });

  it('visualizador do cliente só vê: sem "Aprovar", sem "Aprovar todos" (APROVACAO-095, TELAS-097)', async () => {
    const s = await approvalScenario();
    const post = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    await createApproval({ post });
    await signIn(s.viewer.id);
    const html = markup(await PortalApprovalsPage(params()));
    expect(html).toContain('data-testid="queue-card"');
    expect(html).not.toContain('Aprovar todos');
    expect(html).not.toContain('>Aprovar</button>');
    // Fase 5 (A.6, FA.5): o visualizador revisa por padrão; a faixa diz quem decide.
    expect(html).toContain('Você revisa este cliente: comente o que achar. Quem decide:');
  });

  it('casca do portal: só o próprio cliente, nada técnico; menu com "Seu painel" (APROVACAO-141, APROVACAO-143, APROVACAO-246, APROVACAO-247)', async () => {
    const s = await approvalScenario();
    await approvalScenario({ client: { name: 'Bonsai Studio' } });
    if (s.approver === undefined) throw new Error('sem aprovador');
    await signIn(s.approver.id);
    const shell = markup(await PortalLayout({ children: 'conteúdo' }));
    expect(shell).toContain('Acme Café');
    expect(shell).not.toContain('Bonsai Studio');
    // Cabeçalho: o nome de quem entrou, o tema e o sair (APROVACAO-141).
    expect(shell).toContain(s.approver.name);
    expect(shell).toContain('aria-label="Alternar tema claro e escuro"');
    expect(shell).toContain('aria-label="Sair"');
    for (const item of [
      'Seu painel',
      'Calendário',
      'Aprovações',
      'Fotos',
      'Relatórios',
      // Fase 5 (trilha A2): "Pedidos" no lugar do "Solicitações" em breve.
      'Pedidos',
    ]) {
      expect(shell).toContain(item);
    }
    for (const technical of [
      'Integrações',
      'Configurações',
      'Contas conectadas',
      'Saúde do sistema',
      'Clientes',
    ]) {
      expect(shell).not.toContain(technical);
    }
    // O menu do portal não tem mais item "em breve" (o último, "Solicitações", virou "Pedidos" na
    // trilha A2); continua sem link vazio.
    expect(shell).not.toContain('Solicitações');
    expect(shell).toContain('href="/portal/pedidos"');
    expect(shell).not.toContain('href="#"');
  });

  it('agência em /portal vai para /painel; cliente em /painel vai para /portal (APROVACAO-244, APROVACAO-245)', async () => {
    const s = await approvalScenario();
    await signIn(s.gestor.id);
    await expectRedirect(PortalLayout({ children: 'x' }), '/painel');
    if (s.approver === undefined) throw new Error('sem aprovador');
    await signIn(s.approver.id);
    await expectRedirect(PainelLayout({ children: 'x' }), '/portal');
  });

  it('Seu painel: a faixa, o caminho para Aprovações e os indicadores (TELAS-177 a TELAS-179)', async () => {
    const s = await approvalScenario();
    const post = await createPost({
      clientId: s.client.id,
      state: 'awaitingClient',
      caption: 'Aguardando você',
    });
    await createApproval({ post });
    if (s.approver === undefined) throw new Error('sem aprovador');
    await signIn(s.approver.id);
    const html = markup(await PortalHomePage());
    expect(html).toContain('Seu painel');
    expect(html).toContain('O que precisa de você agora');
    expect(html).toContain('1 post aguarda sua aprovação');
    expect(html).toContain('O prazo mais próximo é');
    expect(html).toContain('Decidir em Aprovações');
    expect(html).toContain(`href="/portal/posts/${post.ulid}"`);
    expect(html).toContain('Publicados no mês');
    expect(html).toContain('Próximas publicações');
    expect(html).toContain('Nenhuma publicação agendada');

    await signIn((await createUser({ role: RoleName.ClientViewer, clients: [s.client] })).id);
    const viewer = markup(await PortalHomePage());
    expect(viewer).toContain('1 post aguarda aprovação');
    expect(viewer).toContain('Ver em Aprovações');
  });

  it('Post para revisão: 403 de outro cliente, 404 do rascunho, o próprio sem os internos (APROVACAO-240, APROVACAO-242, APROVACAO-243)', async () => {
    const s = await approvalScenario();
    const other = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    const post = await createPost({
      clientId: s.client.id,
      state: 'awaitingClient',
      caption: 'Meu post',
    });
    await createComment({ post, internal: true, body: 'SEGREDO DA AGENCIA' });
    await createComment({ post, body: 'Recado para o cliente' });
    const foreign = await createPost({ clientId: other.client.id, state: 'awaitingClient' });
    const draft = await createPost({ clientId: s.client.id, state: 'draft' });
    if (s.approver === undefined) throw new Error('sem aprovador');
    await signIn(s.approver.id);

    const page = (ulid: string) => PortalPostPage({ params: Promise.resolve({ ulid }) });
    const html = markup(await page(post.ulid));
    expect(html).toContain('Post para revisão');
    expect(html).toContain('Meu post');
    expect(html).toContain('Recado para o cliente');
    expect(html).not.toContain('SEGREDO');
    expect(html).toContain('Seu painel');
    expect(html).not.toContain('Interno — o cliente não vê');
    expect(await httpError(page(foreign.ulid))).toBe(403);
    expect(await httpError(page(draft.ulid))).toBe(404);

    // Título da aba: o 404 sai do `generateMetadata` para valer o título do `not-found.tsx`
    // ("Post não disponível"); o 403, o da página de acesso negado.
    const title = (ulid: string) => portalPostMetadata({ params: Promise.resolve({ ulid }) });
    expect(await title(post.ulid)).toEqual({ title: 'Post para revisão' });
    expect(await title(foreign.ulid)).toEqual({ title: 'Você não tem acesso a isto' });
    expect(await httpError(title(draft.ulid))).toBe(404);
    expect(await httpError(title('01J0000000000000000000000Z'))).toBe(404);
    expect(portalPostNotFoundMetadata.title).toBe('Post não disponível');
    const notFound = markup(PortalPostNotFound());
    expect(notFound).toContain('Post não disponível');
    expect(notFound).toContain('href="/portal"');
  });

  it('sem cliente vinculado: Seu painel e Aprovações dizem isso e o que fazer, sem indicador com zero nem promessa de post (TELAS-404)', async () => {
    const lonely = await createUser({ role: RoleName.ClientAdmin });
    await signIn(lonely.id);
    const home = markup(await PortalHomePage());
    expect(home).toContain('data-testid="portal-no-client"');
    expect(home).toContain('Nenhum perfil vinculado à sua conta');
    expect(home).toContain('Peça à agência para vincular seu usuário ao cliente certo.');
    expect(home).not.toContain('Publicados no mês');
    expect(home).not.toContain('Próximas publicações');
    expect(home).not.toContain('Nada esperando por você');

    const queue = markup(await PortalApprovalsPage(params()));
    expect(queue).toContain('data-testid="queue-no-client"');
    expect(queue).toContain('Nenhum perfil vinculado à sua conta');
    expect(queue).toContain('Peça à agência para vincular seu usuário ao cliente certo.');
    expect(queue).not.toContain('Nada nesta lista');
    expect(queue).not.toContain('Quando um post for enviado para aprovação');
    expect(queue).not.toContain('Situação dos posts na fila');

    const reports = markup(await PortalReportsPage(params()));
    expect(reports).toContain('Nenhum perfil vinculado à sua conta');
  });

  it('casca do portal sem cliente vinculado: "Seu perfil", a inicial "?", a cor e o nome da agência na aba; com dois clientes, a marca do primeiro vínculo (AUTH-214, AUTH-215)', async () => {
    const lonely = await createUser({ role: RoleName.ClientAdmin, name: 'Sílvia Sozinha' });
    await signIn(lonely.id);
    const shell = markup(await PortalLayout({ children: 'conteúdo' }));
    expect(shell).toContain('Seu perfil');
    expect(shell).toMatch(/data-testid="portal-initial"[^>]*>\?</);
    expect(shell).toContain('--portal-primary:#0A0A0A');
    expect(await portalLayoutMetadata()).toEqual({
      title: { default: 'Portal — Recjota', template: '%s — Recjota' },
    });

    // Dois clientes: a marca do primeiro vínculo (por `client_user.id`), sem escolher "cliente ativo".
    const first = await approvalScenario({ client: { name: 'Acme Café' } });
    const second = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    const both = await createUser({
      role: RoleName.ClientAdmin,
      clients: [{ client: second.client }, { client: first.client }],
    });
    await signIn(both.id);
    const branded = markup(await PortalLayout({ children: 'conteúdo' }));
    expect(branded).toContain('Bonsai Studio');
    expect(branded).not.toContain('Acme Café');
    expect(await portalLayoutMetadata()).toMatchObject({
      title: { default: 'Portal — Bonsai Studio' },
    });
  });

  it('Relatórios: o painel enxuto, sem coleta ainda: o estado vazio do portal, sem número inventado, sem exportação nem horário UTC (APROVACAO-138, TELAS-181)', async () => {
    const s = await approvalScenario();
    if (s.approver === undefined) throw new Error('sem aprovador');
    await signIn(s.approver.id);
    const html = markup(await PortalReportsPage(params()));
    expect(html).toContain('Como o perfil está indo');
    expect(html).toContain('Ainda não há métricas para este período');
    expect(html).toContain(
      'Os números do Instagram chegam aqui todo dia de madrugada, a partir do primeiro dia com a conta conectada.',
    );
    expect(html).toContain('aria-current="page"');
    expect(html).not.toContain('Exportar CSV');
    expect(html).not.toContain('Gerar PDF');
    expect(html).not.toContain('UTC');
    expect(html).not.toContain('0 de 0 posts');
  });
});

describe('Server Actions da fila', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('decidir: sucesso grava pelo portal; nota obrigatória volta no campo com o texto; visualizador → 403; versão antiga → 409', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid });
    if (s.approver === undefined) throw new Error('sem aprovador');

    await signIn(s.viewer.id);
    const denied = await decidirNaFila(null, form({ postUlid: post.ulid, decision: 'approved' }));
    expect(denied).toMatchObject({ ok: false, status: 403 });

    await signIn(s.approver.id);
    // Decisão forjada fora das três saídas: "Decisão inválida." (no Laravel, erro 500, APROVACAO-296).
    const forged = await decidirNaFila(null, form({ postUlid: post.ulid, decision: 'pending' }));
    expect(forged).toMatchObject({ ok: false, status: 422, message: 'Decisão inválida.' });
    const noNote = await decidirNaFila(
      null,
      form({ postUlid: post.ulid, decision: 'rejected', expectedVersion: '1', note: '   ' }),
    );
    expect(noNote).toMatchObject({ ok: false, status: 422 });
    if (!noNote.ok) {
      expect(noNote.errors.note).toEqual([APPROVAL_MESSAGES.rejectNeedsReason]);
    }
    const stale = await decidirNaFila(
      null,
      form({ postUlid: post.ulid, decision: 'approved', expectedVersion: '7' }),
    );
    expect(stale).toMatchObject({ ok: false, status: 409 });

    const ok = await decidirNaFila(
      null,
      form({ postUlid: post.ulid, decision: 'approved', expectedVersion: '1', note: 'Lindo!' }),
    );
    expect(ok).toEqual({ ok: true, message: 'Decisão registrada. A equipe foi avisada.' });
    expect((await approvalsOf(post))[0]).toMatchObject({
      status: ApprovalStatus.Approved,
      decidedVia: DecisionChannel.Portal,
      decisionNote: 'Lindo!',
    });
    // Aprovar com texto no "Comentário da decisão" também grava o comentário (APROVACAO-215).
    expect((await commentsOf(post)).map((c) => [c.body, c.isInternal])).toEqual([
      ['Lindo!', false],
    ]);
    // Duplo clique: a segunda decisão recebe a frase do Laravel com o próximo passo.
    const again = await decidirNaFila(
      null,
      form({ postUlid: post.ulid, decision: 'approved', expectedVersion: '1' }),
    );
    expect(again).toMatchObject({
      ok: false,
      status: 409,
      message:
        'Este post não está aguardando decisão. A lista foi atualizada com a situação atual.',
    });
  });

  it('aprovar todos: aprova os da tela; nada a aprovar é recusa (APROVACAO-084, APROVACAO-205)', async () => {
    const s = await approvalScenario();
    const a = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    const b = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    await createApproval({ post: a });
    await createApproval({ post: b });
    if (s.approver === undefined) throw new Error('sem aprovador');
    await signIn(s.approver.id);
    const result = await aprovarTodos(null, form({ item: [`${a.ulid}:1`, `${b.ulid}:1`] }));
    expect(result).toEqual({ ok: true, message: '2 post(s) aprovado(s).' });
    expect((await reloadPost(a)).status).toBe(PostStatus.Approved);
    // A mesma tela de novo (aba antiga): nada aprovado é recusa, e a mensagem diz que o post da
    // lista já não aguardava a decisão.
    const nothing = await aprovarTodos(null, form({ item: [`${a.ulid}:1`] }));
    expect(nothing).toEqual({
      ok: false,
      message:
        'Nada pendente para aprovar. 1 post(s) da lista já não aguardavam a sua decisão (decididos pelo link ou retirados pela equipe) e ficaram de fora.',
      errors: {},
      status: 409,
    });
    expect(await aprovarTodos(null, form({ item: [] }))).toEqual({
      ok: false,
      message: 'Nada pendente para aprovar.',
      errors: {},
      status: 409,
    });
    await signIn(s.viewer.id);
    expect(await aprovarTodos(null, form({ item: [] }))).toMatchObject({ ok: false, status: 403 });
  });

  it('enviar pela fila: os textos da fila e os links emitidos; criador → 403 (APROVACAO-082, APROVACAO-094)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id, { state: 'inReview' });
    await signIn(s.criador.id);
    const denied = await enviarPelaFila(
      null,
      form({ postUlid: post.ulid, expectedVersion: '1', expectedStatus: 'in_review' }),
    );
    expect(denied).toMatchObject({ ok: false, status: 403 });

    await signIn(s.gestor.id);
    const sent = await enviarPelaFila(
      null,
      form({ postUlid: post.ulid, expectedVersion: '1', expectedStatus: 'in_review' }),
    );
    expect(sent).toMatchObject({ ok: true, message: 'Link enviado para 1 pessoa(s).' });
    if (sent.ok) {
      expect(sent.data?.links).toHaveLength(1);
      const issued = sent.data?.links[0];
      expect(issued?.url).toContain('/aprovar/');
      // O "WhatsApp" fala do post enviado (cliente, data e o link dele), não do primeiro da
      // lista (no Laravel usava o post em foco ou o primeiro do filtro, TELAS-241).
      const text = decodeURIComponent(issued?.whatsAppUrl.split('?text=')[1] ?? '');
      expect(text).toContain(`Separei um post de ${s.client.name} para você aprovar.`);
      expect(text).toContain('Previsto para ');
      expect(text).toContain(issued?.url ?? '-');
    }
    expect((await reloadPost(post)).status).toBe(PostStatus.AwaitingClient);
    // A tela antiga (ainda "Em revisão interna") recebe 409, sem reenviar.
    const stale = await enviarPelaFila(
      null,
      form({ postUlid: post.ulid, expectedVersion: '1', expectedStatus: 'in_review' }),
    );
    expect(stale).toMatchObject({ ok: false, status: 409 });
    expect(await approvalsOf(post)).toHaveLength(1);
  });

  it('enviar pela fila sem aprovador: um link avulso para mandar à mão', async () => {
    const s = await approvalScenario({ approvers: 0 });
    const post = await readyPost(s.client.id, s.account.id, { state: 'inReview' });
    await signIn(s.gestor.id);
    const sent = await enviarPelaFila(
      null,
      form({ postUlid: post.ulid, expectedVersion: '1', expectedStatus: 'in_review' }),
    );
    expect(sent).toMatchObject({ ok: true, message: APPROVAL_MESSAGES.linkWithoutApprover });
    if (sent.ok) {
      expect(sent.data?.links[0]).toMatchObject({ recipientEmail: null, recipientName: null });
    }
  });
});
