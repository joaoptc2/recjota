import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { clients, clientUser, posts } from '@/server/db/schema';
import { type DomainError, ForbiddenError, NotFoundError } from '@/server/lib/errors';
import {
  approveAllPending,
  decideByMagicLink,
  decideFromPortal,
} from '@/server/modules/approvals/actions/decide';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { getApprovalQueue } from '@/server/modules/approvals/queue';
import { ApprovalStatus, DecisionChannel, PostStatus, RoleName } from '@/shared/enums';
import { QUEUE_MESSAGES } from '@/shared/rules/approval-queue';
import { APPROVAL_ROLE_MESSAGES } from '@/shared/rules/approval-roles';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import {
  approvalScenario,
  approvalsOf,
  readyPost,
  reloadPost,
  tokenOf,
} from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createApproval,
  createClient,
  createClientSettings,
  createComment,
  createPost,
  createUser,
} from '../../helpers/factories';
import { holdLock, settle, waitForLockWaiters } from '../../helpers/locks';
import { mailsTo, useInlineMail } from '../../helpers/mail';

/**
 * Fila de aprovação (painel e portal, passo D2): as consultas por papel e
 * cliente, os filtros e a ordem, o pedido da versão atual em cada cartão,
 * o que o cliente enxerga, a decisão pelo portal (canal, versão da tela,
 * isolamento) e o "Aprovar todos" com as versões da tela.
 */

