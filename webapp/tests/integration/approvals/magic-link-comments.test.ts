import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { RATE_LIMITS, rateLimitIp, throttle } from '@/server/auth/rate-limit';
import { getDb } from '@/server/db/client';
import { approvalLinks, clients, clientUser } from '@/server/db/schema';
import {
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  ValidationError,
} from '@/server/lib/errors';
import { commentByMagicLink, createPostComment } from '@/server/modules/approvals/actions/comment';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { issueBatchLink, issuePostLink } from '@/server/modules/approvals/links';
import { openMagicLinkBatch, openMagicLinkPost } from '@/server/modules/approvals/magic-link';
import { MagicLinkUnavailableError } from '@/server/modules/approvals/magic-link-errors';
import { ApprovalLinkAccess, ApprovalRole, ApprovalStatus } from '@/shared/enums';
import { VIDEO_REVIEW_MESSAGES } from '@/shared/rules/video-review';
import {
  approvalScenario,
  commentsOf,
  linksOf,
  reloadPost,
  tokenOf,
} from '../../helpers/approvals';
import { resetDb, resetRedis } from '../../helpers/db';
import { createMediaAsset } from '../../helpers/factories';
import { createApprovalGuest } from '../../helpers/fase5';
import { useInlineMail } from '../../helpers/mail';
import { newVersionWith, videoPost } from '../../helpers/video-review';

/**
 * Comentário avulso pelo link mágico (ESPEC-FASE-5, V-D12; V.8): sem login, sem gastar uso do
 * link, com limites próprios no Redis, respeitando o acesso do link (A-D6) e o papel atual de quem
 * o recebeu; só enquanto há pedido pendente da versão atual; tenancy por link e por post.
 */

const NOW = new Date('2026-03-10T15:00:00.000Z');
let ipSeq = 0;
const nextIp = () => `203.0.113.${(ipSeq++ % 250) + 1}`;

async function scenario() {
  const s = await approvalScenario();
  if (s.approver === undefined || s.ctx.approver === null) throw new Error('sem aprovador');
  const { post, video } = await videoPost(s.client.id, s.account.id, { seconds: 45 });
  const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
  const issued = sent.links.find((link) => link.recipientEmail === s.approver?.email);
  if (issued === undefined) throw new Error('sem link do aprovador');
  return { ...s, approver: s.approver, post, video, token: tokenOf(issued.url) };
}

