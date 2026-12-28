import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { approvalLinks, clientUser, notifications } from '@/server/db/schema';
import { DomainError, NotFoundError } from '@/server/lib/errors';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { reissueApprovalLink } from '@/server/modules/approvals/actions/links';
import {
  saveAndSubmitForApproval,
  submitPostForApproval,
} from '@/server/modules/approvals/actions/submit';
import { issueBatchLink } from '@/server/modules/approvals/links';
import { openMagicLinkBatch, openMagicLinkPost } from '@/server/modules/approvals/magic-link';
import { MagicLinkUnavailableError } from '@/server/modules/approvals/magic-link-errors';
import { getPostApprovalPanel } from '@/server/modules/approvals/queries';
import { getApprovalQueue } from '@/server/modules/approvals/queue';
import { changeUserRole } from '@/server/modules/users/actions/change-user-role';
import { unlinkUserFromClient } from '@/server/modules/users/actions/client-membership';
import { toggleUserActive } from '@/server/modules/users/actions/toggle-user-active';
import { PostStatus, RoleName } from '@/shared/enums';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import {
  approvalScenario,
  linksOf,
  mediaUlidsOf,
  readyPost,
  reloadPost,
  tokenOf,
} from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createApprovalLink,
  createClient,
  createSocialAccount,
  createUser,
} from '../../helpers/factories';
import { holdLock, settle, sqlState, waitForLockWaiters } from '../../helpers/locks';
import { mailsTo, useInlineMail } from '../../helpers/mail';

/**
 * Quem perde o acesso perde o link mágico (B-01; divergência de segurança do
 * Laravel, APROVACAO-329; ARQUITETURA §16 e §21): "Remover acesso" revoga,
 * na mesma transação, os links ainda válidos do e-mail da pessoa naquele
 * cliente (post e lote); "Mudar papel" de aprovador para outro papel revoga
 * os do e-mail em todos os clientes vinculados; desativar revoga os do
 * e-mail em todos os clientes. O e-mail é comparado sem diferenciar
 * maiúsculas. O link revogado não abre (tela "Link indisponível") nem
 * decide (410).
 */

const HOUR = 60 * 60 * 1000;
const T0 = new Date('2026-03-10T15:00:00.000Z');
const T1 = new Date(T0.getTime() + HOUR);
const T2 = new Date(T0.getTime() + 2 * HOUR);
let ipSeq = 0;

function nextIp(): string {
  ipSeq += 1;
  return `203.0.113.${ipSeq}`;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('Esperava uma recusa, mas a chamada terminou sem erro.');
    },
    (error: unknown) => error,
  );
}

/**
 * Acme (cenário de aprovação, com dois aprovadores) e Bonsai, em que o
 * primeiro aprovador da Acme também aprova. Um post de cada cliente enviado
 * em T0 e um link de lote da Acme para o mesmo e-mail, em maiúsculas.
 */
async function twoClientsScenario() {
  const s = await approvalScenario({ approvers: 2 });
  const approver = s.approvers[0];
  const colleague = s.approvers[1];
  if (approver === undefined || colleague === undefined) {
    throw new Error('cenário sem aprovadores');
  }
  const owner = await createUser({ role: RoleName.Owner });
  const ownerCtx = await contextFor(owner);
  const bonsai = await createClient({ name: 'Bonsai', timezone: 'America/Sao_Paulo' });
  await getDb()
    .insert(clientUser)
    .values({ clientId: bonsai.id, userId: approver.id, role: RoleName.ClientAdmin });
  const bonsaiAccount = await createSocialAccount({ clientId: bonsai.id, username: 'bonsai' });

  const acmePost = await readyPost(s.client.id, s.account.id, { caption: 'Post da Acme' });
  const bonsaiPost = await readyPost(bonsai.id, bonsaiAccount.id, { caption: 'Post da Bonsai' });
  const acmeSent = await submitPostForApproval(ownerCtx, { postUlid: acmePost.ulid }, T0);
  const bonsaiSent = await submitPostForApproval(ownerCtx, { postUlid: bonsaiPost.ulid }, T0);
  const tokenFor = (links: typeof acmeSent.links, email: string) => {
    const issued = links.find((link) => link.recipientEmail === email);
    if (issued === undefined) {
      throw new Error(`sem link para ${email}`);
    }
    return tokenOf(issued.url);
  };
  const batch = await issueBatchLink(getDb(), {
    clientId: s.client.id,
    recipient: { email: approver.email.toUpperCase(), name: approver.name },
    createdBy: owner.id,
    deadlineHours: 48,
    now: T0,
  });
  return {
    ...s,
    approver,
    colleague,
    owner,
    ownerCtx,
    bonsai,
    acmePost,
    bonsaiPost,
    acmeToken: tokenFor(acmeSent.links, approver.email),
    colleagueToken: tokenFor(acmeSent.links, colleague.email),
    bonsaiToken: tokenFor(bonsaiSent.links, approver.email),
    batchToken: batch.token,
  };
}

