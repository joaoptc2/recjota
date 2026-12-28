import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { activityLog, clients, clientUser, MorphType, mediaAssets } from '@/server/db/schema';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { createPostComment, setCommentDone } from '@/server/modules/approvals/actions/comment';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { openMagicLinkPost } from '@/server/modules/approvals/magic-link';
import { getPortalPost } from '@/server/modules/portal/queries';
import { getPostDetail } from '@/server/modules/posts/queries';
import { ApprovalRole, ApprovalStatus } from '@/shared/enums';
import { APPROVAL_ROLE_MESSAGES } from '@/shared/rules/approval-roles';
import { VIDEO_REVIEW_MESSAGES } from '@/shared/rules/video-review';
import {
  approvalScenario,
  commentsOf,
  readyPost,
  reloadPost,
  tokenOf,
} from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { attachMediaToPost, createMediaAsset } from '../../helpers/factories';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { newVersionWith, videoPost } from '../../helpers/video-review';

/**
 * Comentário num momento do vídeo pelo painel e pelo portal (ESPEC-FASE-5, trilha V, V.4 item 1 e
 * V.8): mídia do post (atual ou de uma V entregue), tempo dentro da duração, policies (quem
 * acompanha não comenta), cliente arquivado, "Feito" e "O que mudou".
 */

const NOW = new Date('2026-03-10T15:00:00.000Z');
let ipSeq = 0;
const nextIp = () => `198.51.100.${(ipSeq++ % 250) + 1}`;

async function scenario() {
  const s = await approvalScenario();
  if (s.approver === undefined || s.ctx.approver === null) throw new Error('sem aprovador');
  const { post, video } = await videoPost(s.client.id, s.account.id, { seconds: 45 });
  return { ...s, approver: s.approver, approverCtx: s.ctx.approver, post, video };
}