const NOW = new Date('2026-03-10T15:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const at = (days: number) => new Date(NOW.getTime() + days * 24 * HOUR);

function ulidsOf(page: { cards: Array<{ postUlid: string }> }): string[] {
  return page.cards.map((card) => card.postUlid);
}

async function owner() {
  return contextFor(await createUser({ role: RoleName.Owner }));
}

describe('fila da agência: papel, cliente, filtros e ordem', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('gestor vê só os clientes dele; owner vê todos; o seletor filtra; alheio → 403, inexistente → 404 (APROVACAO-102)', async () => {
    const acme = await approvalScenario();
    const bonsai = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    const mine = await createPost({ clientId: acme.client.id, state: 'awaitingClient' });
    const theirs = await createPost({ clientId: bonsai.client.id, state: 'awaitingClient' });

    const gestor = await getApprovalQueue(acme.ctx.gestor, 'agency', {}, NOW);
    expect(ulidsOf(gestor)).toEqual([mine.ulid]);
    // Com um cliente só, a fila abre nele (como o calendário e as tarefas).
    expect(gestor.client?.ulid).toBe(acme.client.ulid);
    expect(gestor.clientOptions).toHaveLength(1);

    const ownerCtx = await owner();
    const all = await getApprovalQueue(ownerCtx, 'agency', {}, NOW);
    expect(new Set(ulidsOf(all))).toEqual(new Set([mine.ulid, theirs.ulid]));
    expect(all.client).toBeNull();
    expect(all.cards.every((card) => card.clientName !== null)).toBe(true);

    const filtered = await getApprovalQueue(
      ownerCtx,
      'agency',
      { cliente: bonsai.client.ulid, filtro: 'ajustes' },
      NOW,
    );
    expect(filtered.client?.name).toBe('Bonsai Studio');
    expect(filtered.clientSelectorKeep).toEqual({ filtro: 'ajustes' });
    // Os links dos filtros mantêm o cliente escolhido.
    expect(filtered.filters.find((f) => f.value === 'pendentes')?.href).toBe(
      `/painel/aprovacoes?cliente=${bonsai.client.ulid}`,
    );
    const pending = await getApprovalQueue(
      ownerCtx,
      'agency',
      { cliente: bonsai.client.ulid },
      NOW,
    );
    expect(ulidsOf(pending)).toEqual([theirs.ulid]);

    await expect(
      getApprovalQueue(acme.ctx.gestor, 'agency', { cliente: bonsai.client.ulid }, NOW),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      getApprovalQueue(ownerCtx, 'agency', { cliente: '01J0000000000000000000000Z' }, NOW),
    ).rejects.toBeInstanceOf(NotFoundError);
    // Malformado: visão agregada, nunca erro.
    expect(
      ulidsOf(await getApprovalQueue(ownerCtx, 'agency', { cliente: 'abc' }, NOW)),
    ).toHaveLength(2);
  });

  it('filtros (APROVACAO-122), valor desconhecido = Pendentes (APROVACAO-204) e ordem por data com os sem data no fim (APROVACAO-123)', async () => {
    const s = await approvalScenario();
    const make = (state: Parameters<typeof createPost>[0]) =>
      createPost({ clientId: s.client.id, ...state });
    const awaitingLate = await make({ state: 'awaitingClient', scheduledAt: at(9) });
    const reviewEarly = await make({ state: 'inReview', scheduledAt: at(2) });
    const awaitingNoDate = await make({ state: 'awaitingClient', scheduledAt: null });
    const changes = await make({ status: PostStatus.ChangesRequested });
    const rejected = await make({ status: PostStatus.Rejected });
    const approved = await make({ state: 'approved', scheduledAt: at(5) });
    const scheduled = await make({ state: 'scheduled', scheduledAt: at(3) });
    await make({ state: 'draft' });
    await make({ state: 'published' });
    await make({ state: 'failed' });

    const q = (filtro?: string) =>
      getApprovalQueue(s.ctx.gestor, 'agency', filtro === undefined ? {} : { filtro }, NOW);
    expect(ulidsOf(await q())).toEqual([reviewEarly.ulid, awaitingLate.ulid, awaitingNoDate.ulid]);
    expect(ulidsOf(await q('ajustes'))).toEqual([changes.ulid]);
    expect(ulidsOf(await q('reprovados'))).toEqual([rejected.ulid]);
    expect(ulidsOf(await q('prontos'))).toEqual([scheduled.ulid, approved.ulid]);
    const unknown = await q('tudo');
    expect(unknown.filter).toBe('pendentes');
    expect(unknown.filters.find((f) => f.current)?.label).toBe('Pendentes');
    expect(ulidsOf(unknown)).toEqual(ulidsOf(await q()));
    // Texto do cartão: tipo e data no fuso do cliente; sem data, "sem data".
    const noDate = (await q()).cards.find((card) => card.postUlid === awaitingNoDate.ulid);
    expect(noDate?.metaLine).toBe('Imagem no feed · sem data');
  });

  it('o pedido do cartão é o da versão atual: prazo, "prazo vencido", faixa e reenvio (APROVACAO-284, APROVACAO-285)', async () => {
    const s = await approvalScenario();
    const ownerCtx = await owner();
    // Pedido vencido da versão atual.
    const overdue = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    await createApproval({
      post: overdue,
      requestedAt: new Date(NOW.getTime() - 72 * HOUR),
      dueAt: new Date(NOW.getTime() - 24 * HOUR),
    });
    // Editado depois do pedido (v2): o pedido vencido é da v1 e não conta.
    const edited = await createPost({
      clientId: s.client.id,
      state: 'awaitingClient',
      currentVersion: 2,
    });
    await createApproval({
      post: { ...edited, currentVersion: 1 },
      requestedAt: new Date(NOW.getTime() - 72 * HOUR),
      dueAt: new Date(NOW.getTime() - 24 * HOUR),
    });

    const page = await getApprovalQueue(ownerCtx, 'agency', {}, NOW);
    const late = page.cards.find((card) => card.postUlid === overdue.ulid);
    const stale = page.cards.find((card) => card.postUlid === edited.ulid);
    expect(late).toMatchObject({
      overdue: true,
      dueLine: 'responder até 09/03/2026 12:00',
      sendLabel: 'Reenviar link',
      canDecide: true,
      waitingNote: null,
    });
    expect(stale).toMatchObject({
      overdue: false,
      dueLine: null,
      sendLabel: 'Enviar para aprovação',
      canDecide: false,
    });
    expect(stale?.waitingNote).toContain('sem pedido aberto');
    expect(page.overdueCount).toBe(1);
  });

  it('botões por papel: criador não envia; gestor envia e não decide; owner decide (APROVACAO-094, APROVACAO-095, APROVACAO-202)', async () => {
    const s = await approvalScenario();
    const post = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    await createApproval({ post });
    await createComment({ post, internal: true, body: 'Só a equipe' });
    await createComment({ post, body: 'Recado do cliente' });

    const criador = await getApprovalQueue(s.ctx.criador, 'agency', {}, NOW);
    expect(criador.cards[0]).toMatchObject({ sendLabel: null, canDecide: false });
    expect(criador.canCommentInternally).toBe(true);

    const gestor = await getApprovalQueue(s.ctx.gestor, 'agency', {}, NOW);
    expect(gestor.cards[0]).toMatchObject({ sendLabel: 'Reenviar link', canDecide: false });
    // A agência vê a conversa inteira, com a marca "interno".
    expect(gestor.cards[0]?.comments.map((c) => [c.body, c.isInternal])).toEqual([
      ['Recado do cliente', false],
      ['Só a equipe', true],
    ]);
    expect(gestor.approveAll).toBeNull();

    const ownerPage = await getApprovalQueue(await owner(), 'agency', {}, NOW);
    expect(ownerPage.cards[0]?.canDecide).toBe(true);
    // "Aprovar todos" é só do portal.
    expect(ownerPage.approveAll).toBeNull();
  });

  it('post aguardando o cliente sem pedido aberto: o texto manda reenviar só quem tem o botão; o criador é mandado avisar um gestor (B-18, APROVACAO-285)', async () => {
    const s = await approvalScenario();
    await createPost({ clientId: s.client.id, state: 'awaitingClient' });

    const criador = await getApprovalQueue(s.ctx.criador, 'agency', {}, NOW);
    expect(criador.cards[0]).toMatchObject({
      sendLabel: null,
      waitingNote: QUEUE_MESSAGES.waitingResendAgencyNoSend,
    });
    expect(criador.cards[0]?.waitingNote).toBe(
      'Este post voltou para o cliente sem pedido aberto (foi alterado depois de aprovado). Seu papel não envia para aprovação: avise um gestor para reenviar o link.',
    );
    const gestor = await getApprovalQueue(s.ctx.gestor, 'agency', {}, NOW);
    expect(gestor.cards[0]).toMatchObject({
      sendLabel: 'Enviar para aprovação',
      waitingNote: QUEUE_MESSAGES.waitingResendAgency,
    });
  });

  it('links emitidos no painel da agência, com Revogar e Reemitir, só para quem gere os links (APROVACAO-034, APROVACAO-092)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const gestor = await getApprovalQueue(s.ctx.gestor, 'agency', {}, NOW);
    expect(gestor.cards[0]?.links).toEqual([
      expect.objectContaining({
        recipientLabel: 'Marcos da Acme',
        usesLabel: '0/20 usos',
        unavailableReason: null,
        canRevoke: true,
        canReissue: true,
      }),
    ]);
    // O token nunca sai na lista.
    expect(JSON.stringify(gestor.cards[0]?.links)).not.toContain('/aprovar/');
    // O criador não gere links (approvals.request) e o portal nunca os mostra.
    expect((await getApprovalQueue(s.ctx.criador, 'agency', {}, NOW)).cards[0]?.links).toEqual([]);
    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');
    expect((await getApprovalQueue(approver, 'portal', {}, NOW)).cards[0]?.links).toEqual([]);
  });

  it('owner decide pela fila da agência: grava o usuário dele e o canal portal (APROVACAO-202)', async () => {
    const s = await approvalScenario();
    const ownerUser = await createUser({ role: RoleName.Owner, name: 'Ana Owner' });
    const post = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    await createApproval({ post });
    await decideFromPortal(
      await contextFor(ownerUser),
      { postUlid: post.ulid, decision: 'approved', expectedVersion: 1 },
      NOW,
    );
    expect((await approvalsOf(post))[0]).toMatchObject({
      status: ApprovalStatus.Approved,
      decidedBy: ownerUser.id,
      decidedByName: 'Ana Owner',
      decidedVia: DecisionChannel.Portal,
    });
  });

  it('revisão interna: "Enviar ao cliente" e, de ajustes, "Enviar para revisão interna"; reprovado sem envio (APROVACAO-308)', async () => {
    const s = await approvalScenario();
    await createClientSettings(s.client, { internalReviewRequired: true });
    const review = await createPost({ clientId: s.client.id, state: 'inReview' });
    const changes = await createPost({
      clientId: s.client.id,
      status: PostStatus.ChangesRequested,
    });
    const rejected = await createPost({ clientId: s.client.id, status: PostStatus.Rejected });
    const pending = await getApprovalQueue(s.ctx.gestor, 'agency', {}, NOW);
    expect(pending.cards.find((c) => c.postUlid === review.ulid)?.sendLabel).toBe(
      'Enviar ao cliente',
    );
    const withChanges = await getApprovalQueue(s.ctx.gestor, 'agency', { filtro: 'ajustes' }, NOW);
    expect(withChanges.cards.find((c) => c.postUlid === changes.ulid)?.sendLabel).toBe(
      'Enviar para revisão interna',
    );
    const rejectedPage = await getApprovalQueue(
      s.ctx.gestor,
      'agency',
      { filtro: 'reprovados' },
      NOW,
    );
    expect(rejectedPage.cards.find((c) => c.postUlid === rejected.ulid)?.sendLabel).toBeNull();
  });

  it('post excluído e cliente arquivado ficam fora da fila; sem clientes, o estado vazio', async () => {
    const s = await approvalScenario();
    await createPost({ clientId: s.client.id, state: 'awaitingClient', deletedAt: NOW });
    const archived = await createClient({ name: 'Arquivado', deletedAt: NOW });
    await createPost({ clientId: archived.id, state: 'awaitingClient' });
    const ownerPage = await getApprovalQueue(await owner(), 'agency', {}, NOW);
    expect(ownerPage.cards).toHaveLength(0);

    const lonely = await contextFor(await createUser({ role: RoleName.Gestor }));
    const empty = await getApprovalQueue(lonely, 'agency', {}, NOW);
    expect(empty.hasClients).toBe(false);
    expect(empty.cards).toEqual([]);
  });
});