/** Tudo o que uma reemissão grava: os links e as notificações (o e-mail sai pelo outbox). */
async function writtenState() {
  const db = getDb();
  return {
    links: await db.select().from(approvalLinks).orderBy(asc(approvalLinks.id)),
    notifications: (await db.select({ id: notifications.id }).from(notifications)).length,
  };
}

/** O link (de post ou de lote) do e-mail no cliente, o mais antigo primeiro. */
async function linkOf(
  email: string,
  scope: { postId: number } | { batchOfClient: number },
): Promise<typeof approvalLinks.$inferSelect> {
  const [row] = await getDb()
    .select()
    .from(approvalLinks)
    .where(
      and(
        'postId' in scope
          ? eq(approvalLinks.postId, scope.postId)
          : and(eq(approvalLinks.clientId, scope.batchOfClient), isNull(approvalLinks.postId)),
        sql`lower(${approvalLinks.recipientEmail}) = lower(${email})`,
      ),
    )
    .orderBy(asc(approvalLinks.id))
    .limit(1);
  if (row === undefined) {
    throw new Error(`sem link para ${email}`);
  }
  return row;
}

/** A reemissão é recusada com 409 e a mensagem que diz o que aconteceu e o que fazer. */
async function expectReissueRefused(
  ctx: Parameters<typeof reissueApprovalLink>[0],
  linkUlid: string,
  message: string,
): Promise<void> {
  const refused = await rejection(reissueApprovalLink(ctx, { linkUlid }, T2));
  expect(refused).toBeInstanceOf(DomainError);
  expect(refused).toMatchObject({ status: 409, code: 'recipient_not_approver', message });
}

async function expectRevoked(token: string, postUlid: string): Promise<void> {
  const view = await openMagicLinkPost(token, { ip: nextIp(), now: T2 });
  expect(view.kind).toBe('unavailable');
  const refused = await rejection(decideByMagicLink(token, { postUlid, decision: 'approved' }, T2));
  expect(refused).toBeInstanceOf(MagicLinkUnavailableError);
  expect(refused).toMatchObject({ status: 410, reason: 'revoked' });
}

async function expectValid(token: string): Promise<void> {
  const view = await openMagicLinkPost(token, { ip: nextIp(), now: T2 });
  expect(view.kind).toBe('post');
}

