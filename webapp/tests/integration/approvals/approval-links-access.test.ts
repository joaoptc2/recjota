import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { approvalLinks, clientUser, users } from '@/server/db/schema';
import { DomainError, ForbiddenError } from '@/server/lib/errors';
import { createPostComment } from '@/server/modules/approvals/actions/comment';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import {
  issuePersonApprovalLink,
  reissueApprovalLink,
} from '@/server/modules/approvals/actions/links';
import { setMemberApprovalRole } from '@/server/modules/approvals/actions/people';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { issueBatchLink } from '@/server/modules/approvals/links';
import { openMagicLinkBatch, openMagicLinkPost } from '@/server/modules/approvals/magic-link';
import { getPostApprovalPanel } from '@/server/modules/approvals/queries';
import {
  AppModule,
  ApprovalLinkAccess,
  ApprovalRole,
  ApprovalStatus,
  PostStatus,
  RoleName,
} from '@/shared/enums';
import { APPROVAL_ROLE_MESSAGES } from '@/shared/rules/approval-roles';
import {
  approvalScenario,
  approvalsOf,
  commentsOf,
  linksOf,
  readyPost,
  reloadPost,
  tokenOf,
} from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createApprovalLink, createClient, createUser } from '../../helpers/factories';
import { createApprovalGuest } from '../../helpers/fase5';
import { mailsTo, useInlineMail } from '../../helpers/mail';

/**
 * O acesso do link mágico (ESPEC-FASE-5, A-D6, A-D10, A.6 item 5; trilha A1): Decide decide, Revisa
 * só comenta e Acompanha só vê. Link `comment` ou `view` não decide (403, nada gravado, nenhum
 * uso gasto); o link de quem não decide mais (rebaixado sem revogação, sem o módulo Aprovações,
 * fora da lista) não decide; "Gerar link para {pessoa}" e a reemissão saem com o acesso do papel
 * **atual** e recusam (409) quem não tem o módulo Aprovações.
 */

let ipSeq = 0;
function nextIp(): string {
  ipSeq += 1;
  return `198.51.100.${ipSeq % 250}`;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('Esperava uma recusa, mas a chamada terminou sem erro.');
    },
    (error: unknown) => error,
  );
}

async function linkRow(id: number) {
  const [row] = await getDb().select().from(approvalLinks).where(eq(approvalLinks.id, id));
  if (row === undefined) throw new Error('link sumiu');
  return row;
}

async function scenario() {
  const s = await approvalScenario();
  const approver = s.approver;
  if (approver === undefined || s.ctx.approver === null) {
    throw new Error('cenário sem aprovador');
  }
  const owner = await createUser({ role: RoleName.Owner });
  const ownerCtx = await contextFor(owner);
  const reviewer = await createApprovalGuest({
    clientId: s.client.id,
    name: 'Revisora Rita',
    email: 'rita@clinica.test',
    role: ApprovalRole.Reviewer,
  });
  const follower = await createApprovalGuest({
    clientId: s.client.id,
    name: 'Sócio Paulo',
    email: 'paulo@clinica.test',
    role: ApprovalRole.Follower,
  });
  const post = await readyPost(s.client.id, s.account.id);
  const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid });
  const linkFor = (email: string) => {
    const issued = sent.links.find((link) => link.recipientEmail === email);
    if (issued === undefined) throw new Error(`sem link para ${email}`);
    return tokenOf(issued.url);
  };
  return {
    ...s,
    approver,
    approverCtx: s.ctx.approver,
    owner,
    ownerCtx,
    reviewer,
    follower,
    post,
    deciderToken: linkFor(approver.email),
    reviewerToken: linkFor(reviewer.email),
    followerToken: linkFor(follower.email),
  };
}

