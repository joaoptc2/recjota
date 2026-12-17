import { asc, eq, isNull } from 'drizzle-orm';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  comentarNoPost,
  decidirPorLink,
  enviarParaAprovacao,
  enviarPelaPagina,
  reemitirLink,
} from '@/app/_actions/approvals';
import MagicLinkPage from '@/app/aprovar/[token]/page';
import MagicLinkBatchPage from '@/app/aprovar/lote/[token]/page';
import PostPage from '@/app/painel/posts/[ulid]/page';
import { RATE_LIMITS } from '@/server/auth/rate-limit';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { approvalLinks, posts, settings } from '@/server/db/schema';
import { toLocalInputValue } from '@/server/lib/dates';
import { issueBatchLink, issuePostLink } from '@/server/modules/approvals/links';
import { invalidateAgencySettingsCache } from '@/server/modules/settings/agency';
import { ApprovalStatus, PostStatus } from '@/shared/enums';
import { APPROVAL_MESSAGES, MAGIC_LINK_REASONS } from '@/shared/rules/approvals';
import { COMPOSER_MESSAGES } from '@/shared/rules/posts';
import {
  approvalScenario,
  approvalsOf,
  commentsOf,
  linksOf,
  mediaUlidsOf,
  readyPost,
  reloadPost,
  tokenOf,
} from '../../helpers/approvals';
import { resetDb, resetRedis } from '../../helpers/db';
import { createPost, daysFromNow } from '../../helpers/factories';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { expectRedirect, fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
/** Telas que as Server Actions mandaram reler (`revalidatePath`), na ordem. */
const revalidated = vi.hoisted(() => [] as Array<[string, string | undefined]>);
vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/cache')>()),
  refresh: () => undefined,
  revalidatePath: (path: string, type?: string) => {
    revalidated.push([path, type]);
  },
}));
vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined }),
}));

/**
 * As telas e Server Actions da aprovação, renderizadas no servidor como o
 * Next as entrega: o "Enviar para aprovação" do composer (POSTS-075 a
 * POSTS-077), a seção "Aprovação" da página do post, as telas do link
 * mágico (TELAS-183 a TELAS-187) e a decisão pelo link sem login.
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

/** Visitante do link mágico: sem cookie, um IP próprio por teste. */
function anonymous(ip = '198.51.100.20') {
  resetFakeRequest({ headers: { 'x-forwarded-for': ip } });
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

async function linkPage(token: string): Promise<string> {
  return markup(await MagicLinkPage({ params: Promise.resolve({ token }) }));
}

beforeAll(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = 'true';
});

afterAll(() => {
  delete process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS;
});

