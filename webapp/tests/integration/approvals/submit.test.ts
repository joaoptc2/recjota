import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { approvalLinks, approvals, clients, notifications, posts } from '@/server/db/schema';
import { getQueue, QueueName } from '@/server/jobs/queues';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { sanitizeString } from '@/server/lib/logger';
import { setMailDispatcher } from '@/server/mail/send';
import {
  saveAndSubmitForApproval,
  submitPostForApproval,
} from '@/server/modules/approvals/actions/submit';
import { savePostDraft } from '@/server/modules/posts/actions/save-post';
import { ApprovalStatus, PostStatus, RoleName } from '@/shared/enums';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import { COMPOSER_MESSAGES } from '@/shared/rules/posts';
import {
  approvalScenario,
  approvalsOf,
  linksOf,
  mediaUlidsOf,
  notificationsOf,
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
  createMediaAsset,
  createPost,
  createSocialAccount,
  createUser,
  hashToken,
} from '../../helpers/factories';
import { linkIn, mailsTo, useInlineMail } from '../../helpers/mail';

/**
 * Envio para aprovação (`RequestApproval`, `SendApprovalRequest`,
 * `PostComposer::sendForApproval`): ApprovalFlowTest e as decisões da
 * ARQUITETURA (seção 21) contra o Postgres real.
 */

const NOW = new Date('2026-03-10T15:00:00.000Z');