describe('fila do portal: o que o cliente vê', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('só o próprio cliente, sem rascunho nem revisão interna; conversa sem internos e com o autor de reserva "Convidado" (APROVACAO-103, APROVACAO-201, APROVACAO-222, TELAS-378)', async () => {
    const s = await approvalScenario();
    const other = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    const awaiting = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    await createApproval({ post: awaiting });
    await createPost({ clientId: s.client.id, state: 'inReview' });
    await createPost({ clientId: s.client.id, state: 'draft' });
    await createPost({ clientId: other.client.id, state: 'awaitingClient' });
    await createComment({ post: awaiting, internal: true, body: 'SEGREDO DA AGENCIA' });
    await createComment({
      post: awaiting,
      body: 'Recado para o cliente',
      createdAt: new Date('2026-12-01T10:00:00Z'),
    });
    await createComment({
      post: awaiting,
      body: 'Recado de quem abriu o link',
      guestName: 'Visitante do link',
      createdAt: new Date('2026-12-01T09:00:00Z'),
    });

    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');
    const page = await getApprovalQueue(approver, 'portal', {}, NOW);
    expect(ulidsOf(page)).toEqual([awaiting.ulid]);
    const [card] = page.cards;
    expect(card?.comments.map((c) => c.body)).toEqual([
      'Recado para o cliente',
      'Recado de quem abriu o link',
    ]);
    // Autor: nome do usuário, senão o do convidado, senão "Convidado" (Comment::authorName,
    // TELAS-378).
    expect(card?.comments.map((c) => c.authorName)).toEqual(['Convidado', 'Visitante do link']);
    expect(card).toMatchObject({ clientName: null, postHref: null, sendLabel: null });
    expect(card?.canDecide).toBe(true);
    expect(page.canCommentInternally).toBe(false);
    expect(page.overdueCount).toBe(0);
    // "Aprovar todos": aprovador, "Pendentes", com os posts e versões da tela.
    expect(page.approveAll).toEqual([{ postUlid: awaiting.ulid, version: 1 }]);
    expect(
      (await getApprovalQueue(approver, 'portal', { filtro: 'ajustes' }, NOW)).approveAll,
    ).toBe(null);

    const viewer = await getApprovalQueue(s.ctx.viewer, 'portal', {}, NOW);
    expect(viewer.viewerOnly).toBe(true);
    expect(viewer.approveAll).toBeNull();
    expect(viewer.cards[0]?.canDecide).toBe(false);
    // Fase 5 (A.6, FA.5): o visualizador revisa por padrão; a faixa diz quem decide.
    expect(viewer.cards[0]?.waitingNote).toBe(
      APPROVAL_ROLE_MESSAGES.portalReviewerBanner([s.approver?.name ?? '']),
    );
    expect(viewer.cards[0]?.canComment).toBe(true);
  });

  it('usuário com dois clientes vê a união, com o nome do cliente no cartão (APROVACAO-211)', async () => {
    const a = await createClient({ name: 'Alfa' });
    const b = await createClient({ name: 'Beta' });
    const both = await contextFor(
      await createUser({ role: RoleName.ClientAdmin, clients: [a, b] }),
    );
    await createPost({ clientId: a.id, state: 'awaitingClient', scheduledAt: at(1) });
    await createPost({ clientId: b.id, state: 'awaitingClient', scheduledAt: at(2) });
    const page = await getApprovalQueue(both, 'portal', {}, NOW);
    expect(page.cards.map((card) => card.clientName)).toEqual(['Alfa', 'Beta']);
  });

  it('"Aprovar todos" só aparece com algo a decidir (no Laravel aparecia e respondia "Nada pendente", APROVACAO-296); sem cliente, a lista vazia (TELAS-404)', async () => {
    const s = await approvalScenario();
    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');
    // Aguardando sem pedido da versão atual: aparece, mas não se decide.
    await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    const page = await getApprovalQueue(approver, 'portal', {}, NOW);
    expect(page.cards).toHaveLength(1);
    expect(page.cards[0]?.canDecide).toBe(false);
    expect(page.cards[0]?.waitingNote).toBe(QUEUE_MESSAGES.waitingResendPortal);
    expect(page.approveAll).toBeNull();
    // O visualizador nunca recebe o e-mail do pedido (vai só para client_admin no vínculo):
    // o texto não promete o e-mail a ele.
    const viewerPage = await getApprovalQueue(s.ctx.viewer, 'portal', {}, NOW);
    expect(viewerPage.cards[0]?.waitingNote).toBe(QUEUE_MESSAGES.waitingResendPortalViewer);
    expect(viewerPage.cards[0]?.waitingNote).not.toContain('Você recebe um e-mail');
    // Papel global de aprovador com vínculo de visualizador (dado importado, APROVACAO-294):
    // o e-mail segue o vínculo, e o texto também.
    const globalOnly = await createUser({ role: RoleName.ClientAdmin });
    await getDb()
      .insert(clientUser)
      .values({ clientId: s.client.id, userId: globalOnly.id, role: RoleName.ClientViewer });
    const globalPage = await getApprovalQueue(await contextFor(globalOnly), 'portal', {}, NOW);
    expect(globalPage.cards[0]?.waitingNote).toBe(QUEUE_MESSAGES.waitingResendPortalViewer);

    const lonely = await contextFor(await createUser({ role: RoleName.ClientAdmin }));
    const empty = await getApprovalQueue(lonely, 'portal', {}, NOW);
    expect(empty).toMatchObject({ hasClients: false, cards: [], approveAll: null });
  });

  it('usuário do cliente sem papel recebe 403 (APROVACAO-101)', async () => {
    const client = await createClient();
    // Vínculo de visualizador, mas sem papel global: nenhuma permissão (como no Laravel).
    const nobody = await contextFor(
      await createUser({
        role: null,
        type: 'client',
        clients: [{ client, role: RoleName.ClientViewer }],
      }),
    );
    await expect(getApprovalQueue(nobody, 'portal', {}, NOW)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('`?post=` abre o cartão só se ele está na lista', async () => {
    const s = await approvalScenario();
    const post = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    const draft = await createPost({ clientId: s.client.id, state: 'draft' });
    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');
    expect(
      (await getApprovalQueue(approver, 'portal', { post: post.ulid }, NOW)).openPostUlid,
    ).toBe(post.ulid);
    expect(
      (await getApprovalQueue(approver, 'portal', { post: draft.ulid }, NOW)).openPostUlid,
    ).toBeNull();
  });
});

describe('decisão pelo portal (APROVACAO-228, APROVACAO-095)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('grava o canal portal, quem decidiu e a nota como comentário visível', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const approver = s.ctx.approver;
    if (approver === null || s.approver === undefined) throw new Error('sem aprovador');
    const result = await decideFromPortal(
      approver,
      {
        postUlid: post.ulid,
        decision: 'changes_requested',
        note: 'Troque a foto',
        expectedVersion: 1,
      },
      NOW,
    );
    expect(result.message).toBe(APPROVAL_MESSAGES.decisionRecorded);
    const [approval] = await approvalsOf(post);
    expect(approval).toMatchObject({
      status: ApprovalStatus.ChangesRequested,
      decidedVia: DecisionChannel.Portal,
      decidedBy: s.approver.id,
      decidedByName: s.approver.name,
      decisionNote: 'Troque a foto',
    });
    expect((await reloadPost(post)).status).toBe(PostStatus.ChangesRequested);
  });

  it('versão da tela diferente da atual → 409 e nada gravado (edição enquanto o cliente decide)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    // A equipe editou (v2) e reenviou: o pedido pendente é da v2, a tela mostrava a v1.
    await getDb()
      .update(posts)
      .set({ currentVersion: 2, status: PostStatus.AwaitingClient })
      .where(eq(posts.id, post.id));
    await createApproval({ post: { ...post, currentVersion: 2 } });
    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');
    const refused = await settle(
      decideFromPortal(
        approver,
        { postUlid: post.ulid, decision: 'approved', expectedVersion: 1 },
        NOW,
      ),
    );
    expect(refused).toMatchObject({ ok: false, error: { status: 409 } });
    expect(String(!refused.ok && (refused.error as DomainError).message)).toContain(
      'agora está na versão 2',
    );
    expect((await approvalsOf(post))[0]?.status).toBe(ApprovalStatus.Pending);
    expect((await reloadPost(post)).status).toBe(PostStatus.AwaitingClient);
    // Com a versão certa, decide.
    await decideFromPortal(
      approver,
      { postUlid: post.ulid, decision: 'approved', expectedVersion: 2 },
      NOW,
    );
    expect((await reloadPost(post)).approvedVersion).toBe(2);
  });

  it('client_viewer → 403; post de outro cliente por ULID → 403; inexistente → 404; cliente arquivado → 404 (APROVACAO-221)', async () => {
    const s = await approvalScenario();
    const other = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    const post = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    await createApproval({ post });
    const foreign = await createPost({ clientId: other.client.id, state: 'awaitingClient' });
    await createApproval({ post: foreign });
    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');

    await expect(
      decideFromPortal(s.ctx.viewer, { postUlid: post.ulid, decision: 'approved' }, NOW),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      decideFromPortal(approver, { postUlid: foreign.ulid, decision: 'approved' }, NOW),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      decideFromPortal(
        approver,
        { postUlid: '01J0000000000000000000000Z', decision: 'approved' },
        NOW,
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect((await reloadPost(post)).status).toBe(PostStatus.AwaitingClient);

    // Cliente arquivado: nem quem alcança todos decide pela tela.
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, other.client.id));
    await expect(
      decideFromPortal(await owner(), { postUlid: foreign.ulid, decision: 'approved' }, NOW),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect((await reloadPost(foreign)).status).toBe(PostStatus.AwaitingClient);
  });
});