describe('link "comentar" e "só ver" não decidem (A-D6)', () => {
  useInlineMail();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('link de quem revisa: 403 com o que fazer, nada gravado e nenhum uso gasto; a tela mostra o acesso', async () => {
    const s = await scenario();
    const [row] = (await linksOf(s.post)).filter(
      (link) => link.recipientEmail === s.reviewer.email,
    );
    if (row === undefined) throw new Error('sem link da revisora');
    expect(row.access).toBe(ApprovalLinkAccess.Comment);

    const refused = await rejection(
      decideByMagicLink(s.reviewerToken, {
        postUlid: s.post.ulid,
        decision: ApprovalStatus.Approved,
      }),
    );
    expect(refused).toBeInstanceOf(ForbiddenError);
    expect(refused).toMatchObject({
      status: 403,
      message: APPROVAL_ROLE_MESSAGES.linkCommentCannotDecide,
    });
    expect((await reloadPost(s.post)).status).toBe(PostStatus.AwaitingClient);
    expect((await approvalsOf(s.post)).map((approval) => approval.status)).toEqual([
      ApprovalStatus.Pending,
    ]);
    expect((await linkRow(row.id)).usedCount).toBe(0);

    const view = await openMagicLinkPost(s.reviewerToken, { ip: nextIp() });
    expect(view).toMatchObject({
      kind: 'post',
      access: ApprovalLinkAccess.Comment,
      reviewerComments: null,
    });
  });

  it('link de quem acompanha: 403 próprio; a tela abre só para ver', async () => {
    const s = await scenario();
    await expect(
      decideByMagicLink(s.followerToken, {
        postUlid: s.post.ulid,
        decision: ApprovalStatus.ChangesRequested,
        note: 'Troque a foto',
      }),
    ).rejects.toMatchObject({ status: 403, message: APPROVAL_ROLE_MESSAGES.linkViewCannotDecide });
    expect((await approvalsOf(s.post))[0]?.status).toBe(ApprovalStatus.Pending);
    expect(await openMagicLinkPost(s.followerToken, { ip: nextIp() })).toMatchObject({
      access: ApprovalLinkAccess.View,
    });
  });

  it('o link de quem decide continua decidindo; dois decisores ao mesmo tempo, uma decisão só', async () => {
    const s = await scenario();
    const helena = await createApprovalGuest({
      clientId: s.client.id,
      name: 'Dra. Helena',
      email: 'helena@clinica.test',
    });
    const post = await readyPost(s.client.id, s.account.id, { caption: 'Dois decisores' });
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid });
    const tokens = [s.approver.email, helena.email].map((email) => {
      const issued = sent.links.find((link) => link.recipientEmail === email);
      if (issued === undefined) throw new Error(`sem link para ${email}`);
      return tokenOf(issued.url);
    });
    const results = await Promise.allSettled(
      tokens.map((token) =>
        decideByMagicLink(token, { postUlid: post.ulid, decision: ApprovalStatus.Approved }),
      ),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const failure = results.find((result) => result.status === 'rejected');
    expect(failure?.status === 'rejected' ? failure.reason : null).toBeInstanceOf(DomainError);
    const decided = (await approvalsOf(post)).filter(
      (approval) => approval.status === ApprovalStatus.Approved,
    );
    expect(decided).toHaveLength(1);
    expect((await reloadPost(post)).status).toBe(PostStatus.Approved);
  });

  it('link de lote com acesso "comentar": a tela diz o acesso e decidir é 403', async () => {
    const s = await scenario();
    const batch = await issueBatchLink(getDb(), {
      clientId: s.client.id,
      recipient: { email: s.reviewer.email, name: s.reviewer.name },
      createdBy: s.owner.id,
      deadlineHours: 48,
      now: new Date(),
      access: ApprovalLinkAccess.Comment,
    });
    expect(batch.link.access).toBe(ApprovalLinkAccess.Comment);
    const view = await openMagicLinkBatch(batch.token, { ip: nextIp() });
    expect(view).toMatchObject({ kind: 'batch', access: ApprovalLinkAccess.Comment });
    await expect(
      decideByMagicLink(batch.token, {
        postUlid: s.post.ulid,
        decision: ApprovalStatus.Approved,
        expectedVersion: s.post.currentVersion,
      }),
    ).rejects.toMatchObject({ status: 403 });
    // Sem `access`, o lote continua para decidir (o contrato de antes).
    const legacy = await issueBatchLink(getDb(), {
      clientId: s.client.id,
      recipient: null,
      createdBy: s.owner.id,
      deadlineHours: 48,
      now: new Date(),
    });
    expect(legacy.link.access).toBe(ApprovalLinkAccess.Decide);
  });
});

