import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { createPostComment } from '@/server/modules/approvals/actions/comment';
import { decideFromPortal } from '@/server/modules/approvals/actions/decide';
import { getPortalHome, getPortalPost, getPortalReports } from '@/server/modules/portal/queries';
import { PostStatus, RoleName } from '@/shared/enums';
import { QUEUE_MESSAGES } from '@/shared/rules/approval-queue';
import { approvalScenario, commentsOf, reloadPost } from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createApproval,
  createClient,
  createComment,
  createPost,
  createSocialAccount,
  createUser,
} from '../../helpers/factories';

/**
 * Portal do cliente (passo D2): "Seu painel", a página do post e os
 * relatórios — o escopo do cliente, o que ele enxerga (sem rascunho, sem
 * revisão interna, sem comentário interno), o isolamento por ULID e os
 * estados sem dado.
 */

const NOW = new Date('2026-03-10T15:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

describe('Seu painel (APROVACAO-067, APROVACAO-132 a APROVACAO-135)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('aguardando por data (sem data primeiro), prazo só da versão atual, próximas publicações e publicados no mês', async () => {
    const s = await approvalScenario();
    const other = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');
    const later = await createPost({
      clientId: s.client.id,
      state: 'awaitingClient',
      scheduledAt: at(72),
      caption: 'Post de quinta',
    });
    const noDate = await createPost({
      clientId: s.client.id,
      state: 'awaitingClient',
      scheduledAt: null,
      caption: '',
    });
    await createApproval({ post: later, dueAt: at(30) });
    // Pedido de versão antiga (editado depois): não conta para o prazo (APROVACAO-192).
    const edited = await createPost({
      clientId: s.client.id,
      state: 'awaitingClient',
      currentVersion: 2,
      scheduledAt: at(96),
    });
    await createApproval({ post: { ...edited, currentVersion: 1 }, dueAt: at(2) });
    // De outro cliente e em revisão interna: fora.
    await createPost({ clientId: other.client.id, state: 'awaitingClient' });
    await createPost({ clientId: s.client.id, state: 'inReview' });
    // Próximas: aprovados e agendados com data futura, 7 deles (a lista mostra 6).
    for (let i = 1; i <= 7; i++) {
      await createPost({ clientId: s.client.id, state: 'scheduled', scheduledAt: at(i * 24) });
    }
    await createPost({ clientId: s.client.id, state: 'approved', scheduledAt: at(-24) });
    // Publicados: dois em março no fuso de São Paulo (um deles às 23h do dia 31 em UTC-3,
    // já 1º de abril em UTC), um em fevereiro.
    await createPost({
      clientId: s.client.id,
      state: 'published',
      publishedAt: new Date('2026-03-02T12:00:00Z'),
    });
    await createPost({
      clientId: s.client.id,
      state: 'published',
      publishedAt: new Date('2026-03-01T02:00:00Z'),
    });

    const home = await getPortalHome(approver, NOW);
    expect(home.awaiting.map((item) => item.postUlid)).toEqual([
      noDate.ulid,
      later.ulid,
      edited.ulid,
    ]);
    expect(home.awaitingTitle).toBe('3 posts aguardam sua aprovação');
    expect(home.awaiting[0]).toMatchObject({
      captionExcerpt: 'Sem legenda',
      metaLine: 'Imagem no feed · data a combinar',
      href: `/portal/posts/${noDate.ulid}`,
      clientName: null,
    });
    expect(home.awaiting[1]?.metaLine).toBe('Imagem no feed · previsto para 13/03/2026 12:00');
    expect(home.deadlineLine).toBe('O prazo mais próximo é 11/03/2026 18:00.');
    expect(home.upcoming).toHaveLength(6);
    expect(home.upcomingCount).toBe(7);
    // 02/03 12:00 UTC é março; 01/03 02:00 UTC é 28/02 23:00 em São Paulo: fevereiro.
    expect(home.publishedThisMonth).toBe(1);
    expect(home.monthLabel).toBe('março de 2026');
    expect(home.approvalsHref).toBe('/portal/aprovacoes');
    expect(home.canDecide).toBe(true);
  });

  it('publicados no mês na virada: às 23h de 31/01 em São Paulo (já 01/02 em UTC) conta janeiro inteiro (TELAS-224)', async () => {
    const s = await approvalScenario();
    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');
    // Janeiro no fuso de São Paulo (UTC−3): começo, meio e fim do mês.
    for (const publishedAt of [
      '2027-01-01T03:00:00Z',
      '2027-01-20T15:00:00Z',
      '2027-02-01T01:30:00Z',
    ]) {
      await createPost({
        clientId: s.client.id,
        state: 'published',
        publishedAt: new Date(publishedAt),
      });
    }
    // Fora de janeiro local: 31/12 23:59 e 01/02 00:00 em São Paulo.
    for (const publishedAt of ['2027-01-01T02:59:00Z', '2027-02-01T03:00:00Z']) {
      await createPost({
        clientId: s.client.id,
        state: 'published',
        publishedAt: new Date(publishedAt),
      });
    }
    const lateJanuary = await getPortalHome(approver, new Date('2027-02-01T02:00:00Z'));
    expect(lateJanuary.monthLabel).toBe('janeiro de 2027');
    expect(lateJanuary.publishedThisMonth).toBe(3);
    // Fuso adiantado (Tóquio, UTC+9): às 08h de 01/02 locais ainda é 31/01 em UTC.
    const tokyo = await approvalScenario({ client: { name: 'Tóquio', timezone: 'Asia/Tokyo' } });
    const tokyoApprover = tokyo.ctx.approver;
    if (tokyoApprover === null) throw new Error('sem aprovador');
    for (const publishedAt of ['2027-01-31T15:00:00Z', '2027-01-31T14:59:00Z']) {
      await createPost({
        clientId: tokyo.client.id,
        state: 'published',
        publishedAt: new Date(publishedAt),
      });
    }
    const earlyFebruary = await getPortalHome(tokyoApprover, new Date('2027-01-31T23:00:00Z'));
    expect(earlyFebruary.monthLabel).toBe('fevereiro de 2027');
    expect(earlyFebruary.publishedThisMonth).toBe(1);
  });

  it('publicados no mês com clientes em fusos diferentes: cada cliente conta o próprio mês e a dica diz qual mês conta para quem', async () => {
    const saoPaulo = await createClient({ name: 'Acme Café', timezone: 'America/Sao_Paulo' });
    const tokyo = await createClient({ name: 'Tóquio', timezone: 'Asia/Tokyo' });
    // O primeiro vínculo (São Paulo) dá o rótulo; Tóquio já está em fevereiro.
    const both = await contextFor(
      await createUser({ role: RoleName.ClientAdmin, clients: [saoPaulo, tokyo] }),
    );
    const onlySaoPaulo = await contextFor(
      await createUser({ role: RoleName.ClientAdmin, clients: [saoPaulo] }),
    );
    // 31/01 20:00 em São Paulo; 01/02 08:00 em Tóquio.
    const now = new Date('2027-01-31T23:00:00Z');
    for (const [clientId, publishedAt] of [
      [saoPaulo.id, '2027-01-20T15:00:00Z'], // janeiro em São Paulo: conta
      [tokyo.id, '2027-01-31T15:00:00Z'], // 01/02 00:00 em Tóquio: fevereiro, conta
      [tokyo.id, '2027-01-31T14:59:00Z'], // 31/01 23:59 em Tóquio: janeiro, já não conta
    ] as const) {
      await createPost({ clientId, state: 'published', publishedAt: new Date(publishedAt) });
    }

    const home = await getPortalHome(both, now);
    expect(home.monthLabel).toBe('janeiro de 2027');
    expect(home.publishedThisMonth).toBe(2);
    expect(home.monthHint).toBe(
      'janeiro de 2027; fevereiro de 2027 para Tóquio, no fuso do cliente',
    );

    // Um cliente só (ou todos no mesmo mês): a dica é só o mês.
    const single = await getPortalHome(onlySaoPaulo, now);
    expect(single.publishedThisMonth).toBe(1);
    expect(single.monthHint).toBe('janeiro de 2027');
  });

  it('prazo vencido diz que venceu; o visualizador lê a faixa sem "sua" (APROVACAO-195, APROVACAO-331)', async () => {
    const s = await approvalScenario();
    const post = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    await createApproval({ post, dueAt: at(-5) });
    const viewer = await getPortalHome(s.ctx.viewer, NOW);
    expect(viewer.awaitingTitle).toBe('1 post aguarda aprovação');
    expect(viewer.canDecide).toBe(false);
    expect(viewer.deadlineLine).toBe(
      'Um prazo já venceu em 10/03/2026 07:00: decida assim que puder.',
    );
  });

  it('sem cliente vinculado: tudo vazio, sem erro e sem indicador com zero inventado (TELAS-404)', async () => {
    const lonely = await contextFor(await createUser({ role: RoleName.ClientAdmin }));
    const home = await getPortalHome(lonely, NOW);
    expect(home).toMatchObject({
      hasClients: false,
      awaiting: [],
      awaitingTitle: null,
      upcoming: [],
      upcomingCount: null,
      publishedThisMonth: null,
    });
  });

  it('dois clientes: a união, com o nome do cliente em cada item (APROVACAO-211)', async () => {
    const a = await createClient({ name: 'Alfa' });
    const b = await createClient({ name: 'Beta' });
    const user = await contextFor(
      await createUser({ role: RoleName.ClientAdmin, clients: [a, b] }),
    );
    await createPost({ clientId: a.id, state: 'awaitingClient', scheduledAt: at(1) });
    await createPost({ clientId: b.id, state: 'awaitingClient', scheduledAt: at(2) });
    const home = await getPortalHome(user, NOW);
    expect(home.awaiting.map((item) => item.clientName)).toEqual(['Alfa', 'Beta']);
  });
});