describe('link mágico de quem perde o acesso', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('"Remover acesso" revoga os links do e-mail neste cliente (post e lote, sem diferenciar maiúsculas); o de outro cliente e o do colega continuam', async () => {
    const s = await twoClientsScenario();

    const result = await unlinkUserFromClient(s.ownerCtx, s.client.ulid, s.approver.ulid, T1);
    expect(result).toEqual({
      message:
        'Marcos da Acme não tem mais acesso a Acme Café. Os links de aprovação enviados a essa pessoa para este cliente deixaram de valer.',
      revokedLinks: 2,
    });

    // Link do post da Acme: não abre nem decide.
    await expectRevoked(s.acmeToken, s.acmePost.ulid);
    expect((await reloadPost(s.acmePost)).status).toBe(PostStatus.AwaitingClient);
    // Lote da Acme (e-mail gravado em maiúsculas): também revogado.
    expect((await openMagicLinkBatch(s.batchToken, { ip: nextIp(), now: T2 })).kind).toBe(
      'unavailable',
    );
    // O colega da Acme continua decidindo.
    await expectValid(s.colleagueToken);
    // Na Bonsai a pessoa continua aprovadora: o link vale e decide.
    await expectValid(s.bonsaiToken);
    const decided = await decideByMagicLink(
      s.bonsaiToken,
      { postUlid: s.bonsaiPost.ulid, decision: 'approved' },
      T2,
    );
    expect(decided.message).toBe('Aprovado. A equipe já foi avisada.');
    expect((await reloadPost(s.bonsaiPost)).status).toBe(PostStatus.Approved);
  });

  it('"Mudar papel" de aprovador para visualizador revoga os links do e-mail em todos os clientes vinculados; o do colega continua', async () => {
    const s = await twoClientsScenario();

    const result = await changeUserRole(
      s.ownerCtx,
      s.approver.ulid,
      { role: RoleName.ClientViewer },
      T1,
    );
    expect(result).toEqual({
      message:
        'Marcos da Acme agora é Visualizador do cliente. Os links de aprovação enviados a essa pessoa deixaram de valer.',
      changed: true,
      reviewHref: null,
    });

    await expectRevoked(s.acmeToken, s.acmePost.ulid);
    await expectRevoked(s.bonsaiToken, s.bonsaiPost.ulid);
    expect((await openMagicLinkBatch(s.batchToken, { ip: nextIp(), now: T2 })).kind).toBe(
      'unavailable',
    );
    await expectValid(s.colleagueToken);

    // Voltar a aprovador não ressuscita nada nem fala de links.
    const back = await changeUserRole(
      s.ownerCtx,
      s.approver.ulid,
      { role: RoleName.ClientAdmin },
      T1,
    );
    expect(back.message).toBe('Marcos da Acme agora é Aprovador do cliente.');
    await expectRevoked(s.acmeToken, s.acmePost.ulid);
  });

  it('"Reemitir" depois de "Remover acesso": a linha do ex-aprovador não oferece o botão (diz por quê) e o caso de uso recusa com 409 sem gravar nada, no post e no lote; o colega e o outro cliente seguem (VS-02)', async () => {
    const s = await twoClientsScenario();
    await unlinkUserFromClient(s.ownerCtx, s.client.ulid, s.approver.ulid, T1);

    // Página do post (e painel da fila): sem "Reemitir" na linha dele, com o motivo no lugar.
    const panel = await getPostApprovalPanel(s.ctx.gestor, s.acmePost.ulid, T2);
    expect(panel.links.find((link) => link.recipientLabel === s.approver.name)).toMatchObject({
      unavailableReason: 'Este link foi revogado pela agência.',
      canRevoke: false,
      canReissue: false,
      notApproverNote: 'Não é mais aprovador deste cliente',
    });
    expect(panel.links.find((link) => link.recipientLabel === s.colleague.name)).toMatchObject({
      canReissue: true,
      reissueEmails: true,
      notApproverNote: null,
    });
    const queue = await getApprovalQueue(s.ctx.gestor, 'agency', { cliente: s.client.ulid }, T2);
    const card = queue.cards.find((item) => item.postUlid === s.acmePost.ulid);
    expect(card?.links.find((link) => link.recipientLabel === s.approver.name)).toMatchObject({
      canReissue: false,
      notApproverNote: 'Não é mais aprovador deste cliente',
    });

    // O caso de uso recusa (a remoção pode chegar entre a tela e o clique), sem gravar nada:
    // nenhum link novo, nenhuma revogação, nenhuma notificação, nenhum e-mail.
    const before = await writtenState();
    const mailsBefore = mailsTo(s.approver.email).length;
    const postLink = await linkOf(s.approver.email, { postId: s.acmePost.id });
    await expectReissueRefused(
      s.ctx.gestor,
      postLink.ulid,
      APPROVAL_MESSAGES.linkReissueNotApprover,
    );
    const batchLink = await linkOf(s.approver.email, { batchOfClient: s.client.id });
    await expectReissueRefused(
      s.ctx.gestor,
      batchLink.ulid,
      APPROVAL_MESSAGES.linkReissueNotApproverBatch,
    );
    expect(await writtenState()).toEqual(before);
    expect(mailsTo(s.approver.email)).toHaveLength(mailsBefore);

    // O colega da Acme continua recebendo link novo por e-mail.
    const colleagueLink = await linkOf(s.colleague.email, { postId: s.acmePost.id });
    const colleague = await reissueApprovalLink(s.ctx.gestor, { linkUlid: colleagueLink.ulid }, T2);
    expect(colleague).toMatchObject({ emailed: true, batch: false });
    // Na Bonsai a pessoa continua aprovadora: lá a reemissão sai, por e-mail.
    const bonsaiLink = await linkOf(s.approver.email, { postId: s.bonsaiPost.id });
    const bonsai = await reissueApprovalLink(s.ownerCtx, { linkUlid: bonsaiLink.ulid }, T2);
    expect(bonsai).toMatchObject({ emailed: true, batch: false });
    await expectValid(tokenOf(bonsai.link.url));
  });

  it('"Reemitir" depois de "Mudar papel" para visualizador: o visualizador revisa (Fase 5, A-D3), então o link novo sai "Só comenta", sem e-mail; de volta a aprovador, sai "Decide" e por e-mail (e-mail do link em maiúsculas inclusive) (VS-02, A1)', async () => {
    const s = await twoClientsScenario();
    await changeUserRole(s.ownerCtx, s.approver.ulid, { role: RoleName.ClientViewer }, T1);

    // ESPEC-FASE-5 (FA.4): a reemissão sai com o acesso do papel **atual**; quem continua entre
    // as pessoas da aprovação (o visualizador revisa) não recebe 409 — o link novo não decide.
    const panel = await getPostApprovalPanel(s.ownerCtx, s.bonsaiPost.ulid, T2);
    expect(panel.links.find((link) => link.recipientLabel === s.approver.name)).toMatchObject({
      canReissue: true,
      reissueEmails: false,
      notApproverNote: null,
    });
    const bonsaiLink = await linkOf(s.approver.email, { postId: s.bonsaiPost.id });
    const asReviewer = await reissueApprovalLink(s.ownerCtx, { linkUlid: bonsaiLink.ulid }, T2);
    expect(asReviewer).toMatchObject({ emailed: false, batch: false });
    expect(asReviewer.link.accessLabel).toBe('Só comenta');
    const batchLink = await linkOf(s.approver.email, { batchOfClient: s.client.id });

    // A regra é quem aprova agora: de volta a aprovador, a linha oferece "Reemitir" e ela sai.
    await changeUserRole(s.ownerCtx, s.approver.ulid, { role: RoleName.ClientAdmin }, T1);
    const back = await getPostApprovalPanel(s.ownerCtx, s.acmePost.ulid, T2);
    expect(back.links.find((link) => link.recipientLabel === s.approver.name)).toMatchObject({
      canReissue: true,
      notApproverNote: null,
    });
    const acmeLink = await linkOf(s.approver.email, { postId: s.acmePost.id });
    const reissued = await reissueApprovalLink(s.ownerCtx, { linkUlid: acmeLink.ulid }, T2);
    expect(reissued).toMatchObject({ emailed: true, batch: false });
    expect(reissued.link.accessLabel).toBe('Decide');
    await expectValid(tokenOf(reissued.link.url));
    // O link de lote foi gravado com o e-mail em maiúsculas: a comparação não diferencia.
    expect(batchLink.recipientEmail).toBe(s.approver.email.toUpperCase());
    const batch = await reissueApprovalLink(s.ownerCtx, { linkUlid: batchLink.ulid }, T2);
    expect(batch).toMatchObject({ batch: true });
  });

  it('desativar revoga os links válidos do e-mail em todos os clientes; usuário do cliente não é desativado por aqui (404)', async () => {
    const s = await approvalScenario();
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const post = await readyPost(s.client.id, s.account.id, { state: 'awaitingClient' });
    // O link mágico só sai para aprovadores do cliente; um link enviado ao e-mail de
    // alguém da agência só existe por outro caminho (dado importado do Laravel).
    const valid = await createApprovalLink({
      post,
      recipientEmail: s.gestor.email.toUpperCase(),
      recipientName: s.gestor.name,
      expiresAt: new Date(T0.getTime() + 48 * HOUR),
    });
    const expired = await createApprovalLink({
      post,
      recipientEmail: s.gestor.email,
      expiresAt: new Date(T0.getTime() - HOUR),
    });

    const result = await toggleUserActive(ctx, s.gestor.ulid, { active: false }, T1);
    expect(result.message).toBe(
      'Gabriel Gestor desativado(a). Ele(a) não consegue mais entrar e os links de aprovação enviados a ele(a) deixaram de valer; nada foi apagado.',
    );
    const rows = await getDb()
      .select({ id: approvalLinks.id, revokedAt: approvalLinks.revokedAt })
      .from(approvalLinks)
      .orderBy(approvalLinks.id);
    expect(rows).toEqual([
      { id: valid.link.id, revokedAt: T1 },
      // O vencido fica como estava: continua "vencido", não vira "revogado".
      { id: expired.link.id, revokedAt: null },
    ]);
    await expectRevoked(valid.token, post.ulid);

    // Reativar não mexe em link nenhum; desativar sem links usa o texto do Laravel.
    expect((await toggleUserActive(ctx, s.gestor.ulid, { active: true }, T1)).message).toBe(
      'Gabriel Gestor reativado(a).',
    );
    expect((await toggleUserActive(ctx, s.criador.ulid, { active: false }, T1)).message).toBe(
      'Carla Criadora desativado(a). Ele(a) não consegue mais entrar; nada foi apagado.',
    );

    // Usuário do cliente: não há desativação pela tela nem pelo caso de uso (AUTH-056).
    const approver = s.approver;
    if (approver === undefined) {
      throw new Error('cenário sem aprovador');
    }
    expect(
      await rejection(toggleUserActive(ctx, approver.ulid, { active: false }, T1)),
    ).toBeInstanceOf(NotFoundError);
  });

  it('envio que chega durante a remoção espera por ela e não emite link para quem saiu', async () => {
    const s = await approvalScenario();
    const approver = s.approver;
    if (approver === undefined) {
      throw new Error('cenário sem aprovador');
    }
    const post = await readyPost(s.client.id, s.account.id, { caption: 'Envio na remoção' });
    // A "remoção" em andamento: o vínculo apagado numa transação ainda aberta.
    const removal = await holdLock(
      'delete from client_user where client_id = $1 and user_id = $2',
      [s.client.id, approver.id],
    );
    const sending = settle(submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, T0));
    try {
      // O envio para no vínculo da pessoa (FOR SHARE em `approversOf`)...
      await waitForLockWaiters(1, 5_000);
    } finally {
      await removal.release();
    }
    const sent = await sending;
    expect(sent.ok, String(!sent.ok && sent.error)).toBe(true);
    // ...e, com a remoção confirmada, já não a encontra: nenhum link para o e-mail dela.
    const links = await linksOf(post);
    expect(links.filter((link) => link.recipientEmail === approver.email)).toEqual([]);
  });

  it('remoção que chega durante o envio espera por ele e revoga o link que ele acabou de emitir', async () => {
    const s = await approvalScenario();
    const approver = s.approver;
    if (approver === undefined) {
      throw new Error('cenário sem aprovador');
    }
    const owner = await createUser({ role: RoleName.Owner });
    const post = await readyPost(s.client.id, s.account.id, { caption: 'Remoção no envio' });
    // O envio passa por `approversOf` e para ao gravar o link.
    const hold = await holdLock('lock table approval_links in share mode');
    const sending = settle(submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, T0));
    let removing: ReturnType<typeof settle<Awaited<ReturnType<typeof unlinkUserFromClient>>>>;
    try {
      await waitForLockWaiters(1, 5_000);
      // A remoção espera o envio no vínculo da pessoa.
      removing = settle(
        unlinkUserFromClient(await contextFor(owner), s.client.ulid, approver.ulid, T1),
      );
      await waitForLockWaiters(2, 5_000);
    } finally {
      await hold.release();
    }
    const [sent, removed] = await Promise.all([sending, removing]);
    expect(sent.ok, String(!sent.ok && sent.error)).toBe(true);
    expect(removed).toMatchObject({ ok: true, value: { revokedLinks: 1 } });
    const [link] = await getDb()
      .select()
      .from(approvalLinks)
      .where(
        and(
          eq(approvalLinks.postId, post.id),
          sql`lower(${approvalLinks.recipientEmail}) = lower(${approver.email})`,
        ),
      );
    expect(link?.revokedAt).toEqual(T1);
  });
  it('remoção durante a reemissão do link da mesma pessoa: sem impasse (40P01); a reemissão termina e a remoção revoga o link novo', async () => {
    const s = await approvalScenario();
    const approver = s.approver;
    if (approver === undefined) {
      throw new Error('cenário sem aprovador');
    }
    const owner = await createUser({ role: RoleName.Owner });
    const post = await readyPost(s.client.id, s.account.id, { caption: 'Reemissão na remoção' });
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, T0);
    const [old] = (await linksOf(post)).filter((link) => link.recipientEmail === approver.email);
    if (old === undefined) {
      throw new Error('sem link do aprovador');
    }
    // A reemissão já travou o link da linha e para ao revogar (UPDATE em approval_links).
    const hold = await holdLock('lock table approval_links in share mode');
    const reissuing = settle(reissueApprovalLink(s.ctx.gestor, { linkUlid: old.ulid }, T1));
    let removing: ReturnType<typeof settle<Awaited<ReturnType<typeof unlinkUserFromClient>>>>;
    try {
      await waitForLockWaiters(1, 5_000);
      removing = settle(
        unlinkUserFromClient(await contextFor(owner), s.client.ulid, approver.ulid, T2),
      );
      await waitForLockWaiters(2, 5_000);
    } finally {
      await hold.release();
    }
    const [reissued, removed] = await Promise.all([reissuing, removing]);
    // Antes, a reemissão segurava o link e esperava o vínculo (FOR SHARE em
    // `approversOf`), e a remoção segurava o vínculo e esperava o link: o
    // Postgres abortava uma das duas com 40P01 e a pessoa via o erro genérico.
    for (const outcome of [reissued, removed]) {
      if (!outcome.ok) {
        throw new Error(`falhou com SQLSTATE ${sqlState(outcome.error)}: ${String(outcome.error)}`);
      }
    }
    expect(reissued).toMatchObject({ ok: true, value: { batch: false } });
    expect(removed).toMatchObject({ ok: true, value: { revokedLinks: 1 } });
    const mine = (await linksOf(post)).filter((link) => link.recipientEmail === approver.email);
    expect(mine).toHaveLength(2);
    expect(mine.every((link) => link.revokedAt !== null)).toBe(true);
    expect(mine.find((link) => link.id !== old.id)?.revokedAt).toEqual(T2);
  });
  it('remoção durante o "Enviar para aprovação" do composer num post aprovado (o salvamento revoga os links antigos): sem impasse (40P01); a remoção revoga o link novo', async () => {
    const s = await approvalScenario();
    const approver = s.approver;
    if (approver === undefined) {
      throw new Error('cenário sem aprovador');
    }
    const owner = await createUser({ role: RoleName.Owner });
    const post = await readyPost(s.client.id, s.account.id, {
      caption: 'Aprovado antes',
      scheduledAt: new Date('2026-03-20T21:00:00.000Z'),
    });
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, T0);
    const issued = sent.links.find((link) => link.recipientEmail === approver.email);
    if (issued === undefined) {
      throw new Error('sem link do aprovador');
    }
    await decideByMagicLink(tokenOf(issued.url), { postUlid: post.ulid, decision: 'approved' }, T0);
    expect((await reloadPost(post)).status).toBe(PostStatus.Approved);
    // O composer salva (o post volta ao cliente e os links da versão 1 são
    // revogados, com as linhas travadas) e para ao abrir o pedido.
    const hold = await holdLock('lock table approvals in share mode');
    const submitting = settle(
      saveAndSubmitForApproval(
        s.ctx.gestor,
        {
          postUlid: post.ulid,
          expectedVersion: '1',
          expectedStatus: PostStatus.Approved,
          type: 'feed_image',
          caption: 'Aprovado depois',
          socialAccount: s.account.ulid,
          scheduledAt: '2026-03-20T18:00',
          media: await mediaUlidsOf(post),
        },
        T1,
      ),
    );
    let removing: ReturnType<typeof settle<Awaited<ReturnType<typeof unlinkUserFromClient>>>>;
    try {
      await waitForLockWaiters(1, 5_000);
      removing = settle(
        unlinkUserFromClient(await contextFor(owner), s.client.ulid, approver.ulid, T2),
      );
      await waitForLockWaiters(2, 5_000);
    } finally {
      await hold.release();
    }
    const [submitted, removed] = await Promise.all([submitting, removing]);
    // Antes, o composer segurava os links revogados no salvamento e esperava o
    // vínculo (FOR SHARE em `approversOf`), e a remoção segurava o vínculo e
    // esperava esses links: o Postgres abortava uma das duas com 40P01.
    for (const outcome of [submitted, removed]) {
      if (!outcome.ok) {
        throw new Error(`falhou com SQLSTATE ${sqlState(outcome.error)}: ${String(outcome.error)}`);
      }
    }
    expect(removed).toMatchObject({ ok: true, value: { revokedLinks: 1 } });
    const mine = (await linksOf(post)).filter((link) => link.recipientEmail === approver.email);
    expect(mine.map((link) => [link.boundVersion, link.revokedAt !== null])).toEqual([
      [1, true],
      [2, true],
    ]);
    expect(mine[1]?.revokedAt).toEqual(T2);
  });
});