describe('comentário com tempo (painel e portal)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('a agência comenta em 0:12 do vídeo: grava mídia, tempo, ULID e a versão; a página mostra "V1 · Vídeo 1 · 0:12" depois do envio', async () => {
    const s = await scenario();
    await submitPostForApproval(s.ctx.gestor, { postUlid: s.post.ulid }, NOW);
    const result = await createPostComment(s.ctx.gestor, {
      postUlid: s.post.ulid,
      body: 'Corta o logo aqui',
      mediaUlid: s.video.ulid,
      timecode: '0:12',
    });
    expect(result.internal).toBe(false);
    const [row] = await commentsOf(s.post);
    expect(row).toMatchObject({
      timecodeMs: 12_000,
      mediaAssetId: s.video.id,
      postVersion: 1,
      isInternal: false,
    });
    expect(row?.ulid).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    const detail = await getPostDetail(s.ctx.gestor, s.post.ulid);
    expect(detail.comments[0]).toMatchObject({
      body: 'Corta o logo aqui',
      timecodeMs: 12_000,
      timecodeLabel: '0:12',
      mediaKey: s.video.ulid,
      mediaLabel: 'Vídeo 1',
      deliveryLabel: 'V1',
      deliveryNumber: 1,
      done: false,
      // Comentário da agência não ganha "Marcar como feito".
      canMarkDone: false,
    });
    expect(detail.review.deliveries[0]).toMatchObject({ key: 'atual', label: 'V1 (atual)' });
    expect(detail.review.deliveries[0]?.media[0]).toMatchObject({
      key: s.video.ulid,
      kind: 'video',
      label: 'Vídeo 1',
      durationMs: 45_000,
    });
    expect(detail.versions[0]?.sentAs).toBe('enviada como V1');
  });

  it('tempo sem mídia escolhida vale para o único vídeo; com foto e sem vídeo, 422 pedindo o vídeo', async () => {
    const s = await scenario();
    await createPostComment(s.ctx.gestor, { postUlid: s.post.ulid, body: 'Aqui', timecode: '5' });
    expect((await commentsOf(s.post))[0]).toMatchObject({
      timecodeMs: 5000,
      mediaAssetId: s.video.id,
    });
    const photoPost = await readyPost(s.client.id, s.account.id);
    await expect(
      createPostComment(s.ctx.gestor, { postUlid: photoPost.ulid, body: 'x', timecode: '0:03' }),
    ).rejects.toMatchObject({ status: 422, message: VIDEO_REVIEW_MESSAGES.timecodeNeedsVideo });
  });

  it('mídia de outro post → 422; de outro cliente → 403; foto com tempo → 422; além da duração → 422 com a duração; tempo ilegível → 422', async () => {
    const s = await scenario();
    const other = await videoPost(s.client.id, s.account.id);
    await expect(
      createPostComment(s.ctx.gestor, {
        postUlid: s.post.ulid,
        body: 'x',
        mediaUlid: other.video.ulid,
        timecode: '0:01',
      }),
    ).rejects.toMatchObject({ status: 422, message: VIDEO_REVIEW_MESSAGES.mediaNotInPost });

    const foreign = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    const foreignVideo = await createMediaAsset({ clientId: foreign.client.id, kind: 'video' });
    await expect(
      createPostComment(s.ctx.gestor, {
        postUlid: s.post.ulid,
        body: 'x',
        mediaUlid: foreignVideo.ulid,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    const photo = await createMediaAsset({ clientId: s.client.id });
    await attachMediaToPost(s.post, photo);
    await expect(
      createPostComment(s.ctx.gestor, {
        postUlid: s.post.ulid,
        body: 'x',
        mediaUlid: photo.ulid,
        timecode: '0:02',
      }),
    ).rejects.toMatchObject({ status: 422, message: VIDEO_REVIEW_MESSAGES.timecodeNeedsVideo });
    // A foto sem tempo vale (comentário sobre a foto do carrossel).
    await createPostComment(s.ctx.gestor, {
      postUlid: s.post.ulid,
      body: 'Foto escura',
      mediaUlid: photo.ulid,
    });

    await expect(
      createPostComment(s.ctx.gestor, {
        postUlid: s.post.ulid,
        body: 'x',
        mediaUlid: s.video.ulid,
        timecode: '0:47',
      }),
    ).rejects.toMatchObject({
      status: 422,
      message: 'O vídeo tem 0:45. Escolha um momento até 0:45.',
      fieldErrors: { timecode: ['O vídeo tem 0:45. Escolha um momento até 0:45.'] },
    });
    // 1 s de folga (arredondamento do player).
    await createPostComment(s.ctx.gestor, {
      postUlid: s.post.ulid,
      body: 'No fim',
      mediaUlid: s.video.ulid,
      timecode: '0:46',
    });
    await expect(
      createPostComment(s.ctx.gestor, { postUlid: s.post.ulid, body: 'x', timecode: '1:5' }),
    ).rejects.toMatchObject({
      status: 422,
      fieldErrors: { timecode: [VIDEO_REVIEW_MESSAGES.timecodeInvalid] },
    });
    await expect(
      createPostComment(s.ctx.gestor, {
        postUlid: s.post.ulid,
        body: 'x',
        mediaUlid: 'nao-e-ulid',
      }),
    ).rejects.toMatchObject({ status: 422, message: VIDEO_REVIEW_MESSAGES.mediaNotInPost });
  });

  it('vídeo sem duração conhecida aceita até 3 h; mais que isso o formulário recusa', async () => {
    const s = await approvalScenario();
    const { post, video } = await videoPost(s.client.id, s.account.id);
    await getDb().update(mediaAssets).set({ durationMs: null }).where(eq(mediaAssets.id, video.id));
    await createPostComment(s.ctx.gestor, {
      postUlid: post.ulid,
      body: 'Bem no fim',
      mediaUlid: video.ulid,
      timecode: '2:59:59',
    });
    expect((await commentsOf(post))[0]?.timecodeMs).toBe(10_799_000);
    await expect(
      createPostComment(s.ctx.gestor, { postUlid: post.ulid, body: 'x', timecode: '3:00:01' }),
    ).rejects.toMatchObject({
      status: 422,
      fieldErrors: { timecode: [VIDEO_REVIEW_MESSAGES.timecodeInvalid] },
    });
  });

  it('pelo portal: quem decide comenta no tempo (a marca "interno" do cliente é ignorada); quem acompanha → 403; cliente arquivado → 404', async () => {
    const s = await scenario();
    await submitPostForApproval(s.ctx.gestor, { postUlid: s.post.ulid }, NOW);
    const result = await createPostComment(s.approverCtx, {
      postUlid: s.post.ulid,
      body: 'Troque a música aqui',
      internal: 'on',
      timecode: '0:30',
    });
    expect(result.internal).toBe(false);
    const portal = await getPortalPost(s.approverCtx, s.post.ulid);
    expect(portal.comments[0]).toMatchObject({
      body: 'Troque a música aqui',
      timecodeLabel: '0:30',
      deliveryLabel: 'V1',
      mediaLabel: 'Vídeo 1',
    });
    expect(portal.deliveryHeading).toBe('V1 — versão mais recente');

    await getDb()
      .update(clientUser)
      .set({ approvalRole: ApprovalRole.Follower })
      .where(and(eq(clientUser.clientId, s.client.id), eq(clientUser.userId, s.approver.id)));
    const followerCtx = await contextFor(s.approver);
    await expect(
      createPostComment(followerCtx, { postUlid: s.post.ulid, body: 'x', timecode: '0:01' }),
    ).rejects.toMatchObject({
      status: 403,
      message: APPROVAL_ROLE_MESSAGES.followerCannotComment,
    });

    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, s.client.id));
    await expect(
      createPostComment(s.ctx.gestor, { postUlid: s.post.ulid, body: 'x', timecode: '0:01' }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('comentário interno com tempo nunca chega ao cliente: nem no portal, nem no link, nem no e-mail da decisão', async () => {
    const s = await scenario();
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: s.post.ulid }, NOW);
    await createPostComment(s.ctx.gestor, {
      postUlid: s.post.ulid,
      body: 'SEGREDO: refazer a cena 2',
      internal: 'on',
      mediaUlid: s.video.ulid,
      timecode: '0:20',
    });
    expect(JSON.stringify(await getPortalPost(s.approverCtx, s.post.ulid))).not.toContain(
      'SEGREDO',
    );
    const token = tokenOf(sent.links[0]?.url ?? '');
    const view = await openMagicLinkPost(token, { ip: nextIp(), now: NOW });
    expect(JSON.stringify(view)).not.toContain('SEGREDO');
    const decided = await decideByMagicLink(
      token,
      { postUlid: s.post.ulid, decision: ApprovalStatus.ChangesRequested, note: 'Ajustar' },
      NOW,
    );
    expect(JSON.stringify(decided)).not.toContain('SEGREDO');
    for (const mail of [...mailsTo(s.gestor.email), ...mailsTo(s.approver.email)]) {
      expect(JSON.stringify(mail)).not.toContain('SEGREDO');
    }
    // A agência vê o interno, com o tempo.
    const detail = await getPostDetail(s.ctx.gestor, s.post.ulid);
    expect(detail.comments.find((c) => c.isInternal)).toMatchObject({ timecodeLabel: '0:20' });
  });

  it('comentário sobre o vídeo da V1 depois que a V2 trocou o arquivo: a agência ainda comenta na V1; mídia que nunca foi ao cliente nem está no post → 422', async () => {
    const s = await scenario();
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: s.post.ulid }, NOW);
    await decideByMagicLink(
      tokenOf(sent.links[0]?.url ?? ''),
      { postUlid: s.post.ulid, decision: ApprovalStatus.ChangesRequested, note: 'Outro corte' },
      NOW,
    );
    const v2 = await createMediaAsset({ clientId: s.client.id, kind: 'video', videoSeconds: 50 });
    await newVersionWith(s.post, [v2]);
    await submitPostForApproval(s.ctx.gestor, { postUlid: s.post.ulid }, NOW);
    await createPostComment(s.ctx.gestor, {
      postUlid: s.post.ulid,
      body: 'Na V1 era melhor',
      mediaUlid: s.video.ulid,
      timecode: '0:10',
    });
    const loose = await createMediaAsset({ clientId: s.client.id, kind: 'video' });
    await expect(
      createPostComment(s.ctx.gestor, {
        postUlid: s.post.ulid,
        body: 'x',
        mediaUlid: loose.ulid,
        timecode: '0:01',
      }),
    ).rejects.toMatchObject({ status: 422, message: VIDEO_REVIEW_MESSAGES.mediaNotInPost });

    const detail = await getPostDetail(s.ctx.gestor, s.post.ulid);
    expect(detail.review.deliveries.map((d) => d.label)).toEqual(['V2 (atual)', 'V1']);
    expect(detail.review.deliveries[1]?.media[0]?.key).toBe(s.video.ulid);
    // O comentário é da versão atual (V2), sobre o vídeo da V1.
    expect(detail.comments[0]).toMatchObject({
      deliveryLabel: 'V2',
      mediaKey: s.video.ulid,
      mediaLabel: 'Vídeo 1',
    });
    // O portal oferece "Ver vídeo da V1".
    const portal = await getPortalPost(s.approverCtx, s.post.ulid);
    expect(portal.deliveries.map((d) => d.label)).toEqual(['V2 (atual)', 'V1']);
    expect(portal.deliveries[1]?.media[0]?.videoUrl).toBe(`/api/midia/${s.video.ulid}/original`);
  });
});