describe('Post para revisão (APROVACAO-136, APROVACAO-137, APROVACAO-242, APROVACAO-243)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('abre o post do próprio cliente com a conversa sem os internos; outro cliente → 403', async () => {
    const s = await approvalScenario();
    const other = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');
    const account = await createSocialAccount({ clientId: s.client.id, username: 'acme.loja' });
    const post = await createPost({
      clientId: s.client.id,
      state: 'awaitingClient',
      socialAccountId: account.id,
      caption: 'Linha 1\nLinha 2',
      scheduledAt: new Date('2026-04-10T21:00:00Z'),
    });
    await createApproval({ post });
    await createComment({ post, internal: true, body: 'SEGREDO DA AGENCIA' });
    await createComment({ post, body: 'Recado para o cliente' });

    const page = await getPortalPost(approver, post.ulid);
    expect(page).toMatchObject({
      caption: 'Linha 1\nLinha 2',
      scheduledLine: 'previsto para 10/04/2026 18:00',
      metaLine: 'Imagem no feed · @acme.loja',
      statusLabel: 'Aguardando cliente',
      decideHref: `/portal/aprovacoes?post=${post.ulid}#post-${post.ulid}`,
      waitingNote: null,
      canComment: true,
    });
    expect(page.comments.map((comment) => comment.body)).toEqual(['Recado para o cliente']);
    // O visualizador vê, sem o caminho para decidir.
    expect((await getPortalPost(s.ctx.viewer, post.ulid)).decideHref).toBeNull();

    const foreign = await createPost({ clientId: other.client.id, state: 'awaitingClient' });
    await expect(getPortalPost(approver, foreign.ulid)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getPortalPost(approver, '01J0000000000000000000000Z')).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('rascunho e revisão interna → 404; sem data e sem conta, os textos de reserva (APROVACAO-314, APROVACAO-328)', async () => {
    const s = await approvalScenario();
    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');
    for (const state of ['draft', 'inReview'] as const) {
      const hidden = await createPost({ clientId: s.client.id, state });
      await expect(getPortalPost(approver, hidden.ulid)).rejects.toBeInstanceOf(NotFoundError);
    }
    const bare = await createPost({
      clientId: s.client.id,
      state: 'approved',
      scheduledAt: null,
      caption: null,
    });
    const page = await getPortalPost(approver, bare.ulid);
    expect(page).toMatchObject({
      scheduledLine: 'data a combinar',
      caption: 'Sem legenda.',
      metaLine: 'Imagem no feed · conta a definir',
      decideHref: null,
    });
    // Aguardando sem pedido: explica que falta a equipe reenviar (APROVACAO-285).
    const noRequest = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    expect((await getPortalPost(approver, noRequest.ulid)).waitingNote).toBe(
      QUEUE_MESSAGES.waitingResendPortal,
    );
    // O visualizador não recebe o e-mail do pedido: o texto não o promete.
    expect((await getPortalPost(s.ctx.viewer, noRequest.ulid)).waitingNote).toBe(
      QUEUE_MESSAGES.waitingResendPortalViewer,
    );
  });

  it('o cliente não comenta em rascunho nem em revisão interna (404); a agência comenta', async () => {
    const s = await approvalScenario();
    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');
    for (const state of ['draft', 'inReview'] as const) {
      const hidden = await createPost({ clientId: s.client.id, state });
      await expect(
        createPostComment(approver, { postUlid: hidden.ulid, body: 'Vi pelo link antigo' }),
      ).rejects.toBeInstanceOf(NotFoundError);
      await expect(
        createPostComment(s.ctx.viewer, { postUlid: hidden.ulid, body: 'Também vi' }),
      ).rejects.toBeInstanceOf(NotFoundError);
      expect(await commentsOf(hidden)).toHaveLength(0);
      await createPostComment(s.ctx.gestor, { postUlid: hidden.ulid, body: 'Ajuste interno' });
      expect(await commentsOf(hidden)).toHaveLength(1);
    }
    // Visualizador comenta num post que vê (comments.create, APROVACAO-089).
    const visible = await createPost({ clientId: s.client.id, status: PostStatus.Rejected });
    await createPostComment(s.ctx.viewer, { postUlid: visible.ulid, body: 'Concordo' });
    expect((await commentsOf(visible))[0]?.isInternal).toBe(false);
  });
});