describe('telas e ações da aprovação', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  async function composerFields(
    s: Awaited<ReturnType<typeof approvalScenario>>,
    post: Awaited<ReturnType<typeof readyPost>>,
    overrides: Record<string, string | string[]> = {},
  ) {
    return form({
      clientUlid: s.client.ulid,
      postUlid: post.ulid,
      expectedVersion: String(post.currentVersion),
      expectedStatus: post.status,
      type: post.type,
      caption: 'Legenda revisada no composer',
      socialAccount: s.account.ulid,
      // Data relativa a hoje (o envio confere "data no passado" com o relógio real).
      scheduledAt: toLocalInputValue(daysFromNow(12), s.client.timezone),
      media: await mediaUlidsOf(post),
      ...overrides,
    });
  }

  it('composer: salva, envia e leva à página do post com o aviso; o segundo clique recebe 409 (POSTS-075, POSTS-077)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await signIn(s.gestor.id);
    const fields = await composerFields(s, post);

    revalidated.length = 0;
    await expectRedirect(
      enviarParaAprovacao(null, fields),
      `/painel/posts/${post.ulid}?aviso=enviado-cliente&emails=1`,
    );
    // A tela de edição guardada pelo roteador é invalidada: o Voltar do navegador relê o post
    // em vez de mostrar o composer de antes do envio (VS-03; e2e composer-voltar.spec.ts).
    expect(revalidated).toEqual([['/painel/posts/[ulid]/editar', 'page']]);
    const saved = await reloadPost(post);
    expect(saved.caption).toBe('Legenda revisada no composer');
    expect(saved.currentVersion).toBe(2);
    expect(saved.status).toBe(PostStatus.AwaitingClient);
    expect(await approvalsOf(post)).toHaveLength(1);
    expect(mailsTo(s.approver?.email ?? '')).toHaveLength(1);

    // Duplo clique / aba antiga: a tela ainda dizia "Rascunho" (versão 1).
    const again = await enviarParaAprovacao(null, fields);
    expect(again.ok).toBe(false);
    if (!again.ok) {
      expect(again.status).toBe(409);
    }
    // A recusa não leva a lugar nenhum nem invalida tela.
    expect(revalidated).toHaveLength(1);
    expect(await approvalsOf(post)).toHaveLength(1);
    expect(mailsTo(s.approver?.email ?? '')).toHaveLength(1);

    // A página do post mostra o aviso que veio pela URL e a seção "Aprovação".
    const html = markup(
      await PostPage({
        params: Promise.resolve({ ulid: post.ulid }),
        searchParams: Promise.resolve({ aviso: 'enviado-cliente', emails: '1' }),
      }),
    );
    expect(html).toContain(APPROVAL_MESSAGES.sentToClient(1));
    expect(html).toContain('Reenviar link');
    expect(html).toContain('Links enviados (1)');
    expect(html).toContain('Marcos da Acme');
    // O token só existe no e-mail e no retorno do envio: a lista não mostra endereço de link.
    expect(html).not.toContain('/aprovar/');
  });

  it('composer: bloqueios conferidos no servidor voltam em lista e nada é gravado (APROVACAO-048)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await signIn(s.gestor.id);
    const result = await enviarParaAprovacao(
      null,
      await composerFields(s, post, { media: [], caption: 'Sem mídia' }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toBe(COMPOSER_MESSAGES.fixBeforeSending);
      expect(result.errors.blockers).toContain(
        'Adicione ao menos uma mídia: o Instagram não publica post só com texto.',
      );
    }
    const saved = await reloadPost(post);
    expect(saved.caption).toBe(post.caption);
    expect(saved.status).toBe(PostStatus.Draft);
    expect(await approvalsOf(post)).toHaveLength(0);
  });

  it('composer: criador não envia, e o post novo não nasce (APROVACAO-200, POSTS-225)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await signIn(s.criador.id);
    const result = await enviarParaAprovacao(null, await composerFields(s, post));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(403);
    }
    expect((await reloadPost(post)).caption).toBe(post.caption);

    const fresh = await enviarParaAprovacao(
      null,
      await composerFields(s, post, { postUlid: '', expectedVersion: '', expectedStatus: '' }),
    );
    expect(fresh.ok).toBe(false);
    const all = await getDb().select({ id: posts.id }).from(posts);
    expect(all).toHaveLength(1);
  });

  it('página do post: "Enviar para aprovação" devolve os links com WhatsApp; sem aprovador, "Gerar link" (APROVACAO-023)', async () => {
    const s = await approvalScenario({ approvers: 0 });
    const post = await readyPost(s.client.id, s.account.id);
    await signIn(s.gestor.id);
    const before = markup(
      await PostPage({
        params: Promise.resolve({ ulid: post.ulid }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(before).toMatch(/data-testid="approval-send">Enviar para aprovação<\/button>/);
    expect(before).toContain('name="expectedStatus" value="draft"');
    // Conversa vazia diz o próximo passo (APROVACAO-298).
    expect(before).toContain(
      'Escreva o primeiro abaixo; o cliente também comenta ao pedir ajustes pelo link de aprovação.',
    );

    const result = await enviarPelaPagina(
      null,
      form({ postUlid: post.ulid, expectedVersion: '1', expectedStatus: 'draft' }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.message).toBe(APPROVAL_MESSAGES.linkWithoutApprover);
      expect(result.data?.links).toHaveLength(1);
      expect(result.data?.links[0]?.recipientName).toBeNull();
      expect(result.data?.links[0]?.url).toMatch(/\/aprovar\/[A-Za-z0-9]{64}$/);
      expect(result.data?.links[0]?.whatsAppUrl).toMatch(/^https:\/\/wa\.me\/\?text=/);
    }
    expect((await reloadPost(post)).status).toBe(PostStatus.AwaitingClient);
  });

  it('comentar: no erro o texto e a marca "Interno" voltam para o formulário; o interno é gravado interno (APROVACAO-103)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await signIn(s.gestor.id);
    const failed = await comentarNoPost(
      null,
      form({ postUlid: post.ulid, body: '   ', internal: 'on' }),
    );
    expect(failed).toMatchObject({
      ok: false,
      errors: { body: [APPROVAL_MESSAGES.commentRequired] },
      values: { body: '   ', internal: '1' },
    });
    const ok = await comentarNoPost(
      failed,
      form({ postUlid: post.ulid, body: 'Só para a equipe', internal: 'on' }),
    );
    expect(ok).toMatchObject({ ok: true, message: APPROVAL_MESSAGES.internalCommentSaved });
    expect(
      (await commentsOf(post)).map((row) => ({ body: row.body, internal: row.isInternal })),
    ).toEqual([{ body: 'Só para a equipe', internal: true }]);
    const plain = await comentarNoPost(null, form({ postUlid: post.ulid, body: '' }));
    expect(plain).toMatchObject({ ok: false, values: { body: '', internal: '' } });
  });

  it('link mágico: abre sem login com a marca do cliente, a legenda e as três decisões, com o rodapé "Enviado por {agência}" (TELAS-183, CLIENTES-047)', async () => {
    await getDb()
      .insert(settings)
      .values({ key: 'agency.name', value: 'Agência Nova', clientId: null });
    await invalidateAgencySettingsCache();
    const s = await approvalScenario({
      client: { name: 'Padaria Pão de Queijo Mineiro Artesanal Ltda' },
    });
    const post = await readyPost(s.client.id, s.account.id, { caption: 'Legenda do pão' });
    await signIn(s.gestor.id);
    const sent = await enviarPelaPagina(
      null,
      form({ postUlid: post.ulid, expectedVersion: '1', expectedStatus: 'draft' }),
    );
    const url = sent.ok ? (sent.data?.links[0]?.url ?? '') : '';

    anonymous();
    const html = await linkPage(tokenOf(url));
    expect(html).toContain('Padaria Pão de Queijo Mineiro Artesanal Ltda');
    // Marca do cliente: a cor pinta o quadrado da inicial; rodapé com a agência (APROVACAO-069, 108).
    expect(html).toContain('--portal-primary:');
    expect(html).toContain('Aprovação de conteúdo');
    expect(html).toMatch(/Enviado por (?:<!-- -->)?Agência Nova</);
    expect(html).toContain('Aprovar post');
    expect(html).toContain('Legenda do pão');
    expect(html).toContain('>Aprovar<');
    expect(html).toContain('Solicitar ajustes');
    expect(html).toContain('Reprovar');
    // Mídia por URL assinada presa ao link (nunca a rota autenticada da biblioteca).
    expect(html).toContain('/aprovar/midia/');
    expect(html).not.toContain('/api/midia/');
    // Nome e comentário com limite no navegador (o servidor confere de novo).
    expect(html).toContain('maxLength="2000"');
    expect(html).toContain('maxLength="120"');
    // Comentário interno nunca chega ao cliente.
    expect(html).not.toContain('Interno — o cliente não vê');
    expect((await linksOf(post))[0]?.usedCount).toBe(1);
  });

  it('link mágico: decidir pelas três saídas, com a nota obrigatória e o que foi digitado de volta no erro', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await signIn(s.gestor.id);
    const sent = await enviarPelaPagina(
      null,
      form({ postUlid: post.ulid, expectedVersion: '1', expectedStatus: 'draft' }),
    );
    const token = tokenOf(sent.ok ? (sent.data?.links[0]?.url ?? '') : '');

    anonymous();
    const missing = await decidirPorLink(
      token,
      null,
      form({ postUlid: post.ulid, decision: 'changes_requested', note: '  ', name: 'Marcos' }),
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.errors.note).toEqual([APPROVAL_MESSAGES.changesNeedNote]);
      expect(missing.values?.name).toBe('Marcos');
    }

    const changes = await decidirPorLink(
      token,
      null,
      form({
        postUlid: post.ulid,
        decision: 'changes_requested',
        note: 'Trocar a foto\u0000 da capa',
        name: 'Marcos',
      }),
    );
    expect(changes.ok).toBe(true);
    if (changes.ok) {
      expect(changes.message).toBe(APPROVAL_MESSAGES.changesByLink);
      expect(changes.data?.decision).toBe('changes_requested');
    }
    const saved = await reloadPost(post);
    expect(saved.status).toBe(PostStatus.ChangesRequested);
    const [comment] = await commentsOf(post);
    // NUL removido, sem erro 500.
    expect(comment?.body).toBe('Trocar a foto da capa');
    expect(comment?.isInternal).toBe(false);

    // Já decidido: a segunda decisão no mesmo pedido não grava.
    const twice = await decidirPorLink(
      token,
      null,
      form({ postUlid: post.ulid, decision: 'approved' }),
    );
    expect(twice.ok).toBe(false);
    expect((await approvalsOf(post))[0]?.status).toBe(ApprovalStatus.ChangesRequested);
  });

  it('link mágico indisponível: versão antiga, revogado e vencido dizem o motivo e o próximo passo; token desconhecido é 404', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await signIn(s.gestor.id);
    const sent = await enviarPelaPagina(
      null,
      form({ postUlid: post.ulid, expectedVersion: '1', expectedStatus: 'draft' }),
    );
    const token = tokenOf(sent.ok ? (sent.data?.links[0]?.url ?? '') : '');
    // O post mudou depois do envio: o link é de uma versão antiga.
    await getDb().update(posts).set({ currentVersion: 2 }).where(eq(posts.id, post.id));

    anonymous('198.51.100.31');
    const html = await linkPage(token);
    expect(html).toContain('Este link não está mais válido');
    expect(html).toContain(MAGIC_LINK_REASONS.stale_version);
    expect(html).toContain(APPROVAL_MESSAGES.unavailableNext);
    // Sem botão para o login (o cliente não tem conta).
    expect(html).not.toContain('/login');

    expect(await httpError(linkPage('a'.repeat(64)))).toBe(404);
    expect(await httpError(linkPage('curto'))).toBe(404);
  });

  it('link mágico: a 11ª requisição da hora mostra "Muitas tentativas" falando em até uma hora (APROVACAO-106, APROVACAO-322)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await signIn(s.gestor.id);
    const sent = await enviarPelaPagina(
      null,
      form({ postUlid: post.ulid, expectedVersion: '1', expectedStatus: 'draft' }),
    );
    const token = tokenOf(sent.ok ? (sent.data?.links[0]?.url ?? '') : '');

    anonymous('198.51.100.44');
    for (let i = 0; i < RATE_LIMITS.magicLink.max; i++) {
      await linkPage(i % 2 === 0 ? token : 'b'.repeat(64)).catch(() => undefined);
    }
    const html = await linkPage(token);
    expect(html).toContain('data-testid="link-throttled"');
    expect(html).toContain('até uma hora');
  });

  it('abrir e decidir contam um uso e uma requisição da hora cada (2, sem a leitura de volta); a 11ª requisição é barrada (TELAS-244, APROVACAO-190)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await signIn(s.gestor.id);
    const sent = await enviarPelaPagina(
      null,
      form({ postUlid: post.ulid, expectedVersion: '1', expectedStatus: 'draft' }),
    );
    const token = tokenOf(sent.ok ? (sent.data?.links[0]?.url ?? '') : '');

    anonymous('198.51.100.61');
    expect(await linkPage(token)).toContain('Aprovar post');
    const decided = await decidirPorLink(
      token,
      null,
      form({ postUlid: post.ulid, decision: ApprovalStatus.Approved }),
    );
    // A tela decidida sai do retorno da ação: nenhuma leitura a mais.
    expect(decided).toMatchObject({ ok: true, data: { statusLabel: 'Aprovado' } });
    expect((await linksOf(post))[0]?.usedCount).toBe(2);
    // 2 das 10 requisições da hora foram usadas: mais 8 passam, a seguinte não.
    for (let i = 0; i < RATE_LIMITS.magicLink.max - 2; i++) {
      expect(await linkPage(token)).not.toContain('data-testid="link-throttled"');
    }
    expect(await linkPage(token)).toContain('data-testid="link-throttled"');
    expect((await linksOf(post))[0]?.usedCount).toBe(2 + RATE_LIMITS.magicLink.max - 2);
  });

  it('link de lote: lista os pendentes do cliente com "Aprovar este" (TELAS-186)', async () => {
    const s = await approvalScenario();
    const first = await readyPost(s.client.id, s.account.id, { caption: 'Primeiro do lote' });
    const second = await readyPost(s.client.id, s.account.id, { caption: 'Segundo do lote' });
    await createPost({ clientId: s.client.id, caption: 'Rascunho fora do lote' });
    await signIn(s.gestor.id);
    for (const post of [first, second]) {
      await enviarPelaPagina(
        null,
        form({ postUlid: post.ulid, expectedVersion: '1', expectedStatus: 'draft' }),
      );
    }
    const issued = await issueBatchLink(getDb(), {
      clientId: s.client.id,
      recipient: s.approver ?? null,
      createdBy: s.gestor.id,
      deadlineHours: 48,
      now: new Date(),
    });

    anonymous('198.51.100.52');
    const html = markup(
      await MagicLinkBatchPage({ params: Promise.resolve({ token: issued.token }) }),
    );
    expect(html).toContain('2 aguardando você');
    expect(html).toContain('Primeiro do lote');
    expect(html).toContain('Segundo do lote');
    expect(html).not.toContain('Rascunho fora do lote');
    expect(html.split('Aprovar este')).toHaveLength(3);
    // Cada "Aprovar este" leva a versão que o cartão mostra (B-10).
    expect(html.match(/name="expectedVersion" value="1"/g)).toHaveLength(2);
  });

  it('reemitir link de lote: o retorno fala dos links de lote no cliente, não "deste post" (B-13)', async () => {
    const s = await approvalScenario();
    const named = await issueBatchLink(getDb(), {
      clientId: s.client.id,
      recipient: { email: s.approver?.email ?? '', name: 'Marcos da Acme' },
      createdBy: s.gestor.id,
      deadlineHours: 48,
      now: new Date(),
    });
    const avulso = await issueBatchLink(getDb(), {
      clientId: s.client.id,
      recipient: null,
      createdBy: s.gestor.id,
      deadlineHours: 48,
      now: new Date(),
    });
    await signIn(s.gestor.id);
    const first = await reemitirLink(named.link.ulid);
    expect(first).toMatchObject({
      ok: true,
      message:
        'Link de lote novo emitido; os links de lote anteriores desta pessoa neste cliente deixaram de valer. Copie o link abaixo ou mande por WhatsApp.',
    });
    const second = await reemitirLink(avulso.link.ulid);
    expect(second).toMatchObject({
      ok: true,
      message:
        'Link de lote avulso novo emitido; os links de lote avulsos anteriores deste cliente deixaram de valer. Copie o link abaixo ou mande por WhatsApp.',
    });
    for (const result of [first, second]) {
      expect(result.ok && result.message).not.toContain('post');
    }
  });

  it('reemitir link só com nome (dado importado do Laravel): o novo leva o nome, só os links dessa pessoa caem, o avulso continua valendo e o retorno é o de pessoa (LT-01)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await signIn(s.gestor.id);
    // O envio emite o link por e-mail do aprovador do cliente (Marcos).
    await enviarPelaPagina(
      null,
      form({ postUlid: post.ulid, expectedVersion: '1', expectedStatus: 'draft' }),
    );
    const sent = await reloadPost(post);
    const issue = (recipient: { email: string | null; name: string | null } | null) =>
      issuePostLink(getDb(), {
        post: sent,
        recipient,
        createdBy: s.gestor.id,
        deadlineHours: 48,
        now: new Date(),
      });
    // Dois links da Ana (nome, sem e-mail), um da Bia e um avulso de verdade.
    const ana = await issue({ email: null, name: 'Ana' });
    const anaAgain = await issue({ email: null, name: 'Ana' });
    const bia = await issue({ email: null, name: 'Bia' });
    const avulso = await issue(null);
    const mailsBefore = mailsTo(s.approver?.email ?? '').length;

    const result = await reemitirLink(ana.link.ulid);
    expect(result).toMatchObject({ ok: true, message: APPROVAL_MESSAGES.linkReissued });
    expect(result.ok && result.data?.links).toEqual([
      expect.objectContaining({ recipientName: 'Ana', recipientEmail: null }),
    ]);
    const validOf = async () =>
      (await linksOf(post)).map((link) => ({
        id: link.id,
        ulid: link.ulid,
        name: link.recipientName,
        email: link.recipientEmail,
        valid: link.revokedAt === null,
      }));
    const after = await validOf();
    const fresh = after.at(-1);
    expect(fresh).toMatchObject({ name: 'Ana', email: null, valid: true });
    expect(after.filter((link) => link.valid).map((link) => link.name)).toEqual([
      'Marcos da Acme',
      'Bia',
      null,
      'Ana',
    ]);
    for (const old of [ana, anaAgain]) {
      expect(after.find((link) => link.id === old.link.id)?.valid).toBe(false);
    }
    expect(after.find((link) => link.id === bia.link.id)?.valid).toBe(true);
    expect(after.find((link) => link.id === avulso.link.id)?.valid).toBe(true);
    // Sem e-mail, nada vai por e-mail.
    expect(mailsTo(s.approver?.email ?? '').length).toBe(mailsBefore);

    // Reemitir de novo, pelo link novo da Ana: continua dela, o avulso segue valendo.
    const again = await reemitirLink(fresh?.ulid ?? '');
    expect(again).toMatchObject({ ok: true, message: APPROVAL_MESSAGES.linkReissued });
    const last = await validOf();
    expect(last.filter((link) => link.valid).map((link) => link.name)).toEqual([
      'Marcos da Acme',
      'Bia',
      null,
      'Ana',
    ]);
    expect(last.find((link) => link.id === fresh?.id)?.valid).toBe(false);
    expect(last.find((link) => link.id === avulso.link.id)?.valid).toBe(true);
  });

  it('reemitir link de lote só com nome: o novo leva o nome, só os links de lote dessa pessoa no cliente caem e o retorno é o de pessoa (LT-01)', async () => {
    const s = await approvalScenario();
    const other = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    const issue = (clientId: number, name: string | null) =>
      issueBatchLink(getDb(), {
        clientId,
        recipient: name === null ? null : { email: null, name },
        createdBy: s.gestor.id,
        deadlineHours: 48,
        now: new Date(),
      });
    const ana = await issue(s.client.id, 'Ana');
    const bia = await issue(s.client.id, 'Bia');
    const avulso = await issue(s.client.id, null);
    // A Ana de outro cliente não é alcançada (o grupo do lote é o cliente).
    const anaElsewhere = await issue(other.client.id, 'Ana');
    await signIn(s.gestor.id);

    const result = await reemitirLink(ana.link.ulid);
    expect(result).toMatchObject({ ok: true, message: APPROVAL_MESSAGES.linkReissuedBatch });
    expect(result.ok && result.data?.links).toEqual([
      expect.objectContaining({ recipientName: 'Ana', recipientEmail: null }),
    ]);
    const batch = await getDb()
      .select()
      .from(approvalLinks)
      .where(isNull(approvalLinks.postId))
      .orderBy(asc(approvalLinks.id));
    const state = batch.map((link) => ({
      id: link.id,
      client: link.clientId,
      name: link.recipientName,
      email: link.recipientEmail,
      valid: link.revokedAt === null,
    }));
    expect(state).toEqual([
      { id: ana.link.id, client: s.client.id, name: 'Ana', email: null, valid: false },
      { id: bia.link.id, client: s.client.id, name: 'Bia', email: null, valid: true },
      { id: avulso.link.id, client: s.client.id, name: null, email: null, valid: true },
      { id: anaElsewhere.link.id, client: other.client.id, name: 'Ana', email: null, valid: true },
      { id: expect.any(Number), client: s.client.id, name: 'Ana', email: null, valid: true },
    ]);
  });
});