describe('papel em dois lugares (APROVACAO-294)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('o e-mail e o link seguem o papel do vínculo; decidir, "Aprovar" e "Aprovar todos" no portal seguem o papel global', async () => {
    const s = await approvalScenario({ approvers: 0 });
    // Papel global de visualizador, vínculo de aprovador (dado importado do Laravel).
    const byLink = await createUser({
      name: 'Vânia do Vínculo',
      email: `vania-${s.client.id}@acme.test`,
      role: RoleName.ClientViewer,
      clients: [{ client: s.client, role: RoleName.ClientAdmin }],
    });
    // O inverso: papel global de aprovador, vínculo de visualizador.
    const byRole = await createUser({
      name: 'Glória do Global',
      email: `gloria-${s.client.id}@acme.test`,
      role: RoleName.ClientAdmin,
      clients: [{ client: s.client, role: RoleName.ClientViewer }],
    });
    const post = await readyPost(s.client.id, s.account.id);
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);

    // O pedido (e-mail e link pessoal) vai só para quem é aprovador no vínculo.
    expect(sent.links.map((link) => link.recipientName)).toEqual(['Vânia do Vínculo']);
    expect(mailsTo(byLink.email)).toHaveLength(1);
    expect(mailsTo(byRole.email)).toHaveLength(0);

    // No portal, quem decide é o papel global: a do vínculo só acompanha.
    const linkCtx = await contextFor(byLink);
    const linkPage = await getApprovalQueue(linkCtx, 'portal', {}, NOW);
    expect(ulidsOf(linkPage)).toEqual([post.ulid]);
    expect(linkPage.cards[0]?.canDecide).toBe(false);
    expect(linkPage.approveAll).toBeNull();
    await expect(
      decideFromPortal(
        linkCtx,
        { postUlid: post.ulid, decision: 'approved', expectedVersion: 1 },
        NOW,
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      approveAllPending(linkCtx, { items: [`${post.ulid}:1`] }, NOW),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect((await reloadPost(post)).status).toBe(PostStatus.AwaitingClient);

    // A do papel global decide e vê "Aprovar todos", sem ter recebido o e-mail.
    const roleCtx = await contextFor(byRole);
    const rolePage = await getApprovalQueue(roleCtx, 'portal', {}, NOW);
    expect(rolePage.cards[0]?.canDecide).toBe(true);
    expect(rolePage.approveAll).toEqual([{ postUlid: post.ulid, version: 1 }]);
    const result = await approveAllPending(roleCtx, { items: [`${post.ulid}:1`] }, NOW);
    expect(result.approved).toBe(1);
    expect((await approvalsOf(post))[0]).toMatchObject({
      status: ApprovalStatus.Approved,
      decidedVia: DecisionChannel.Portal,
      decidedBy: byRole.id,
    });
  });
});