describe('cliente arquivado no portal (PORTAL-ARQUIVADO-404)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('quem tinha vínculo recebe 404 (a página mostra o 404 do portal; a decisão e o comentário, "Este perfil não está mais ativo"); quem não tinha continua com o 403', async () => {
    const s = await approvalScenario();
    const other = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    const post = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    await createApproval({ post });
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, s.client.id));
    // Contexto novo, montado depois do arquivamento: o cliente já saiu dos clientes do usuário.
    const approver = await contextFor(s.approver ?? s.gestor);
    const viewer = await contextFor(s.viewer);
    expect(approver.accessibleClientIds).toEqual([]);

    const archived = { message: QUEUE_MESSAGES.portalArchivedClient };
    await expect(getPortalPost(approver, post.ulid)).rejects.toThrow(NotFoundError);
    await expect(getPortalPost(approver, post.ulid)).rejects.toMatchObject(archived);
    await expect(getPortalPost(viewer, post.ulid)).rejects.toMatchObject(archived);
    await expect(
      decideFromPortal(approver, { postUlid: post.ulid, decision: 'approved' }, NOW),
    ).rejects.toMatchObject({ ...archived, status: 404 });
    await expect(
      createPostComment(approver, { postUlid: post.ulid, body: 'Ainda dá?' }),
    ).rejects.toMatchObject({ ...archived, status: 404 });
    expect((await reloadPost(post)).status).toBe(PostStatus.AwaitingClient);
    expect(await commentsOf(post)).toEqual([]);

    // Quem nunca foi do cliente arquivado não descobre nada: o 403 genérico da policy.
    const outsider = other.ctx.approver;
    if (outsider === null) throw new Error('sem aprovador');
    await expect(getPortalPost(outsider, post.ulid)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      decideFromPortal(outsider, { postUlid: post.ulid, decision: 'approved' }, NOW),
    ).rejects.toBeInstanceOf(ForbiddenError);
    // A equipe da agência vinculada fica com o 403 (a frase manda falar com a agência).
    await expect(
      createPostComment(await contextFor(s.gestor), { postUlid: post.ulid, body: 'Nota' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('Relatórios do portal (APROVACAO-138)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('`reports.view`: aprovador e visualizador abrem; sem papel → 403; sem cliente, o estado próprio', async () => {
    const s = await approvalScenario();
    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');
    expect(await getPortalReports(approver)).toEqual({ clientName: 'Acme Café' });
    expect(await getPortalReports(s.ctx.viewer)).toEqual({ clientName: 'Acme Café' });
    const lonely = await contextFor(await createUser({ role: RoleName.ClientViewer }));
    expect(await getPortalReports(lonely)).toEqual({ clientName: null });
    const nobody = await contextFor(
      await createUser({
        role: null,
        type: 'client',
        clients: [{ client: s.client, role: RoleName.ClientViewer }],
      }),
    );
    await expect(getPortalReports(nobody)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
