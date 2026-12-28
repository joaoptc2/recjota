import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { DomainError } from '@/server/lib/errors';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { issueBatchLink } from '@/server/modules/approvals/links';
import { openMagicLinkBatch, openMagicLinkPost } from '@/server/modules/approvals/magic-link';
import { savePostDraft } from '@/server/modules/posts/actions/save-post';
import type { MagicLinkBatchView, MagicLinkPostView } from '@/shared/approvals-view';
import { ApprovalStatus, MediaProcessingStatus, PostStatus, PostType } from '@/shared/enums';
import {
  approvalScenario,
  approvalsOf,
  mediaUlidsOf,
  readyPost,
  reloadPost,
  tokenOf,
} from '../../helpers/approvals';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachMediaToPost,
  createApprovalLink,
  createMediaAsset,
  createPost,
} from '../../helpers/factories';
import { useInlineMail } from '../../helpers/mail';

/**
 * Link de lote e mídia do link mágico (B-10, B-11, B-12): a decisão pelo
 * lote confere a versão que o cartão mostrava; a tela do lote lê as mídias
 * de todos os posts numa consulta só; o vídeo sem quadro de capa não ganha
 * URL assinada (a rota responderia 404) e leva o texto da reserva.
 */

const T0 = new Date('2026-03-10T15:00:00.000Z');
let ipSeq = 0;

function nextIp(): string {
  ipSeq += 1;
  return `198.51.100.${ipSeq}`;
}

async function batchLink(clientId: number) {
  const issued = await getDb().transaction((tx) =>
    issueBatchLink(tx, { clientId, recipient: null, createdBy: null, deadlineHours: 48, now: T0 }),
  );
  return tokenOf(issued.url);
}

async function openBatch(token: string): Promise<MagicLinkBatchView> {
  const view = await openMagicLinkBatch(token, { ip: nextIp(), now: T0 });
  if (view.kind !== 'batch') {
    throw new Error(`esperava o lote, veio ${view.kind}`);
  }
  return view;
}

describe('link de lote: versão do cartão (B-10)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('editar e reenviar com a tela do lote aberta: "Aprovar este" com a versão antiga recebe 409 e nada é gravado; com a versão nova aprova', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id, {
      caption: 'Versão 1',
      scheduledAt: new Date('2026-03-15T21:00:00.000Z'),
    });
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, T0);
    const token = await batchLink(s.client.id);
    const opened = await openBatch(token);
    expect(opened.posts.map((item) => [item.captionExcerpt, item.version])).toEqual([
      ['Versão 1', 1],
    ]);

    // A equipe edita (o post continua aguardando o cliente, agora na v2) e reenvia.
    await savePostDraft(
      s.ctx.gestor,
      {
        postUlid: post.ulid,
        expectedVersion: '1',
        type: 'feed_image',
        caption: 'Versão 2 com preço errado',
        socialAccount: s.account.ulid,
        media: await mediaUlidsOf(post),
        scheduledAt: '2026-03-15T18:00',
      },
      { mode: 'save' },
    );
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, T0);

    for (const expectedVersion of ['1', undefined]) {
      const refused = await decideByMagicLink(
        token,
        { postUlid: post.ulid, decision: 'approved', expectedVersion },
        T0,
      ).catch((caught: unknown) => caught);
      expect(refused, String(expectedVersion)).toBeInstanceOf(DomainError);
      expect(refused).toMatchObject({ status: 409, code: 'approval_version_changed' });
      expect((refused as Error).message).toBe(
        'Este post foi alterado depois que a tela abriu (agora está na versão 2) e não foi aprovado. Atualize a página para ver a versão nova antes de aprovar.',
      );
    }
    expect(await reloadPost(post)).toMatchObject({
      status: PostStatus.AwaitingClient,
      approvedVersion: null,
      currentVersion: 2,
    });
    expect((await approvalsOf(post)).map((row) => [row.postVersion, row.status])).toEqual([
      [1, ApprovalStatus.Pending],
      [2, ApprovalStatus.Pending],
    ]);

    // A tela relida mostra a v2; com ela, aprova.
    const reopened = await openBatch(token);
    expect(reopened.posts[0]?.version).toBe(2);
    const approved = await decideByMagicLink(
      token,
      { postUlid: post.ulid, decision: 'approved', expectedVersion: '2' },
      T0,
    );
    expect(approved.message).toBe('Aprovado. A equipe já foi avisada.');
    expect(await reloadPost(post)).toMatchObject({
      status: PostStatus.Approved,
      approvedVersion: 2,
    });
  });
});