describe('quem não decide mais não decide pelo link (A.6, A-D9)', () => {
  useInlineMail();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('papel mudado por fora do caso de uso (sem revogação): o link vale menos na tela e a decisão é 403', async () => {
    const s = await scenario();
    // Simula um papel gravado sem passar por setMemberApprovalRole (importação, SQL manual).
    await getDb()
      .update(clientUser)
      .set({ approvalRole: ApprovalRole.Reviewer })
      .where(and(eq(clientUser.clientId, s.client.id), eq(clientUser.userId, s.approver.id)));
    expect(await openMagicLinkPost(s.deciderToken, { ip: nextIp() })).toMatchObject({
      access: ApprovalLinkAccess.Comment,
    });
    const refused = await rejection(
      decideByMagicLink(s.deciderToken, {
        postUlid: s.post.ulid,
        decision: ApprovalStatus.Approved,
      }),
    );
    expect(refused).toMatchObject({
      status: 403,
      message: APPROVAL_ROLE_MESSAGES.linkRecipientNoLongerDecides,
    });
    expect((await approvalsOf(s.post))[0]?.status).toBe(ApprovalStatus.Pending);
  });

  it('decisor sem o módulo Aprovações: o link (gravado como "decidir") não decide e a tela mostra só ver', async () => {
    const s = await scenario();
    const noModule = await createUser({
      name: 'Diretor sem Aprovações',
      email: 'diretor@clinica.test',
      role: RoleName.ClientAdmin,
      clients: [s.client],
      modules: [AppModule.Conteudo, AppModule.Relatorios],
    });
    // Link emitido fora das regras (dado importado): o envio nunca manda para quem não tem o módulo.
    const { token, link } = await createApprovalLink({
      post: s.post,
      recipientEmail: noModule.email,
      recipientName: noModule.name,
      boundVersion: s.post.currentVersion,
      access: ApprovalLinkAccess.Decide,
    });
    expect(await openMagicLinkPost(token, { ip: nextIp() })).toMatchObject({
      access: ApprovalLinkAccess.View,
    });
    await expect(
      decideByMagicLink(token, { postUlid: s.post.ulid, decision: ApprovalStatus.Approved }),
    ).rejects.toMatchObject({
      status: 403,
      message: APPROVAL_ROLE_MESSAGES.linkRecipientNoLongerDecides,
    });
    expect((await linkRow(link.id)).usedCount).toBe(1);
    expect((await reloadPost(s.post)).status).toBe(PostStatus.AwaitingClient);
  });

  it('link com e-mail de quem não está na lista (saiu sem revogação): 403', async () => {
    const s = await scenario();
    const { token } = await createApprovalLink({
      post: s.post,
      recipientEmail: 'ninguem@fora.test',
      recipientName: 'Ninguém',
      boundVersion: s.post.currentVersion,
    });
    await expect(
      decideByMagicLink(token, { postUlid: s.post.ulid, decision: ApprovalStatus.Approved }),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe('"Gerar link para {pessoa}" e reemissão (A-D10, revisão adversarial)', () => {
  useInlineMail();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('decisor sem e-mail: o link sai com o acesso do papel, sem e-mail; os links anteriores da pessoa caem', async () => {
    const s = await scenario();
    const silent = await createApprovalGuest({
      clientId: s.client.id,
      name: 'Recepção',
      email: 'recepcao@clinica.test',
      receivesEmail: false,
    });
    const first = await issuePersonApprovalLink(s.ctx.gestor, {
      postUlid: s.post.ulid,
      personUlid: silent.ulid,
      expectedVersion: s.post.currentVersion,
    });
    expect(first).toMatchObject({ emailed: false, emailFailed: false, personName: 'Recepção' });
    expect(first.link).toMatchObject({
      recipientEmail: silent.email,
      accessLabel: 'Decide',
    });
    expect(mailsTo(silent.email)).toEqual([]);
    const second = await issuePersonApprovalLink(s.ctx.gestor, {
      postUlid: s.post.ulid,
      personUlid: silent.ulid,
    });
    await expect(
      decideByMagicLink(tokenOf(first.link.url), {
        postUlid: s.post.ulid,
        decision: ApprovalStatus.Approved,
      }),
    ).rejects.toMatchObject({ status: 410, reason: 'revoked' });
    const decided = await decideByMagicLink(tokenOf(second.link.url), {
      postUlid: s.post.ulid,
      decision: ApprovalStatus.Approved,
      name: 'Recepção',
    });
    expect(decided.data.decision).toBe(ApprovalStatus.Approved);
  });

  it('quem recebe e-mail ganha o e-mail do papel de novo (revisora: "Revise")', async () => {
    const s = await scenario();
    const issued = await issuePersonApprovalLink(s.ctx.gestor, {
      postUlid: s.post.ulid,
      personUlid: s.reviewer.ulid,
    });
    expect(issued.emailed).toBe(true);
    expect(issued.link.accessLabel).toBe('Só comenta');
    expect(mailsTo(s.reviewer.email).map((mail) => mail.subject)).toEqual([
      'Revise um post — Acme Café',
      'Revise um post — Acme Café',
    ]);
  });

  it('sem o módulo Aprovações: 409 com "Libere o módulo em Editar acesso", nada emitido (link da pessoa e reemissão)', async () => {
    const s = await scenario();
    const noModule = await createUser({
      name: 'Diretor sem Aprovações',
      email: 'diretor@clinica.test',
      role: RoleName.ClientAdmin,
      clients: [s.client],
      modules: [AppModule.Conteudo, AppModule.Relatorios],
    });
    const before = (await linksOf(s.post)).length;
    const refused = await rejection(
      issuePersonApprovalLink(s.ctx.gestor, {
        postUlid: s.post.ulid,
        personUlid: noModule.ulid,
      }),
    );
    expect(refused).toMatchObject({
      status: 409,
      code: 'recipient_without_module',
      message: APPROVAL_ROLE_MESSAGES.noModuleForLink('Diretor sem Aprovações'),
    });
    expect(APPROVAL_ROLE_MESSAGES.noModuleForLink('Diretor sem Aprovações')).toBe(
      'Diretor sem Aprovações não tem o módulo Aprovações. Libere o módulo em Editar acesso e gere o link de novo.',
    );
    const { link } = await createApprovalLink({
      post: s.post,
      recipientEmail: noModule.email,
      recipientName: noModule.name,
      boundVersion: s.post.currentVersion,
    });
    await expect(reissueApprovalLink(s.ctx.gestor, { linkUlid: link.ulid })).rejects.toMatchObject({
      status: 409,
      code: 'recipient_without_module',
    });
    expect((await linksOf(s.post)).length).toBe(before + 1);
    expect(mailsTo(noModule.email)).toEqual([]);

    // A página do post não oferece "Reemitir" e mostra o motivo no lugar de "Gerar link".
    const panel = await getPostApprovalPanel(s.ctx.gestor, s.post.ulid);
    const row = panel.links.find((candidate) => candidate.ulid === link.ulid);
    expect(row?.canReissue).toBe(false);
    expect(panel.personLinks.find((person) => person.ulid === noModule.ulid)).toMatchObject({
      note: APPROVAL_ROLE_MESSAGES.noModuleForLink('Diretor sem Aprovações'),
    });
    expect(panel.personLinks.find((person) => person.ulid === s.reviewer.ulid)).toMatchObject({
      note: null,
      accessLabel: 'Só comenta',
      withAccount: false,
    });
  });

  it('reemitir o link de quem foi rebaixado (por fora) sai com o acesso do papel atual', async () => {
    const s = await scenario();
    const [old] = (await linksOf(s.post)).filter(
      (link) => link.recipientEmail === s.approver.email,
    );
    if (old === undefined) throw new Error('sem link');
    await getDb()
      .update(clientUser)
      .set({ approvalRole: ApprovalRole.Follower })
      .where(and(eq(clientUser.clientId, s.client.id), eq(clientUser.userId, s.approver.id)));
    const reissued = await reissueApprovalLink(s.ctx.gestor, { linkUlid: old.ulid });
    expect(reissued.link.accessLabel).toBe('Só vê');
    expect(reissued.emailed).toBe(true);
    expect(mailsTo(s.approver.email).at(-1)?.subject).toBe('Para acompanhar: um post de Acme Café');
  });

  it('pessoa que saiu, post que não aguarda, versão velha da tela: 409; agência de outro cliente e criador: 403', async () => {
    const s = await scenario();
    const ghost = await createApprovalGuest({
      clientId: s.client.id,
      email: 'saiu@clinica.test',
      removedAt: new Date(),
    });
    await expect(
      issuePersonApprovalLink(s.ctx.gestor, { postUlid: s.post.ulid, personUlid: ghost.ulid }),
    ).rejects.toMatchObject({ status: 409, code: 'person_not_found' });
    await expect(
      issuePersonApprovalLink(s.ctx.gestor, {
        postUlid: s.post.ulid,
        personUlid: s.reviewer.ulid,
        expectedVersion: s.post.currentVersion + 1,
      }),
    ).rejects.toMatchObject({ status: 409 });

    const other = await createClient({ name: 'Bonsai' });
    const otherGestor = await createUser({ role: RoleName.Gestor, clients: [other] });
    for (const ctx of [await contextFor(otherGestor), s.ctx.criador, s.approverCtx]) {
      await expect(
        issuePersonApprovalLink(ctx, { postUlid: s.post.ulid, personUlid: s.reviewer.ulid }),
      ).rejects.toBeInstanceOf(ForbiddenError);
    }

    const draft = await readyPost(s.client.id, s.account.id, { caption: 'Rascunho' });
    await expect(
      issuePersonApprovalLink(s.ctx.gestor, { postUlid: draft.ulid, personUlid: s.reviewer.ulid }),
    ).rejects.toMatchObject({
      status: 409,
      message: APPROVAL_ROLE_MESSAGES.personLinkNeedsPending,
    });
  });
});

describe('comentários por papel (A-D4, A-D11)', () => {
  useInlineMail();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('quem revisa comenta pelo portal e quem decide vê "Comentários de revisores (N)" no link; quem acompanha não comenta', async () => {
    const s = await scenario();
    const viewerCtx = s.ctx.viewer;
    await createPostComment(viewerCtx, {
      postUlid: s.post.ulid,
      body: 'Gostei, mas o título está grande.',
    });
    // O comentário do decisor não conta como "de revisor".
    await createPostComment(s.approverCtx, { postUlid: s.post.ulid, body: 'Vou aprovar.' });
    const view = await openMagicLinkPost(s.deciderToken, { ip: nextIp() });
    expect(view).toMatchObject({ access: ApprovalLinkAccess.Decide, reviewerComments: 1 });

    // O visualizador passa a acompanhar: comentar é 403 com o que fazer, nada gravado.
    const owner = s.ownerCtx;
    await setMemberApprovalRole(owner, {
      clientUlid: s.client.ulid,
      userUlid: s.viewer.ulid,
      role: ApprovalRole.Follower,
      receivesEmail: 'default',
    });
    const [viewer] = await getDb().select().from(users).where(eq(users.id, s.viewer.id));
    if (viewer === undefined) throw new Error('sem visualizador');
    const before = (await commentsOf(s.post)).length;
    await expect(
      createPostComment(await contextFor(viewer), { postUlid: s.post.ulid, body: 'Mais um' }),
    ).rejects.toMatchObject({ status: 403, message: APPROVAL_ROLE_MESSAGES.followerCannotComment });
    expect((await commentsOf(s.post)).length).toBe(before);
  });
});