describe('enviar para aprovação', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('sem revisão interna: pedido da versão atual, um link por aprovador e o e-mail dele (APROVACAO-217)', async () => {
    const s = await approvalScenario({ approvers: 2 });
    const post = await readyPost(s.client.id, s.account.id);
    const result = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);

    expect(result.outcome).toBe('client');
    expect(result.emails).toBe(2);
    expect(result.links.map((link) => link.recipientEmail)).toEqual(
      // Por nome (ICU), como os demais nomes das telas.
      [...s.approvers]
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
        .map((approver) => approver.email),
    );
    expect(result.links[0]?.url).toContain('/aprovar/');
    const saved = await reloadPost(post);
    expect(saved.status).toBe(PostStatus.AwaitingClient);
    expect(saved.approvalStatus).toBe(ApprovalStatus.Pending);
    const [approval] = await approvalsOf(post);
    expect(approval).toMatchObject({
      postVersion: 1,
      status: ApprovalStatus.Pending,
      requestedBy: s.gestor.id,
      requestedAt: NOW,
      // Prazo padrão de 48 h (APROVACAO-017, APROVACAO-020).
      dueAt: new Date('2026-03-12T15:00:00.000Z'),
    });
    const links = await linksOf(post);
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link).toMatchObject({
        boundVersion: 1,
        maxUses: 20,
        usedCount: 0,
        createdBy: s.gestor.id,
        // 48 h × 3 = 144 h (APROVACAO-028).
        expiresAt: new Date('2026-03-16T15:00:00.000Z'),
      });
    }
    // O token em claro nunca vai ao banco (APROVACAO-236).
    const token = tokenOf(result.links[0]?.url ?? '');
    expect(links).toHaveLength(2);
    expect(token).toMatch(/^[A-Za-z0-9]{64}$/);
    expect(links.map((link) => link.token)).toContain(hashToken(token));
    expect(links.map((link) => link.token)).not.toContain(token);

    // E-mail do aprovador: assunto, link pessoal, texto e o gestor não recebe (APROVACAO-152 a 154).
    const [mail] = mailsTo(s.approver?.email ?? '');
    expect(mail?.subject).toBe('Aprovação pendente — Acme Café');
    expect(mail?.text).toContain('Olá, Marcos.');
    expect(mail?.text).toContain(
      'A equipe preparou um conteúdo para Acme Café e precisa do seu aval.',
    );
    expect(mail?.text).toContain('Peça para aprovação #cafe');
    // Prazo e validade no fuso do cliente (São Paulo, UTC-3).
    expect(mail?.text).toContain('Se puder responder até 12/03/2026 12:00');
    expect(mail?.text).toContain('Este link é pessoal e vale até 16/03/2026 12:00');
    expect(linkIn(mail as NonNullable<typeof mail>, '/aprovar/').href).toBe(
      result.links.find((link) => link.recipientEmail === s.approver?.email)?.url,
    );
    expect(mailsTo(s.gestor.email)).toHaveLength(0);
    expect(mail?.html).toContain('Ver e aprovar');

    // Registro em notifications na forma do Laravel, sem a URL (APROVACAO-155, APROVACAO-318).
    const [row] = await notificationsOf(s.approver?.id ?? 0);
    expect(row?.type).toBe('PostAwaitingApproval');
    expect(row?.data).toEqual({
      tipo: 'aprovacao_pendente',
      post_id: post.id,
      post_ulid: post.ulid,
      cliente: 'Acme Café',
      prazo: '2026-03-12T15:00:00+00:00',
    });
    expect(JSON.stringify(row?.data)).not.toContain(token);
  });

  it('cliente sem aprovador: um link avulso e nenhum e-mail (APROVACAO-218, APROVACAO-023)', async () => {
    const s = await approvalScenario({ approvers: 0 });
    const post = await readyPost(s.client.id, s.account.id);
    const result = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    expect(result.withoutApprover).toBe(true);
    expect(result.emails).toBe(0);
    expect(result.links).toHaveLength(1);
    expect(result.links[0]).toMatchObject({ recipientEmail: null, recipientName: null });
    expect(result.links[0]?.url).toContain('/aprovar/');
    expect(result.links[0]?.whatsAppUrl.startsWith('https://wa.me/?text=')).toBe(true);
    expect(decodeURIComponent(result.links[0]?.whatsAppUrl ?? '')).toContain(
      'Oi! Separei um post de Acme Café para você aprovar.',
    );
  });

  it('só client_admin ativo do tipo cliente recebe (APROVACAO-021, APROVACAO-107)', async () => {
    const s = await approvalScenario();
    // Desativado, visualizador e criador vinculado não recebem.
    await createUser({ role: RoleName.ClientAdmin, clients: [s.client], isActive: false });
    const post = await readyPost(s.client.id, s.account.id);
    const result = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    expect(result.links.map((link) => link.recipientEmail)).toEqual([s.approver?.email]);
    expect(mailsTo(s.viewer.email)).toHaveLength(0);
    expect(mailsTo(s.criador.email)).toHaveLength(0);
  });

  it('com revisão interna: vai para "Em revisão interna", sem pedido nem e-mail (APROVACAO-049, POSTS-206, APROVACAO-337)', async () => {
    const s = await approvalScenario({ client: { settings: { internalReviewRequired: true } } });
    const post = await readyPost(s.client.id, s.account.id, {
      status: PostStatus.ChangesRequested,
      approvalStatus: ApprovalStatus.ChangesRequested,
    });
    const result = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    expect(result.outcome).toBe('internal_review');
    const saved = await reloadPost(post);
    expect(saved.status).toBe(PostStatus.InReview);
    // A revisão interna não mexe no approval_status.
    expect(saved.approvalStatus).toBe(ApprovalStatus.ChangesRequested);
    expect(await approvalsOf(post)).toHaveLength(0);
    expect(await linksOf(post)).toHaveLength(0);
    expect(mailsTo(s.approver?.email ?? '')).toHaveLength(0);

    // Saída da revisão interna: o envio seguinte vai ao cliente (APROVACAO-051).
    const second = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    expect(second.outcome).toBe('client');
    expect((await reloadPost(post)).status).toBe(PostStatus.AwaitingClient);
    expect(mailsTo(s.approver?.email ?? '')).toHaveLength(1);
  });

  it('pedido duplicado não gera dois registros; reenvio emite links novos e mantém os antigos (APROVACAO-226, APROVACAO-024, APROVACAO-189)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    const first = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const second = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    expect(first.approvalCreated).toBe(true);
    expect(second.approvalCreated).toBe(false);
    expect(await approvalsOf(post)).toHaveLength(1);
    const links = await linksOf(post);
    expect(links).toHaveLength(2);
    expect(links.every((link) => link.revokedAt === null)).toBe(true);
    expect(mailsTo(s.approver?.email ?? '')).toHaveLength(2);
  });

  it('reenvio com o prazo vencido renova o prazo e o lembrete (APROVACAO-287)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id, { status: PostStatus.AwaitingClient });
    const old = await createApproval({
      post,
      dueAt: new Date('2026-03-01T00:00:00.000Z'),
      remindedAt: new Date('2026-02-28T00:00:00.000Z'),
    });
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const [approval] = await approvalsOf(post);
    expect(approval?.id).toBe(old.id);
    expect(approval?.dueAt).toEqual(new Date('2026-03-12T15:00:00.000Z'));
    expect(approval?.remindedAt).toBeNull();
    expect(mailsTo(s.approver?.email ?? '')[0]?.text).toContain('responder até 12/03/2026 12:00');
  });

  it('dois envios simultâneos abrem um pedido só e mandam um lote de e-mails (APROVACAO-307)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    const attempts = await Promise.allSettled([
      submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid, expectedStatus: 'draft' }, NOW),
      submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid, expectedStatus: 'draft' }, NOW),
    ]);
    const ok = attempts.filter((attempt) => attempt.status === 'fulfilled');
    const failed = attempts.filter((attempt) => attempt.status === 'rejected');
    expect(ok).toHaveLength(1);
    expect(failed).toHaveLength(1);
    const reason = (failed[0] as PromiseRejectedResult).reason;
    expect(reason).toBeInstanceOf(DomainError);
    expect((reason as DomainError).status).toBe(409);
    expect((reason as DomainError).message).toContain('agora está "Aguardando cliente"');
    expect(await approvalsOf(post)).toHaveLength(1);
    expect(await linksOf(post)).toHaveLength(1);
    expect(mailsTo(s.approver?.email ?? '')).toHaveLength(1);
  });

  it('o índice único parcial barra dois pedidos pendentes da mesma versão', async () => {
    const post = await createPost({ state: 'awaitingClient' });
    await createApproval({ post });
    await expect(createApproval({ post })).rejects.toThrow();
    // Decidido não conta: outro pendente da mesma versão pode nascer (reenvio depois de ajustes).
    await getDb().update(approvals).set({ status: ApprovalStatus.ChangesRequested });
    await expect(createApproval({ post })).resolves.toBeDefined();
  });

  it('o criador não envia (403) e nada muda (POSTS-225, APROVACAO-200)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await expect(
      submitPostForApproval(s.ctx.criador, { postUlid: post.ulid }, NOW),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect((await reloadPost(post)).status).toBe(PostStatus.Draft);
    expect(await approvalsOf(post)).toHaveLength(0);
  });

  it('post de outro cliente → 403; inexistente ou malformado → 404', async () => {
    const s = await approvalScenario();
    const other = await createClient();
    const alheio = await createPost({ clientId: other.id });
    await expect(
      submitPostForApproval(s.ctx.gestor, { postUlid: alheio.ulid }, NOW),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      submitPostForApproval(s.ctx.gestor, { postUlid: '01HZZZZZZZZZZZZZZZZZZZZZZZ' }, NOW),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      submitPostForApproval(s.ctx.gestor, { postUlid: 'abc' }, NOW),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('com bloqueios: erro no campo caption com a lista (APROVACAO-048, POSTS-133)', async () => {
    const s = await approvalScenario();
    const post = await createPost({ clientId: s.client.id, socialAccountId: s.account.id });
    const error = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors.caption).toEqual([
      'Corrija os pontos listados antes de enviar para aprovação.',
    ]);
    expect((error as ValidationError).details?.blockers).toContain(COMPOSER_MESSAGES.noMedia);
    expect((await reloadPost(post)).status).toBe(PostStatus.Draft);
  });

  it('aprovado ou agendado não reabre a aprovação sem mudança (APROVACAO-303)', async () => {
    const s = await approvalScenario();
    for (const state of ['approved', 'scheduled'] as const) {
      const post = await readyPost(s.client.id, s.account.id, { state });
      const error = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW).catch(
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).message).toBe(APPROVAL_MESSAGES.alreadyApproved);
      expect((await reloadPost(post)).approvedVersion).toBe(1);
    }
  });

  it('reprovado é corrigido e reenviado passando por rascunho; falhou é recusado com o que fazer (APROVACAO-209, POSTS-224)', async () => {
    const s = await approvalScenario();
    const rejected = await readyPost(s.client.id, s.account.id, {
      status: PostStatus.Rejected,
      approvalStatus: ApprovalStatus.Rejected,
    });
    const result = await submitPostForApproval(s.ctx.gestor, { postUlid: rejected.ulid }, NOW);
    expect(result.outcome).toBe('client');
    expect(await reloadPost(rejected)).toMatchObject({
      status: PostStatus.AwaitingClient,
      approvalStatus: ApprovalStatus.Pending,
    });
    const failed = await readyPost(s.client.id, s.account.id, { state: 'failed' });
    const error = await submitPostForApproval(s.ctx.gestor, { postUlid: failed.ulid }, NOW).catch(
      (caught: unknown) => caught,
    );
    expect((error as DomainError).message).toBe(APPROVAL_MESSAGES.failedPost);
  });

  it('cliente sem aprovação obrigatória: o envio abre pedido e volta o approval_status para pendente (POSTS-227, APROVACAO-289)', async () => {
    const s = await approvalScenario({ client: { settings: { approvalRequired: false } } });
    const post = await readyPost(s.client.id, s.account.id, {
      approvalStatus: ApprovalStatus.NotRequired,
    });
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    expect((await reloadPost(post)).approvalStatus).toBe(ApprovalStatus.Pending);
  });

  it('versão ou situação diferente da tela → 409 sem enviar; a frase da versão não culpa outra janela nem outra pessoa (pode ter sido esta aba)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    const versionError = await submitPostForApproval(
      s.ctx.gestor,
      { postUlid: post.ulid, expectedVersion: '2' },
      NOW,
    ).catch((error: unknown) => error);
    expect(versionError).toMatchObject({ status: 409, code: 'post_version_conflict' });
    expect((versionError as DomainError).message).toBe(
      'Este post mudou depois que esta tela abriu (agora está na versão 1). Atualize a página para ver a versão atual antes de enviar.',
    );
    expect((versionError as DomainError).message).not.toMatch(/outra janela|outra pessoa/);
    await expect(
      submitPostForApproval(
        s.ctx.gestor,
        { postUlid: post.ulid, expectedStatus: 'in_review' },
        NOW,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(await approvalsOf(post)).toHaveLength(0);
  });

  it('cliente arquivado: não envia (404)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, s.client.id));
    await expect(
      submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('e-mail de aprovação vai para a fila com o job apagado ao terminar; nada de token nos logs (APROVACAO-318)', async () => {
    setMailDispatcher(null);
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    const result = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const [job] = await getQueue(QueueName.Mail).getJobs(['waiting']);
    expect(job?.data.template).toBe('approval-requested');
    expect(job?.opts.removeOnComplete).toBe(true);
    expect(job?.opts.removeOnFail).toBe(true);
    // O logger mascara a URL do link em qualquer texto.
    const url = result.links[0]?.url ?? '';
    expect(sanitizeString(`falhou ao enviar ${url}`)).not.toContain(tokenOf(url));
    const rows = await getDb().select().from(notifications);
    expect(JSON.stringify(rows)).not.toContain(tokenOf(url));
  });
});