describe('tela do lote: mídias numa consulta só (B-11)', () => {
  useInlineMail();
  let spy: ReturnType<typeof vi.spyOn> | null = null;

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  afterEach(() => {
    spy?.mockRestore();
    spy = null;
  });

  it('com 2 e com 12 posts aguardando, uma consulta só em post_media', async () => {
    for (const total of [2, 12]) {
      await resetDb();
      const s = await approvalScenario();
      for (let i = 0; i < total; i++) {
        await readyPost(s.client.id, s.account.id, {
          state: 'awaitingClient',
          caption: `Post ${i}`,
        });
      }
      const token = await batchLink(s.client.id);
      const statements: string[] = [];
      const original = pg.Client.prototype.query;
      spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
        this: pg.Client,
        ...args: unknown[]
      ) {
        const first = args[0];
        statements.push(
          typeof first === 'string' ? first : ((first as { text?: string } | null)?.text ?? ''),
        );
        return Reflect.apply(original, this, args);
      } as typeof original);
      const view = await openBatch(token);
      spy.mockRestore();
      spy = null;
      expect(view.posts).toHaveLength(total);
      expect(view.posts.every((item) => item.mediaCount === 1 && item.cover !== null)).toBe(true);
      const mediaQueries = statements.filter((text) => text.includes('"post_media"'));
      expect(mediaQueries, `${total} posts`).toHaveLength(1);
    }
  });
});

describe('mídia do link: vídeo sem quadro de capa (B-12, TELAS-429)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('a tela do post não assina miniatura nem preview do vídeo sem derivado e manda o texto da reserva; a imagem segue com as URLs', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id, {
      state: 'awaitingClient',
      type: PostType.Carousel,
      caption: 'Carrossel com vídeo',
    });
    const failed = await createMediaAsset({
      clientId: s.client.id,
      kind: 'video',
      processingStatus: MediaProcessingStatus.Failed,
    });
    const pending = await createMediaAsset({
      clientId: s.client.id,
      kind: 'video',
      processingStatus: MediaProcessingStatus.Pending,
    });
    const framed = await createMediaAsset({
      clientId: s.client.id,
      kind: 'video',
      processingStatus: MediaProcessingStatus.Ready,
      localThumbPath: `clients/${s.client.id}/derivados/capa-thumb.webp`,
      localPreviewPath: `clients/${s.client.id}/derivados/capa-preview.webp`,
    });
    await attachMediaToPost(post, failed, { position: 1 });
    await attachMediaToPost(post, pending, { position: 2 });
    await attachMediaToPost(post, framed, { position: 3 });
    const link = await createApprovalLink({ post });

    const view = (await openMagicLinkPost(link.token, {
      ip: nextIp(),
      now: T0,
    })) as MagicLinkPostView;
    expect(view.kind).toBe('post');
    expect(
      view.media.map((item) => ({
        thumb: item.thumbUrl === null ? null : 'url',
        preview: item.previewUrl === null ? null : 'url',
        isVideo: item.isVideo,
        placeholder: item.placeholder,
      })),
    ).toEqual([
      // A imagem sem derivado: a rota serve o original (MIDIA-105).
      { thumb: 'url', preview: 'url', isVideo: false, placeholder: null },
      { thumb: null, preview: null, isVideo: true, placeholder: 'Sem miniatura' },
      { thumb: null, preview: null, isVideo: true, placeholder: 'Processando…' },
      { thumb: 'url', preview: 'url', isVideo: true, placeholder: null },
    ]);
  });

  it('a capa do lote de um post só com vídeo sem quadro vem sem URL, com a reserva e marcada como vídeo', async () => {
    const s = await approvalScenario();
    const post = await createPost({
      clientId: s.client.id,
      socialAccountId: s.account.id,
      state: 'awaitingClient',
      type: PostType.Reel,
      caption: 'Reel sem capa',
    });
    const video = await createMediaAsset({
      clientId: s.client.id,
      kind: 'video',
      processingStatus: MediaProcessingStatus.Failed,
    });
    await attachMediaToPost(post, video);
    const view = await openBatch(await batchLink(s.client.id));
    expect(view.posts).toHaveLength(1);
    expect(view.posts[0]?.cover).toMatchObject({
      previewUrl: null,
      thumbUrl: null,
      isVideo: true,
      placeholder: 'Sem miniatura',
    });
  });
});