describe('comentário pelo link mágico', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('grava o comentário no tempo com o nome e o e-mail do destinatário, sem gastar uso do link, e devolve a conversa', async () => {
    const s = await scenario();
    await openMagicLinkPost(s.token, { ip: nextIp(), now: NOW });
    const usedBefore = (await linksOf(s.post))[0]?.usedCount;
    const result = await commentByMagicLink(
      s.token,
      { postUlid: s.post.ulid, body: 'Corta aqui', mediaUlid: s.video.ulid, timecode: '0:12' },
      { ip: nextIp(), now: NOW },
    );
    expect(result.message).toBe(VIDEO_REVIEW_MESSAGES.commentSavedLink);
    expect(result.data.comments[0]).toMatchObject({
      authorName: 'Marcos da Acme',
      body: 'Corta aqui',
      timecodeLabel: '0:12',
      deliveryLabel: 'V1',
      mediaLabel: 'Vídeo 1',
    });
    const [row] = await commentsOf(s.post);
    expect(row).toMatchObject({
      userId: null,
      guestName: 'Marcos da Acme',
      guestEmail: s.approver.email,
      isInternal: false,
      postVersion: 1,
      timecodeMs: 12_000,
      mediaAssetId: s.video.id,
    });
    expect((await linksOf(s.post))[0]?.usedCount).toBe(usedBefore);
    // A tela do link mostra o comentário com o tempo e diz que comenta.
    const view = await openMagicLinkPost(s.token, { ip: nextIp(), now: NOW });
    expect(view).toMatchObject({ kind: 'post', canComment: true, needsName: false });
    if (view.kind !== 'post') throw new Error('tela errada');
    expect(view.media[0]).toMatchObject({ ulid: s.video.ulid, durationMs: 45_000 });
    expect(view.media[0]?.videoUrl).toMatch(/^\/aprovar\/midia\//);
    expect(view.comments[0]).toMatchObject({ timecodeLabel: '0:12' });
  });

  it('revogado → 404; vencido → 410; post editado → 410; depois da decisão → 409 (comentários fechados)', async () => {
    const s = await scenario();
    const [link] = await linksOf(s.post);
    if (link === undefined) throw new Error('sem link');

    const late = new Date(link.expiresAt.getTime() + 1000);
    await expect(
      commentByMagicLink(
        s.token,
        { postUlid: s.post.ulid, body: 'x' },
        { ip: nextIp(), now: late },
      ),
    ).rejects.toBeInstanceOf(MagicLinkUnavailableError);

    await decideByMagicLink(
      s.token,
      { postUlid: s.post.ulid, decision: ApprovalStatus.ChangesRequested, note: 'Ajustes' },
      NOW,
    );
    await expect(
      commentByMagicLink(s.token, { postUlid: s.post.ulid, body: 'x' }, { ip: nextIp(), now: NOW }),
    ).rejects.toMatchObject({ status: 409, message: VIDEO_REVIEW_MESSAGES.commentsClosed });

    const v2 = await createMediaAsset({ clientId: s.client.id, kind: 'video' });
    await newVersionWith(s.post, [v2]);
    await expect(
      commentByMagicLink(s.token, { postUlid: s.post.ulid, body: 'x' }, { ip: nextIp(), now: NOW }),
    ).rejects.toMatchObject({ status: 410, reason: 'stale_version' });

    await getDb()
      .update(approvalLinks)
      .set({ revokedAt: NOW, boundVersion: (await reloadPost(s.post)).currentVersion })
      .where(eq(approvalLinks.id, link.id));
    await expect(
      commentByMagicLink(s.token, { postUlid: s.post.ulid, body: 'x' }, { ip: nextIp(), now: NOW }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      commentByMagicLink(
        'token-que-nao-existe',
        { postUlid: s.post.ulid, body: 'x' },
        {
          ip: nextIp(),
          now: NOW,
        },
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(await commentsOf(s.post)).toHaveLength(1); // só a nota da decisão
  });

  it('link esgotado ainda comenta (o comentário não gasta uso); cliente arquivado → 404', async () => {
    const s = await scenario();
    const [link] = await linksOf(s.post);
    if (link === undefined) throw new Error('sem link');
    await getDb()
      .update(approvalLinks)
      .set({ usedCount: link.maxUses })
      .where(eq(approvalLinks.id, link.id));
    await commentByMagicLink(
      s.token,
      { postUlid: s.post.ulid, body: 'Mesmo esgotado' },
      { ip: nextIp(), now: NOW },
    );
    expect((await linksOf(s.post))[0]?.usedCount).toBe(link.maxUses);
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, s.client.id));
    await expect(
      commentByMagicLink(s.token, { postUlid: s.post.ulid, body: 'x' }, { ip: nextIp(), now: NOW }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('link avulso sem destinatário: "Seu nome" é obrigatório; com o nome, vale', async () => {
    const s = await scenario();
    const issued = await issuePostLink(getDb(), {
      post: await reloadPost(s.post),
      recipient: null,
      createdBy: s.gestor.id,
      deadlineHours: 72,
      now: NOW,
      access: ApprovalLinkAccess.Comment,
    });
    await expect(
      commentByMagicLink(
        issued.token,
        { postUlid: s.post.ulid, body: 'Sem nome' },
        {
          ip: nextIp(),
          now: NOW,
        },
      ),
    ).rejects.toMatchObject({
      status: 422,
      fieldErrors: { name: [VIDEO_REVIEW_MESSAGES.nameRequired] },
    });
    const view = await openMagicLinkPost(issued.token, { ip: nextIp(), now: NOW });
    expect(view).toMatchObject({ kind: 'post', canComment: true, needsName: true });
    await commentByMagicLink(
      issued.token,
      { postUlid: s.post.ulid, body: 'Com nome', name: '  Júlia  ' },
      { ip: nextIp(), now: NOW },
    );
    expect((await commentsOf(s.post)).at(-1)).toMatchObject({
      guestName: 'Júlia',
      guestEmail: null,
    });
  });

  it('link "Só para ver" → 403; destinatário rebaixado a "Acompanha" → 403 com o mesmo texto; revisor (comment) comenta', async () => {
    const s = await scenario();
    const view = await issuePostLink(getDb(), {
      post: await reloadPost(s.post),
      recipient: { email: null, name: 'Sócio' },
      createdBy: s.gestor.id,
      deadlineHours: 72,
      now: NOW,
      access: ApprovalLinkAccess.View,
    });
    await expect(
      commentByMagicLink(
        view.token,
        { postUlid: s.post.ulid, body: 'x' },
        { ip: nextIp(), now: NOW },
      ),
    ).rejects.toMatchObject({ status: 403, message: VIDEO_REVIEW_MESSAGES.linkViewCannotComment });
    expect(await openMagicLinkPost(view.token, { ip: nextIp(), now: NOW })).toMatchObject({
      canComment: false,
    });

    const reviewer = await createApprovalGuest({
      clientId: s.client.id,
      name: 'Revisora Rita',
      email: 'rita@clinica.test',
      role: ApprovalRole.Reviewer,
    });
    const reviewerLink = await issuePostLink(getDb(), {
      post: await reloadPost(s.post),
      recipient: { email: reviewer.email, name: reviewer.name },
      createdBy: s.gestor.id,
      deadlineHours: 72,
      now: NOW,
      access: ApprovalLinkAccess.Comment,
    });
    await commentByMagicLink(
      reviewerLink.token,
      { postUlid: s.post.ulid, body: 'Da revisora', timecode: '0:03' },
      { ip: nextIp(), now: NOW },
    );
    expect((await commentsOf(s.post)).at(-1)).toMatchObject({
      guestName: 'Revisora Rita',
      guestEmail: 'rita@clinica.test',
    });

    await getDb()
      .update(clientUser)
      .set({ approvalRole: ApprovalRole.Follower })
      .where(and(eq(clientUser.clientId, s.client.id), eq(clientUser.userId, s.approver.id)));
    await expect(
      commentByMagicLink(s.token, { postUlid: s.post.ulid, body: 'x' }, { ip: nextIp(), now: NOW }),
    ).rejects.toMatchObject({ status: 403, message: VIDEO_REVIEW_MESSAGES.linkViewCannotComment });
  });

  it('tenancy: post de outro cliente com link válido → 403; link de um post comentando outro post do cliente → 403; mídia de versão anterior pelo link → 422', async () => {
    const s = await scenario();
    const foreign = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    const foreignPost = await videoPost(foreign.client.id, foreign.account.id);
    await submitPostForApproval(foreign.ctx.gestor, { postUlid: foreignPost.post.ulid }, NOW);
    await expect(
      commentByMagicLink(
        s.token,
        { postUlid: foreignPost.post.ulid, body: 'x' },
        {
          ip: nextIp(),
          now: NOW,
        },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const sibling = await videoPost(s.client.id, s.account.id);
    await submitPostForApproval(s.ctx.gestor, { postUlid: sibling.post.ulid }, NOW);
    await expect(
      commentByMagicLink(
        s.token,
        { postUlid: sibling.post.ulid, body: 'x' },
        {
          ip: nextIp(),
          now: NOW,
        },
      ),
    ).rejects.toMatchObject({ status: 403, message: VIDEO_REVIEW_MESSAGES.linkOtherPost });
    expect(await commentsOf(foreignPost.post)).toHaveLength(0);
    expect(await commentsOf(sibling.post)).toHaveLength(0);

    // Mídia que não está na versão atual (outro post do cliente) → 422.
    await expect(
      commentByMagicLink(
        s.token,
        { postUlid: s.post.ulid, body: 'x', mediaUlid: sibling.video.ulid, timecode: '0:01' },
        { ip: nextIp(), now: NOW },
      ),
    ).rejects.toMatchObject({ status: 422, message: VIDEO_REVIEW_MESSAGES.mediaNotInPost });
  });

  it('link de lote: comenta com a versão do cartão; versão diferente → 409; a tela do lote diz que comenta', async () => {
    const s = await scenario();
    const batch = await issueBatchLink(getDb(), {
      clientId: s.client.id,
      recipient: { email: s.approver.email, name: s.approver.name },
      createdBy: s.gestor.id,
      deadlineHours: 72,
      now: NOW,
      access: ApprovalLinkAccess.Decide,
    });
    const page = await openMagicLinkBatch(batch.token, { ip: nextIp(), now: NOW });
    expect(page).toMatchObject({ kind: 'batch', canComment: true, needsName: false });
    if (page.kind !== 'batch') throw new Error('tela errada');
    expect(page.posts[0]).toMatchObject({ deliveryLabel: 'V1' });
    await expect(
      commentByMagicLink(
        batch.token,
        { postUlid: s.post.ulid, body: 'x', expectedVersion: 7 },
        {
          ip: nextIp(),
          now: NOW,
        },
      ),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      commentByMagicLink(
        batch.token,
        { postUlid: s.post.ulid, body: 'x' },
        {
          ip: nextIp(),
          now: NOW,
        },
      ),
    ).rejects.toMatchObject({ status: 409 });
    await commentByMagicLink(
      batch.token,
      { postUlid: s.post.ulid, body: 'Pelo lote', expectedVersion: 1, timecode: '0:04' },
      { ip: nextIp(), now: NOW },
    );
    expect((await commentsOf(s.post)).at(-1)).toMatchObject({
      body: 'Pelo lote',
      timecodeMs: 4000,
    });
  });

  it('limites no Redis real: 60 por hora por IP e 100 por dia por link, com o texto que diz o que fazer', async () => {
    const s = await scenario();
    const ip = nextIp();
    for (let i = 0; i < RATE_LIMITS.magicLinkComment.max; i++) {
      await throttle(RATE_LIMITS.magicLinkComment, rateLimitIp(ip));
    }
    const blocked = commentByMagicLink(
      s.token,
      { postUlid: s.post.ulid, body: 'x' },
      { ip, now: NOW },
    );
    await expect(blocked).rejects.toBeInstanceOf(RateLimitedError);
    await expect(blocked).rejects.toMatchObject({
      status: 429,
      message: VIDEO_REVIEW_MESSAGES.tooManyComments,
    });

    const [link] = await linksOf(s.post);
    if (link === undefined) throw new Error('sem link');
    for (let i = 0; i < RATE_LIMITS.magicLinkCommentPerLink.max; i++) {
      await throttle(RATE_LIMITS.magicLinkCommentPerLink, link.ulid);
    }
    await expect(
      commentByMagicLink(s.token, { postUlid: s.post.ulid, body: 'x' }, { ip: nextIp(), now: NOW }),
    ).rejects.toMatchObject({ status: 429, message: VIDEO_REVIEW_MESSAGES.tooManyComments });
    expect(await commentsOf(s.post)).toHaveLength(0);
  });

  it('formulário inválido não grava nada (texto vazio, tempo ilegível) e a conversa do portal segue a mesma', async () => {
    const s = await scenario();
    await expect(
      commentByMagicLink(
        s.token,
        { postUlid: s.post.ulid, body: '   ' },
        { ip: nextIp(), now: NOW },
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      commentByMagicLink(
        s.token,
        { postUlid: s.post.ulid, body: 'x', timecode: 'meio' },
        {
          ip: nextIp(),
          now: NOW,
        },
      ),
    ).rejects.toMatchObject({ fieldErrors: { timecode: [VIDEO_REVIEW_MESSAGES.timecodeInvalid] } });
    await createPostComment(s.ctx.gestor, { postUlid: s.post.ulid, body: 'Só a agência' });
    expect(await commentsOf(s.post)).toHaveLength(1);
  });
});