describe('"Marcar como feito" e "O que mudou"', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('a agência marca o pedido do cliente como feito (com auditoria) e a V2 mostra "O que mudou na V2" no portal e no link; desfazer limpa', async () => {
    const s = await scenario();
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: s.post.ulid }, NOW);
    const token = tokenOf(sent.links[0]?.url ?? '');
    await createPostComment(s.approverCtx, {
      postUlid: s.post.ulid,
      body: 'Tire o texto do começo',
      timecode: '0:02',
    });
    await decideByMagicLink(
      token,
      { postUlid: s.post.ulid, decision: ApprovalStatus.ChangesRequested, note: 'Ver comentários' },
      NOW,
    );
    const request = (await commentsOf(s.post)).find((c) => c.body === 'Tire o texto do começo');
    if (request?.ulid == null) throw new Error('sem ulid');

    const detail = await getPostDetail(s.ctx.gestor, s.post.ulid);
    expect(detail.comments.find((c) => c.ulid === request.ulid)?.canMarkDone).toBe(true);

    const done = await setCommentDone(
      s.ctx.gestor,
      { postUlid: s.post.ulid, commentUlid: request.ulid, done: true },
      NOW,
    );
    expect(done).toEqual({ message: VIDEO_REVIEW_MESSAGES.doneSaved, changed: true });
    const again = await setCommentDone(s.ctx.gestor, {
      postUlid: s.post.ulid,
      commentUlid: request.ulid,
      done: true,
    });
    expect(again.changed).toBe(false);
    const [audit] = await getDb()
      .select()
      .from(activityLog)
      .where(and(eq(activityLog.logName, 'Comment'), eq(activityLog.subjectId, s.post.id)));
    expect(audit).toMatchObject({ event: 'updated', subjectType: MorphType.Post });
    expect(JSON.stringify(audit?.properties)).not.toContain('Tire o texto');

    const v2 = await createMediaAsset({ clientId: s.client.id, kind: 'video' });
    await newVersionWith(s.post, [v2]);
    const resent = await submitPostForApproval(s.ctx.gestor, { postUlid: s.post.ulid }, NOW);
    const portal = await getPortalPost(s.approverCtx, s.post.ulid);
    expect(portal.whatChanged).toEqual({
      title: 'O que mudou na V2',
      items: [{ key: request.ulid, body: 'Tire o texto do começo', timecodeLabel: '0:02' }],
    });
    const view = await openMagicLinkPost(tokenOf(resent.links[0]?.url ?? ''), {
      ip: nextIp(),
      now: NOW,
    });
    expect(view).toMatchObject({ kind: 'post', whatChanged: { title: 'O que mudou na V2' } });

    await setCommentDone(s.ctx.gestor, {
      postUlid: s.post.ulid,
      commentUlid: request.ulid,
      done: false,
    });
    expect((await getPortalPost(s.approverCtx, s.post.ulid)).whatChanged).toBeNull();
  });

  it('só pedido do cliente: comentário da agência ou interno → 422; o cliente não marca (403); comentário antigo sem ULID não ganha "Feito"', async () => {
    const s = await scenario();
    await submitPostForApproval(s.ctx.gestor, { postUlid: s.post.ulid }, NOW);
    await createPostComment(s.ctx.gestor, { postUlid: s.post.ulid, body: 'Da agência' });
    await createPostComment(s.approverCtx, { postUlid: s.post.ulid, body: 'Do cliente' });
    const rows = await commentsOf(s.post);
    const agency = rows.find((c) => c.body === 'Da agência');
    const client = rows.find((c) => c.body === 'Do cliente');
    if (agency?.ulid == null || client?.ulid == null) throw new Error('sem ulid');
    await expect(
      setCommentDone(s.ctx.gestor, { postUlid: s.post.ulid, commentUlid: agency.ulid, done: true }),
    ).rejects.toMatchObject({ status: 422, message: VIDEO_REVIEW_MESSAGES.doneOnlyClient });
    await expect(
      setCommentDone(s.approverCtx, {
        postUlid: s.post.ulid,
        commentUlid: client.ulid,
        done: true,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    // Outro cliente: o post de lá não é visto (403).
    const foreign = await approvalScenario({ client: { name: 'Bonsai Studio' } });
    await expect(
      setCommentDone(foreign.ctx.gestor, {
        postUlid: s.post.ulid,
        commentUlid: client.ulid,
        done: true,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    // Comentário de outro post com o ULID certo: não está neste post.
    const other = await videoPost(s.client.id, s.account.id);
    await expect(
      setCommentDone(s.ctx.gestor, {
        postUlid: other.post.ulid,
        commentUlid: client.ulid,
        done: true,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect((await reloadPost(s.post)).id).toBe(s.post.id);
  });
});