describe('"Aprovar todos" com as versões da tela (APROVACAO-096, APROVACAO-220)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('aprova só os posts da tela na versão da tela; o que mudou fica de fora e a mensagem diz quantos', async () => {
    const s = await approvalScenario();
    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');
    const a = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    const b = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    const c = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    for (const post of [a, b, c]) {
      await createApproval({ post });
    }
    const screen = (await getApprovalQueue(approver, 'portal', {}, NOW)).approveAll ?? [];
    expect(screen).toHaveLength(3);
    // Depois de a tela abrir: a equipe editou e reenviou o "b" (v2, pedido novo).
    await getDb().update(posts).set({ currentVersion: 2 }).where(eq(posts.id, b.id));
    await createApproval({ post: { ...b, currentVersion: 2 } });
    // E um post novo chegou (não estava na tela): não entra.
    const late = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    await createApproval({ post: late });

    const result = await approveAllPending(
      approver,
      { items: screen.map((item) => `${item.postUlid}:${item.version}`) },
      NOW,
    );
    expect(result).toEqual({
      approved: 2,
      skipped: 1,
      message:
        '2 post(s) aprovado(s). 1 post(s) mudaram desde que a lista abriu e não foram aprovados: confira a versão nova de cada um e decida um por um.',
    });
    expect((await reloadPost(a)).status).toBe(PostStatus.Approved);
    expect((await reloadPost(c)).status).toBe(PostStatus.Approved);
    expect((await reloadPost(b)).status).toBe(PostStatus.AwaitingClient);
    expect((await reloadPost(late)).status).toBe(PostStatus.AwaitingClient);
    // Cada aprovação é da versão que estava na tela, com o canal portal.
    expect((await approvalsOf(a))[0]).toMatchObject({
      status: ApprovalStatus.Approved,
      decidedVia: DecisionChannel.Portal,
      postVersion: 1,
    });
  });

  it('lista vazia ou de outro cliente não aprova nada', async () => {
    const s = await approvalScenario();
    const other = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');
    const foreign = await createPost({ clientId: other.client.id, state: 'awaitingClient' });
    await createApproval({ post: foreign });
    expect(await approveAllPending(approver, { items: [] }, NOW)).toEqual({
      approved: 0,
      skipped: 0,
      message: 'Nada pendente para aprovar.',
    });
    // De outro cliente: fora do escopo, nada aprovado (conta como fora da lista, sem dizer de quem é).
    expect(await approveAllPending(approver, { items: [`${foreign.ulid}:1`] }, NOW)).toEqual({
      approved: 0,
      skipped: 1,
      message: `Nada pendente para aprovar. 1 post(s) da lista já não aguardavam a sua decisão (decididos pelo link ou retirados pela equipe) e ficaram de fora.`,
    });
    expect((await reloadPost(foreign)).status).toBe(PostStatus.AwaitingClient);
  });

  it('o post da tela que já foi decidido antes do clique fica de fora, entra em `skipped` e a mensagem diz quantos', async () => {
    const s = await approvalScenario({ approvers: 2 });
    const approver = s.ctx.approver;
    const second = s.approvers[1];
    if (approver === null || second === undefined) throw new Error('sem aprovadores');
    const a = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    const b = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    for (const post of [a, b]) {
      await createApproval({ post });
    }
    const screen = (await getApprovalQueue(approver, 'portal', {}, NOW)).approveAll ?? [];
    expect(screen).toHaveLength(2);
    // Outro aprovador decidiu o "a" (pelo portal) depois de a tela abrir.
    await decideFromPortal(
      await contextFor(second),
      { postUlid: a.ulid, decision: 'rejected', note: 'Não', expectedVersion: 1 },
      NOW,
    );
    const result = await approveAllPending(
      approver,
      { items: screen.map((item) => `${item.postUlid}:${item.version}`) },
      NOW,
    );
    expect(result).toEqual({
      approved: 1,
      skipped: 1,
      message: `1 post(s) aprovado(s). 1 post(s) da lista já não aguardavam a sua decisão (decididos pelo link ou retirados pela equipe) e ficaram de fora.`,
    });
    expect((await reloadPost(a)).status).toBe(PostStatus.Rejected);
    expect((await reloadPost(b)).status).toBe(PostStatus.Approved);
  });

  it('mais de 500 itens: aprova os da tela até o limite em vez de descartar a lista', async () => {
    const s = await approvalScenario();
    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');
    const post = await createPost({ clientId: s.client.id, state: 'awaitingClient' });
    await createApproval({ post });
    const ghosts = Array.from({ length: 500 }, (_, i) => `01J${String(i).padStart(23, '0')}:1`);
    const result = await approveAllPending(approver, { items: [`${post.ulid}:1`, ...ghosts] }, NOW);
    expect(result.approved).toBe(1);
    // Só os 500 primeiros contam: o post e 499 que não existem.
    expect(result.skipped).toBe(499);
    expect((await reloadPost(post)).status).toBe(PostStatus.Approved);
  });

  it('corrida com a decisão pelo link: o post decidido no meio é pulado, sem erro e sem decisão dupla', async () => {
    const s = await approvalScenario();
    const approver = s.ctx.approver;
    if (approver === null) throw new Error('sem aprovador');
    const post = await readyPost(s.client.id, s.account.id);
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const token = tokenOf(sent.links[0]?.url ?? '');
    const screen = (await getApprovalQueue(approver, 'portal', {}, NOW)).approveAll ?? [];

    // Segura o post: o link chega primeiro na fila da trava, o "Aprovar todos" depois.
    const hold = await holdLock('select id from posts where id = $1 for update', [post.id]);
    const byLink = settle(
      decideByMagicLink(
        token,
        { postUlid: post.ulid, decision: 'rejected', note: 'Não gostei' },
        NOW,
      ),
    );
    await waitForLockWaiters(1);
    const all = settle(
      approveAllPending(
        approver,
        { items: screen.map((item) => `${item.postUlid}:${item.version}`) },
        NOW,
      ),
    );
    await waitForLockWaiters(2);
    await hold.release();
    const [link, bulk] = await Promise.all([byLink, all]);
    expect(link.ok, String(!link.ok && link.error)).toBe(true);
    // O post decidido pelo link no meio entra em `skipped`, e a mensagem diz que ficou de fora.
    expect(bulk).toMatchObject({
      ok: true,
      value: {
        approved: 0,
        skipped: 1,
        message:
          'Nada pendente para aprovar. 1 post(s) da lista já não aguardavam a sua decisão (decididos pelo link ou retirados pela equipe) e ficaram de fora.',
      },
    });
    expect((await reloadPost(post)).status).toBe(PostStatus.Rejected);
    const decided = (await approvalsOf(post)).filter(
      (row) => row.status !== ApprovalStatus.Pending,
    );
    expect(decided).toHaveLength(1);
    expect(decided[0]?.decidedVia).toBe(DecisionChannel.MagicLink);
  });
});
