import { and, eq, isNull } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { approvalLinks } from '@/server/db/schema';
import { ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { createPostComment } from '@/server/modules/approvals/actions/comment';
import { approveAllPending, decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { reissueApprovalLink, revokeApprovalLink } from '@/server/modules/approvals/actions/links';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { issueBatchLink } from '@/server/modules/approvals/links';
import { openMagicLinkPost } from '@/server/modules/approvals/magic-link';
import { getPostApprovalPanel } from '@/server/modules/approvals/queries';
import { getPostDetail } from '@/server/modules/posts/queries';
import { ApprovalStatus, PostStatus, RoleName } from '@/shared/enums';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import {
  approvalScenario,
  approvalsOf,
  commentsOf,
  linksOf,
  readyPost,
  reloadPost,
  tokenOf,
} from '../../helpers/approvals';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createPost, createUser } from '../../helpers/factories';
import { holdLock, settle, sqlState, waitForLockWaiters } from '../../helpers/locks';
import { mailsTo, useInlineMail } from '../../helpers/mail';

/**
 * Casos de uso prontos para o passo D2 (fila e portal): "Aprovar todos",
 * comentários internos × cliente, revogar e reemitir links; e a seção
 * "Aprovação" da página do post.
 */

const NOW = new Date('2026-03-10T15:00:00.000Z');

describe('aprovar todos (APROVACAO-220, 096, 203)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('aprova os pendentes da versão atual, cada um na versão dele; pula o resto sem erro', async () => {
    const s = await approvalScenario();
    const sent = [];
    for (let i = 0; i < 3; i++) {
      const post = await readyPost(s.client.id, s.account.id);
      await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
      sent.push(post);
    }
    // Aguardando sem pedido (editado depois de aprovado): pulado.
    const noRequest = await readyPost(s.client.id, s.account.id, { state: 'awaitingClient' });
    const result = await approveAllPending(s.ctx.approver ?? s.ctx.gestor, {}, NOW);
    expect(result).toEqual({ approved: 3, skipped: 0, message: '3 post(s) aprovado(s).' });
    for (const post of sent) {
      expect(await reloadPost(post)).toMatchObject({
        status: PostStatus.Approved,
        approvedVersion: 1,
        approvalStatus: ApprovalStatus.Approved,
      });
    }
    expect((await reloadPost(noRequest)).status).toBe(PostStatus.AwaitingClient);
    const again = await approveAllPending(s.ctx.approver ?? s.ctx.gestor, {}, NOW);
    expect(again).toEqual({ approved: 0, skipped: 0, message: 'Nada pendente para aprovar.' });
  });

  it('não alcança outro cliente; sem permissão de decidir → 403', async () => {
    const s = await approvalScenario();
    const other = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    const foreign = await readyPost(other.client.id, other.account.id);
    await submitPostForApproval(other.ctx.gestor, { postUlid: foreign.ulid }, NOW);
    expect((await approveAllPending(s.ctx.approver ?? s.ctx.gestor, {}, NOW)).approved).toBe(0);
    expect((await reloadPost(foreign)).status).toBe(PostStatus.AwaitingClient);
    await expect(approveAllPending(s.ctx.viewer, {}, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      approveAllPending(s.ctx.approver ?? s.ctx.gestor, { clientUlid: other.client.ulid }, NOW),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('comentários internos × cliente', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('interno da agência nunca chega ao cliente: nem no link, nem na decisão, nem no e-mail (APROVACAO-222, 103, 240)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const internal = await createPostComment(s.ctx.gestor, {
      postUlid: post.ulid,
      body: 'SEGREDO: o cliente pediu desconto',
      internal: 'on',
    });
    expect(internal).toEqual({
      internal: true,
      message: 'Comentário interno salvo — o cliente não vê.',
    });
    const visible = await createPostComment(s.ctx.gestor, {
      postUlid: post.ulid,
      body: 'Recado para o cliente',
    });
    expect(visible).toEqual({ internal: false, message: 'Comentário enviado.' });

    const token = tokenOf(sent.links[0]?.url ?? '');
    const view = await openMagicLinkPost(token, { ip: '203.0.113.9', now: NOW });
    expect(JSON.stringify(view)).not.toContain('SEGREDO');
    expect(JSON.stringify(view)).toContain('Recado para o cliente');
    const decided = await decideByMagicLink(
      token,
      { postUlid: post.ulid, decision: 'changes_requested', note: 'Troque a cor' },
      NOW,
    );
    expect(JSON.stringify(decided)).not.toContain('SEGREDO');
    for (const mail of mailsTo(s.approver?.email ?? '')) {
      expect(mail.html).not.toContain('SEGREDO');
      expect(mail.text).not.toContain('SEGREDO');
    }
    // A equipe vê os dois na página do post, com a marca "interno".
    const detail = await getPostDetail(s.ctx.gestor, post.ulid);
    expect(detail.comments.map((comment) => [comment.body, comment.isInternal])).toContainEqual([
      'SEGREDO: o cliente pediu desconto',
      true,
    ]);
    // Usuário do cliente não lê o interno pela consulta da página.
    const asClient = await getPostDetail(s.ctx.approver ?? s.ctx.gestor, post.ulid);
    expect(asClient.comments.some((comment) => comment.body.startsWith('SEGREDO'))).toBe(false);
  });

  it('cliente que marca "Interno" grava comentário normal; ninguém é notificado (APROVACAO-223, 104, 059)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id, { state: 'awaitingClient' });
    const result = await createPostComment(s.ctx.approver ?? s.ctx.gestor, {
      postUlid: post.ulid,
      body: 'Pode trocar a foto?',
      internal: 'on',
    });
    expect(result.internal).toBe(false);
    const [comment] = await commentsOf(post);
    expect(comment).toMatchObject({ isInternal: false, userId: s.approver?.id, postVersion: 1 });
    expect(mailsTo(s.gestor.email)).toHaveLength(0);
  });

  it('obrigatório, até 2000 e sem NUL; post de outro cliente → 403 (APROVACAO-058, 072)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await expect(
      createPostComment(s.ctx.gestor, { postUlid: post.ulid, body: '   ' }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      createPostComment(s.ctx.gestor, { postUlid: post.ulid, body: 'a'.repeat(2001) }),
    ).rejects.toBeInstanceOf(ValidationError);
    await createPostComment(s.ctx.gestor, { postUlid: post.ulid, body: 'Com\u0000 NUL' });
    expect((await commentsOf(post))[0]?.body).toBe('Com NUL');
    const other = await createClient();
    const foreign = await createPost({ clientId: other.id });
    await expect(
      createPostComment(s.ctx.gestor, { postUlid: foreign.ulid, body: 'oi' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('revogar e reemitir links', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('revogar: o link para de abrir com "revogado"; de novo avisa que já estava (APROVACAO-034, 092)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const [link] = await linksOf(post);
    const first = await revokeApprovalLink(s.ctx.gestor, { linkUlid: link?.ulid }, NOW);
    expect(first).toEqual({ revoked: true, message: APPROVAL_MESSAGES.linkRevoked });
    expect(
      await openMagicLinkPost(tokenOf(sent.links[0]?.url ?? ''), { ip: '203.0.113.9', now: NOW }),
    ).toMatchObject({ kind: 'unavailable', reason: 'Este link foi revogado pela agência.' });
    expect(await revokeApprovalLink(s.ctx.gestor, { linkUlid: link?.ulid }, NOW)).toEqual({
      revoked: false,
      message: APPROVAL_MESSAGES.linkAlreadyRevoked,
    });
  });

  it('só quem pede aprovação no cliente gere links; outro cliente → 403; inexistente → 404', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const [link] = await linksOf(post);
    await expect(
      revokeApprovalLink(s.ctx.criador, { linkUlid: link?.ulid }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      revokeApprovalLink(s.ctx.approver ?? s.ctx.gestor, { linkUlid: link?.ulid }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const other = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    await expect(
      revokeApprovalLink(other.ctx.gestor, { linkUlid: link?.ulid }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      revokeApprovalLink(s.ctx.gestor, { linkUlid: '01HZZZZZZZZZZZZZZZZZZZZZZZ' }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('reemitir: link novo para o mesmo destinatário, o antigo revogado e o e-mail de novo', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const [old] = await linksOf(post);
    const result = await reissueApprovalLink(s.ctx.gestor, { linkUlid: old?.ulid }, NOW);
    expect(result.emailed).toBe(true);
    expect(result.link.recipientEmail).toBe(s.approver?.email);
    const links = await linksOf(post);
    expect(links).toHaveLength(2);
    expect(links[0]?.revokedAt).toEqual(NOW);
    expect(links[1]?.revokedAt).toBeNull();
    expect(mailsTo(s.approver?.email ?? '')).toHaveLength(2);
    // Sem pedido pendente (decidido), não reemite.
    await decideByMagicLink(
      tokenOf(result.link.url),
      { postUlid: post.ulid, decision: 'approved' },
      NOW,
    );
    await expect(
      reissueApprovalLink(s.ctx.gestor, { linkUlid: links[1]?.ulid }, NOW),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('reemitir pela linha de um link já revogado revoga também o link mais novo da pessoa: nunca dois válidos (APROVACAO-034)', async () => {
    const s = await approvalScenario({ approvers: 2 });
    const post = await readyPost(s.client.id, s.account.id);
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    // O reenvio emite links novos e deixa os antigos valendo: a pessoa já tem dois válidos.
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const before = await linksOf(post);
    expect(before.map((link) => link.revokedAt)).toEqual([null, null, null, null]);
    const marcos = before.filter((link) => link.recipientEmail === s.approver?.email);
    expect(marcos).toHaveLength(2);

    const first = await reissueApprovalLink(s.ctx.gestor, { linkUlid: marcos[0]?.ulid }, NOW);
    // Os dois links da pessoa caíram (o da linha e o do reenvio); o outro aprovador não foi tocado.
    const valid = async () =>
      (await linksOf(post))
        .filter((link) => link.revokedAt === null)
        .map((link) => link.recipientEmail?.toLowerCase());
    expect(await valid()).toEqual([
      s.approvers[1]?.email,
      s.approvers[1]?.email,
      s.approver?.email,
    ]);

    // De novo pela linha antiga, já revogada: o link da primeira reemissão também cai.
    const second = await reissueApprovalLink(s.ctx.gestor, { linkUlid: marcos[0]?.ulid }, NOW);
    expect(await valid()).toEqual([
      s.approvers[1]?.email,
      s.approvers[1]?.email,
      s.approver?.email,
    ]);
    expect(
      await openMagicLinkPost(tokenOf(first.link.url), { ip: '203.0.113.20', now: NOW }),
    ).toMatchObject({ kind: 'unavailable', reason: 'Este link foi revogado pela agência.' });
    expect(
      await openMagicLinkPost(tokenOf(second.link.url), { ip: '203.0.113.21', now: NOW }),
    ).toMatchObject({ kind: 'post' });
    // E-mail em maiúsculas é a mesma pessoa.
    await getDb()
      .update(approvalLinks)
      .set({ recipientEmail: (s.approver?.email ?? '').toUpperCase() })
      .where(eq(approvalLinks.id, marcos[1]?.id ?? 0));
    await reissueApprovalLink(s.ctx.gestor, { linkUlid: marcos[1]?.ulid }, NOW);
    expect(await valid()).toEqual([
      s.approvers[1]?.email,
      s.approvers[1]?.email,
      s.approver?.email,
    ]);
  });

  it('duas reemissões simultâneas do mesmo link (duas abas): a segunda espera a primeira e revoga o link dela', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const [old] = await linksOf(post);
    // Segura o post: as duas reemissões param nele e seguem uma depois da outra.
    const hold = await holdLock('select id from posts where id = $1 for update', [post.id]);
    const one = settle(reissueApprovalLink(s.ctx.gestor, { linkUlid: old?.ulid }, NOW));
    const two = settle(reissueApprovalLink(s.ctx.gestor, { linkUlid: old?.ulid }, NOW));
    await waitForLockWaiters(2);
    await hold.release();
    const results = await Promise.all([one, two]);
    for (const result of results) {
      expect(result.ok, String(!result.ok && result.error)).toBe(true);
    }
    const links = await linksOf(post);
    expect(links).toHaveLength(3);
    expect(links.filter((link) => link.revokedAt === null)).toHaveLength(1);
  });

  it('link avulso: reemitir revoga os avulsos do post e não toca nos de quem tem destinatário', async () => {
    const s = await approvalScenario({ approvers: 0 });
    const post = await readyPost(s.client.id, s.account.id);
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const named = await createUser({
      email: `nova-${s.client.id}@acme.test`,
      role: RoleName.ClientAdmin,
      clients: [s.client],
    });
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const before = await linksOf(post);
    expect(before.map((link) => link.recipientEmail)).toEqual([null, null, named.email]);
    const result = await reissueApprovalLink(s.ctx.gestor, { linkUlid: before[0]?.ulid }, NOW);
    expect(result.link.recipientEmail).toBeNull();
    const after = await linksOf(post);
    expect(after.map((link) => [link.recipientEmail, link.revokedAt === null])).toEqual([
      [null, false],
      [null, false],
      [named.email, true],
      [null, true],
    ]);
  });

  it('lote: duas reemissões simultâneas de links diferentes da mesma pessoa, sem impasse e com um link válido só', async () => {
    const s = await approvalScenario();
    const first = await issueBatchLink(getDb(), {
      clientId: s.client.id,
      recipient: { email: s.approver?.email ?? '', name: 'Marcos da Acme' },
      createdBy: s.gestor.id,
      deadlineHours: 48,
      now: NOW,
    });
    const second = await issueBatchLink(getDb(), {
      clientId: s.client.id,
      recipient: { email: s.approver?.email ?? '', name: 'Marcos da Acme' },
      createdBy: s.gestor.id,
      deadlineHours: 48,
      now: NOW,
    });
    const hold = await holdLock('select id from approval_links where id = any($1) for update', [
      [first.link.id, second.link.id],
    ]);
    const one = settle(reissueApprovalLink(s.ctx.gestor, { linkUlid: first.link.ulid }, NOW));
    const two = settle(reissueApprovalLink(s.ctx.gestor, { linkUlid: second.link.ulid }, NOW));
    await waitForLockWaiters(2);
    await hold.release();
    const results = await Promise.all([one, two]);
    for (const result of results) {
      expect(sqlState(!result.ok ? result.error : null)).not.toBe('40P01');
      expect(result.ok, String(!result.ok && result.error)).toBe(true);
    }
    const batch = await getDb()
      .select()
      .from(approvalLinks)
      .where(and(eq(approvalLinks.clientId, s.client.id), isNull(approvalLinks.postId)));
    expect(batch).toHaveLength(4);
    expect(batch.filter((link) => link.revokedAt === null)).toHaveLength(1);
  });
});

describe('seção "Aprovação" da página do post', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('pedido pendente, prazo, links sem token e o botão que cabe; a última decisão com quem, quando e por onde', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    let panel = await getPostApprovalPanel(s.ctx.gestor, post.ulid, NOW);
    expect(panel.sendLabel).toBe('Enviar para aprovação');
    expect(panel.pending).toBeNull();
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    panel = await getPostApprovalPanel(s.ctx.gestor, post.ulid, NOW);
    expect(panel.sendLabel).toBe('Reenviar link');
    expect(panel.pending).toMatchObject({
      requestedAtLabel: '10/03/2026 12:00',
      dueAtLabel: '12/03/2026 12:00',
      overdue: false,
      requestedBy: 'Gabriel Gestor',
    });
    expect(panel.links).toHaveLength(1);
    expect(panel.links[0]).toMatchObject({
      recipientLabel: 'Marcos da Acme',
      usesLabel: '0/20 usos',
      unavailableReason: null,
      hasRecipient: true,
      canRevoke: true,
      canReissue: true,
    });
    expect(JSON.stringify(panel)).not.toContain(tokenOf(sent.links[0]?.url ?? ''));
    // Revogado: "Revogar" some e "Reemitir" fica (o pedido continua pendente nesta versão).
    await revokeApprovalLink(s.ctx.gestor, { linkUlid: panel.links[0]?.ulid }, NOW);
    expect((await getPostApprovalPanel(s.ctx.gestor, post.ulid, NOW)).links[0]).toMatchObject({
      unavailableReason: 'Este link foi revogado pela agência.',
      canRevoke: false,
      canReissue: true,
    });
    // O criador não gere links (sem approvals.request, ApprovalLinkPolicy `view`): o painel
    // nem os carrega — o painel vai inteiro ao componente cliente, e o destinatário, as
    // datas e os usos ficavam no payload do navegador dele (B-04, AUTH-136).
    const creatorPanel = await getPostApprovalPanel(s.ctx.criador, post.ulid, NOW);
    expect(creatorPanel.canManageLinks).toBe(false);
    expect(creatorPanel.links).toEqual([]);
    expect(JSON.stringify(creatorPanel)).not.toContain('Marcos da Acme');
    expect(JSON.stringify(creatorPanel)).not.toContain(panel.links[0]?.ulid ?? 'sem-ulid');
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const resent = await linksOf(post);
    const decisionToken = tokenOf(sent.links[0]?.url ?? '');
    expect(resent).toHaveLength(2);
    const fresh = await getPostApprovalPanel(s.ctx.gestor, post.ulid, NOW);
    const freshLink = fresh.links.find((link) => link.unavailableReason === null);
    expect(freshLink?.canReissue).toBe(true);
    expect(decisionToken).not.toBe('');
    await decideByMagicLink(
      tokenOf(
        (await reissueApprovalLink(s.ctx.gestor, { linkUlid: freshLink?.ulid }, NOW)).link.url,
      ),
      { postUlid: post.ulid, decision: 'changes_requested', note: 'Mais contraste' },
      NOW,
    );
    panel = await getPostApprovalPanel(s.ctx.gestor, post.ulid, NOW);
    // Decidido: sem pedido pendente, nenhum link se reemite.
    expect(panel.links.every((link) => !link.canReissue)).toBe(true);
    expect(panel.lastDecision).toEqual({
      label: 'Marcos da Acme pediu ajustes na versão 1 em 10/03/2026 12:00 (link mágico).',
      note: 'Mais contraste',
    });
    expect(panel.sendLabel).toBe('Enviar para aprovação');
    expect(panel.pending).toBeNull();
  });

  it('o criador vê sem botão, com a explicação; cliente com revisão interna mostra o destino', async () => {
    const s = await approvalScenario({ client: { settings: { internalReviewRequired: true } } });
    const post = await readyPost(s.client.id, s.account.id);
    const asCreator = await getPostApprovalPanel(s.ctx.criador, post.ulid, NOW);
    expect(asCreator.sendLabel).toBeNull();
    expect(asCreator.sendNote).toContain('Seu papel não envia posts para aprovação');
    expect(asCreator.canManageLinks).toBe(false);
    const asGestor = await getPostApprovalPanel(s.ctx.gestor, post.ulid, NOW);
    expect(asGestor.sendLabel).toBe('Enviar para revisão interna');
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    expect((await getPostApprovalPanel(s.ctx.gestor, post.ulid, NOW)).sendLabel).toBe(
      'Enviar ao cliente',
    );
    expect(await approvalsOf(post)).toHaveLength(0);
  });

  it('post de outro cliente → 403', async () => {
    const s = await approvalScenario();
    const other = await createClient();
    const foreign = await createPost({ clientId: other.id });
    await expect(getPostApprovalPanel(s.ctx.gestor, foreign.ulid, NOW)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});