describe('enviar pelo composer (salva e envia na mesma transação)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  function form(
    post: { ulid: string; currentVersion: number },
    overrides: Record<string, unknown> = {},
  ) {
    return {
      postUlid: post.ulid,
      expectedVersion: String(post.currentVersion),
      type: 'feed_image',
      caption: 'Legenda nova #cafe',
      socialAccount: undefined as string | undefined,
      scheduledAt: '',
      media: [] as string[],
      ...overrides,
    };
  }

  it('salva o conteúdo, gera a versão e abre o pedido da versão salva (POSTS-075, POSTS-077)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    const media = await mediaUlidsOf(post);
    const result = await saveAndSubmitForApproval(
      s.ctx.gestor,
      form(post, {
        socialAccount: s.account.ulid,
        media,
        scheduledAt: '2026-12-20T18:00',
        expectedStatus: 'draft',
      }),
      NOW,
    );
    const saved = await reloadPost(post);
    expect(saved.caption).toBe('Legenda nova #cafe');
    expect(saved.currentVersion).toBe(2);
    expect(saved.status).toBe(PostStatus.AwaitingClient);
    expect(result.created).toBe(false);
    const [approval] = await approvalsOf(post);
    expect(approval?.postVersion).toBe(2);
    expect((await linksOf(post))[0]?.boundVersion).toBe(2);
    // O composer não emite link avulso: leva à página do post.
    expect(result.links).toHaveLength(1);
  });

  it('com bloqueios nada é salvo (APROVACAO-048)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    const error = await saveAndSubmitForApproval(
      s.ctx.gestor,
      form(post, { socialAccount: s.account.ulid, media: [] }),
      NOW,
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors.caption).toEqual([
      COMPOSER_MESSAGES.fixBeforeSending,
    ]);
    const saved = await reloadPost(post);
    expect(saved.caption).toBe('Peça para aprovação #cafe');
    expect(saved.currentVersion).toBe(1);
  });

  it('o criador não envia nem salva por este botão (403)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    await expect(
      saveAndSubmitForApproval(s.ctx.criador, form(post, { socialAccount: s.account.ulid }), NOW),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect((await reloadPost(post)).caption).toBe('Peça para aprovação #cafe');
  });

  it('cliente sem aprovador: pedido aberto, sem link avulso (APROVACAO-198)', async () => {
    const s = await approvalScenario({ approvers: 0 });
    const post = await readyPost(s.client.id, s.account.id);
    const media = await mediaUlidsOf(post);
    const result = await saveAndSubmitForApproval(
      s.ctx.gestor,
      form(post, {
        caption: 'Peça para aprovação #cafe',
        socialAccount: s.account.ulid,
        media,
        scheduledAt: '2026-12-20T18:00',
      }),
      NOW,
    );
    expect(result.withoutApprover).toBe(true);
    expect(result.links).toEqual([]);
    expect(await approvalsOf(post)).toHaveLength(1);
    expect(await linksOf(post)).toHaveLength(0);
  });

  it('a situação da tela passa pelo Zod: diferente da gravada → 409; fora do enum (até com NUL) vale como ausente', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    const media = await mediaUlidsOf(post);
    const base = form(post, {
      socialAccount: s.account.ulid,
      media,
      scheduledAt: '2026-12-20T18:00',
    });
    await expect(
      saveAndSubmitForApproval(s.ctx.gestor, { ...base, expectedStatus: 'in_review' }, NOW),
    ).rejects.toMatchObject({ status: 409, code: 'post_status_conflict' });
    expect((await reloadPost(post)).currentVersion).toBe(1);
    const result = await saveAndSubmitForApproval(
      s.ctx.gestor,
      { ...base, expectedStatus: 'dr\u0000aft' },
      NOW,
    );
    expect(result.post.status).toBe(PostStatus.AwaitingClient);
  });

  it('envio durante o salvamento automático: o segundo recebe 409, sem pedido duplicado', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    const media = await mediaUlidsOf(post);
    const base = form(post, {
      socialAccount: s.account.ulid,
      media,
      scheduledAt: '2026-12-20T18:00',
    });
    const results = await Promise.allSettled([
      savePostDraft(
        s.ctx.gestor,
        { ...base, caption: 'Do salvamento automático' },
        { mode: 'autosave' },
      ),
      saveAndSubmitForApproval(s.ctx.gestor, { ...base, expectedStatus: 'draft' }, NOW),
    ]);
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((status) => status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect((rejected.reason as DomainError).status).toBe(409);
    expect((await approvalsOf(post)).length).toBeLessThanOrEqual(1);
  });

  it('post novo: cria e envia (um só clique)', async () => {
    const s = await approvalScenario();
    const asset = await createMediaAsset({ clientId: s.client.id });
    const result = await saveAndSubmitForApproval(
      s.ctx.gestor,
      {
        clientUlid: s.client.ulid,
        type: 'feed_image',
        caption: 'Post novo',
        socialAccount: s.account.ulid,
        media: [asset.ulid],
        scheduledAt: '2026-12-20T18:00',
      },
      NOW,
    );
    expect(result.created).toBe(true);
    const [created] = await getDb().select().from(posts).where(eq(posts.id, result.post.id));
    expect(created?.status).toBe(PostStatus.AwaitingClient);
    expect(await getDb().select().from(approvalLinks)).toHaveLength(1);
  });

  it('com contas extras: os irmãos nascem rascunho e só o principal vai ao cliente (POSTS-306)', async () => {
    const s = await approvalScenario();
    const second = await createSocialAccount({ clientId: s.client.id, username: 'acme_loja' });
    const asset = await createMediaAsset({ clientId: s.client.id });
    const result = await saveAndSubmitForApproval(
      s.ctx.gestor,
      {
        clientUlid: s.client.ulid,
        type: 'feed_image',
        caption: 'Post com irmão',
        socialAccount: s.account.ulid,
        media: [asset.ulid],
        extraAccounts: [second.ulid],
        scheduledAt: '2026-12-20T18:00',
      },
      NOW,
    );
    const all = await getDb().select().from(posts).orderBy(posts.id);
    expect(all).toHaveLength(2);
    const sibling = all.find((post) => post.id !== result.post.id);
    expect(result.post.status).toBe(PostStatus.AwaitingClient);
    expect(sibling).toMatchObject({
      socialAccountId: second.id,
      siblingGroupId: result.post.id,
      status: PostStatus.Draft,
    });
    expect(await approvalsOf(result.post)).toHaveLength(1);
    expect(await approvalsOf({ id: sibling?.id ?? 0 })).toHaveLength(0);
  });

  it('gestor de outro cliente → 403', async () => {
    const s = await approvalScenario();
    const other = await createClient();
    await createClientSettings(other);
    const outsider = await createUser({ role: RoleName.Gestor, clients: [other] });
    const post = await readyPost(s.client.id, s.account.id);
    await expect(
      saveAndSubmitForApproval(await contextFor(outsider), form(post), NOW),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
