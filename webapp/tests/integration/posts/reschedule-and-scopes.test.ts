import { asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { systemContext } from '@/server/authz/context';
import { getDb } from '@/server/db/client';
import { posts, postVersions } from '@/server/db/schema';
import {
  DomainError,
  ForbiddenError,
  InvalidStateTransition,
  NotFoundError,
  ValidationError,
} from '@/server/lib/errors';
import { reschedulePost } from '@/server/modules/posts/actions/reschedule-post';
import {
  assertPostReadyForApproval,
  getApprovalReadiness,
} from '@/server/modules/posts/approval-readiness';
import {
  acquirePublishLock,
  countPostsWhere,
  postScopes,
  releasePublishLock,
  touchPublishLock,
} from '@/server/modules/posts/scopes';
import { transitionPost } from '@/server/modules/posts/transition';
import { AccountType, ApprovalStatus, PostStatus, PostType, RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import {
  attachMediaToPost,
  createClient,
  createMediaAsset,
  createPost,
  createSocialAccount,
  createUser,
  type PostRow,
} from '../../helpers/factories';

/**
 * Reagendar (ReschedulePost), a função de transição, os escopos e o lock do
 * motor de publicação e o "pronto para aprovação" que o envio para aprovação
 * (passo D1, `submitLockedPost`/`saveAndSubmitForApproval`) confere antes de
 * transicionar.
 */

const NOW = new Date('2026-06-10T12:00:00Z');
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

async function reload(post: Pick<PostRow, 'id'>): Promise<PostRow> {
  const [row] = await getDb().select().from(posts).where(eq(posts.id, post.id));
  if (row === undefined) {
    throw new Error('post sumiu');
  }
  return row;
}

async function versions(post: Pick<PostRow, 'id'>) {
  return getDb()
    .select()
    .from(postVersions)
    .where(eq(postVersions.postId, post.id))
    .orderBy(asc(postVersions.version));
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('era para falhar');
}

async function gestorOf(timezone = 'America/Sao_Paulo') {
  const client = await createClient({ timezone });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
  return { client, gestor, ctx: await contextFor(gestor) };
}

beforeEach(async () => {
  await resetDb();
});

describe('reagendar (ReschedulePost, POSTS-053 a POSTS-056, POSTS-324)', () => {
  it('post publicado ou publicando não se move: a frase, 409 (POSTS-262, POSTS-139)', async () => {
    const { client, ctx } = await gestorOf();
    for (const [state, text] of [
      ['published', 'Um post publicado não pode ser reagendado.'],
      ['publishing', 'Um post publicando não pode ser reagendado.'],
    ] as const) {
      const post =
        state === 'published'
          ? await createPost({ clientId: client.id, state: 'published' })
          : await createPost({ clientId: client.id, status: PostStatus.Publishing });
      const error = await rejection(reschedulePost(ctx, post.ulid, NOW));
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).message).toBe(text);
      expect((error as DomainError).status).toBe(409);
      expect((await reload(post)).scheduledAt?.getTime()).toBe(post.scheduledAt?.getTime());
    }
  });

  it('rascunho de 15/03 21:00 UTC para 20/03 23:00 UTC: grava, versão 2 com "Reagendado de … para …" no fuso (POSTS-263, POSTS-055)', async () => {
    const { client, ctx, gestor } = await gestorOf();
    const post = await createPost({
      clientId: client.id,
      scheduledAt: new Date('2026-03-15T21:00:00Z'),
    });
    const result = await reschedulePost(ctx, post.ulid, new Date('2026-03-20T23:00:00Z'));
    expect(result.changed).toBe(true);
    const after = await reload(post);
    expect(after).toMatchObject({ currentVersion: 2, status: PostStatus.Draft });
    expect(after.scheduledAt?.toISOString()).toBe('2026-03-20T23:00:00.000Z');
    const [version] = await versions(post);
    expect(version).toMatchObject({
      version: 2,
      changeSummary: 'Reagendado de 15/03/2026 18:00 para 20/03/2026 20:00',
      createdBy: gestor.id,
    });
  });

  it('mesma data (no minuto) não gera versão; data no passado é aceita; sem data também (POSTS-054, POSTS-056)', async () => {
    const { client, ctx } = await gestorOf();
    const post = await createPost({
      clientId: client.id,
      scheduledAt: new Date('2026-03-15T21:00:00Z'),
    });
    const same = await reschedulePost(ctx, post.ulid, new Date('2026-03-15T21:00:45Z'));
    expect(same.changed).toBe(false);
    expect(await versions(post)).toHaveLength(0);
    const past = await reschedulePost(ctx, post.ulid, new Date('2020-01-01T10:00:30Z'));
    expect(past.post.scheduledAt?.toISOString()).toBe('2020-01-01T10:00:00.000Z');
    const cleared = await reschedulePost(ctx, post.ulid, null);
    expect(cleared.post.scheduledAt).toBeNull();
    expect((await versions(post)).at(-1)?.changeSummary).toBe(
      'Reagendado de 01/01/2020 07:00 para sem data',
    );
  });

  it('data inválida (Invalid Date) ou fora da faixa do banco (ano 10000): erro no campo, nada gravado', async () => {
    const { client, ctx } = await gestorOf();
    const post = await createPost({
      clientId: client.id,
      scheduledAt: new Date('2026-03-15T21:00:00Z'),
    });
    for (const date of [new Date('não é data'), new Date(Date.UTC(10000, 0, 1))]) {
      const error = await rejection(reschedulePost(ctx, post.ulid, date));
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).fieldErrors.scheduledAt?.[0]).toContain('não é válida');
    }
    expect((await reload(post)).scheduledAt?.toISOString()).toBe('2026-03-15T21:00:00.000Z');
    expect(await versions(post)).toHaveLength(0);
  });

  it('criador (sem posts.schedule) recebe 403; post de outro cliente também (POSTS-159, POSTS-150)', async () => {
    const client = await createClient();
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    const own = await createPost({ clientId: client.id });
    expect(
      await rejection(reschedulePost(await contextFor(criador), own.ulid, NOW)),
    ).toBeInstanceOf(ForbiddenError);
    const { ctx } = await gestorOf();
    expect(await rejection(reschedulePost(ctx, own.ulid, NOW))).toBeInstanceOf(ForbiddenError);
  });

  it('post de cliente arquivado → 404 até para o owner, sem versão nova (como o composer, que não grava post de cliente arquivado)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const archived = await createClient({ deletedAt: new Date() });
    const post = await createPost({
      clientId: archived.id,
      scheduledAt: new Date('2026-03-15T21:00:00Z'),
    });
    const error = await rejection(reschedulePost(await contextFor(owner), post.ulid, NOW));
    expect(error).toBeInstanceOf(NotFoundError);
    expect((await reload(post)).scheduledAt?.toISOString()).toBe('2026-03-15T21:00:00.000Z');
    expect(await versions(post)).toHaveLength(0);
  });

  it('aprovado: a aprovação acompanha a versão nova (só a data mudou) e o status fica (POSTS-229)', async () => {
    const { client, ctx } = await gestorOf();
    const post = await createPost({ clientId: client.id, state: 'scheduled' });
    await reschedulePost(ctx, post.ulid, minutes(60 * 24 * 30));
    expect(await reload(post)).toMatchObject({
      status: PostStatus.Scheduled,
      currentVersion: 2,
      approvedVersion: 2,
      approvalStatus: ApprovalStatus.Approved,
    });
  });

  it('"Falhou" reagendado volta para a fila: aprovação valendo → Agendado sem a falha; aprovação antiga → rascunho (POSTS-340)', async () => {
    const { client, ctx } = await gestorOf();
    const valid = await createPost({ clientId: client.id, state: 'failed', approvedVersion: 1 });
    await reschedulePost(ctx, valid.ulid, minutes(120));
    expect(await reload(valid)).toMatchObject({
      status: PostStatus.Scheduled,
      approvedVersion: 2,
      publishAttempts: 0,
      lastError: null,
      lastErrorIsPermanent: false,
      nextAttemptAt: null,
    });

    const stale = await createPost({
      clientId: client.id,
      state: 'failed',
      currentVersion: 3,
      approvedVersion: 2,
    });
    await reschedulePost(ctx, stale.ulid, minutes(120));
    expect(await reload(stale)).toMatchObject({
      status: PostStatus.Draft,
      approvalStatus: ApprovalStatus.Pending,
      approvedVersion: null,
      currentVersion: 4,
      lastError: null,
    });

    const free = await createPost({
      clientId: client.id,
      state: 'failed',
      approvalStatus: ApprovalStatus.NotRequired,
    });
    await reschedulePost(ctx, free.ulid, minutes(120));
    expect((await reload(free)).status).toBe(PostStatus.Scheduled);
  });
});

describe('função de transição (POSTS-014 a POSTS-017, POSTS-296)', () => {
  it('transição legal grava; ilegal lança InvalidStateTransition em pt-BR e não grava', async () => {
    const post = await createPost();
    const moved = await transitionPost(getDb(), post, PostStatus.InReview);
    expect(moved.status).toBe(PostStatus.InReview);
    const error = await rejection(transitionPost(getDb(), moved, PostStatus.Published));
    expect(error).toBeInstanceOf(InvalidStateTransition);
    expect((error as InvalidStateTransition).message).toBe(
      'Não é possível mudar o post de "Em revisão interna" para "Publicado". Atualize a página para ver o status atual e tente de novo.',
    );
    expect((await reload(post)).status).toBe(PostStatus.InReview);
  });

  it('status lido desatualizado (outro processo mudou): não grava e pede para atualizar', async () => {
    const post = await createPost();
    await transitionPost(getDb(), post, PostStatus.AwaitingClient);
    const error = await rejection(transitionPost(getDb(), post, PostStatus.InReview));
    expect(error).toBeInstanceOf(InvalidStateTransition);
    expect((error as Error).message).toContain('mudou enquanto você trabalhava');
    expect((await reload(post)).status).toBe(PostStatus.AwaitingClient);
  });
});

describe('escopos e lock do motor de publicação (POSTS-030, POSTS-033)', () => {
  it('due, retryDue, stuckPublishing, eligible, awaitingContainer, awaitingApproval e between', async () => {
    const db = getDb();
    const due = await createPost({ state: 'approved', scheduledAt: minutes(-5) });
    await createPost({ state: 'approved', scheduledAt: minutes(5) });
    const retry = await createPost({
      status: PostStatus.Failed,
      lastErrorIsPermanent: false,
      publishAttempts: 2,
      nextAttemptAt: minutes(-1),
      scheduledAt: minutes(-60),
    });
    await createPost({ state: 'failed', nextAttemptAt: minutes(-1), scheduledAt: minutes(-60) });
    await createPost({
      status: PostStatus.Failed,
      publishAttempts: 6,
      nextAttemptAt: minutes(-1),
    });
    const stuck = await createPost({ status: PostStatus.Publishing });
    const waiting = await createPost({
      status: PostStatus.Publishing,
      externalContainerId: '1789',
    });
    await createPost({ state: 'awaitingClient', scheduledAt: minutes(10) });
    await createPost({ state: 'approved', scheduledAt: minutes(-5), deletedAt: NOW });

    const ids = async (condition: Parameters<typeof countPostsWhere>[1]) =>
      (await db.select({ id: posts.id }).from(posts).where(condition).orderBy(asc(posts.id))).map(
        (row) => row.id,
      );

    expect(await countPostsWhere(db, postScopes.due(NOW))).toBe(1);
    expect(await ids(postScopes.retryDue(NOW))).toEqual([retry.id]);
    expect(await ids(postScopes.stuckPublishing())).toEqual([stuck.id]);
    expect(await ids(postScopes.awaitingContainer())).toEqual([waiting.id]);
    expect(await countPostsWhere(db, postScopes.awaitingApproval())).toBe(1);
    expect(await countPostsWhere(db, postScopes.eligibleForPublishing(NOW))).toBe(3);
    expect(await countPostsWhere(db, postScopes.between(minutes(-10), minutes(0)))).toBe(1);
    expect((await ids(postScopes.due(NOW))).includes(due.id)).toBe(true);
  });

  it('o lock só é ganho por um; vence em 15 min; soltar libera (POSTS-030)', async () => {
    const db = getDb();
    const post = await createPost({ state: 'approved' });
    const user = await createUser({ role: RoleName.Gestor });
    expect(await acquirePublishLock(db, post.id, user.id, NOW)).toBe(true);
    expect(await acquirePublishLock(db, post.id, null, minutes(5))).toBe(false);
    await touchPublishLock(db, post.id, minutes(10));
    expect(await acquirePublishLock(db, post.id, null, minutes(20))).toBe(false);
    expect(await acquirePublishLock(db, post.id, null, minutes(25))).toBe(true);
    await releasePublishLock(db, post.id);
    expect(await reload(post)).toMatchObject({ lockedAt: null, lockedBy: null });
    const [a, b] = await Promise.all([
      acquirePublishLock(db, post.id, null, NOW),
      acquirePublishLock(db, post.id, null, NOW),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });
});

describe('pronto para aprovação: o que o envio do passo D1 (submitLockedPost) confere (POSTS-065, POSTS-075, POSTS-133, POSTS-225)', () => {
  it('post sem mídia nem conta: a lista do composer, calculada no servidor', async () => {
    const { client, ctx } = await gestorOf();
    const post = await createPost({ clientId: client.id, scheduledAt: null });
    const readiness = await getApprovalReadiness(ctx, post.ulid, NOW);
    expect(readiness.blockers).toEqual([
      'Adicione ao menos uma mídia: o Instagram não publica post só com texto.',
      'Este cliente ainda não tem conta do Instagram conectada. Conecte uma na página do cliente antes de agendar.',
    ]);
    expect(readiness.canRequestApproval).toBe(true);
    const error = await rejection(assertPostReadyForApproval(ctx, post, getDb(), NOW));
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors).toEqual({
      caption: ['Corrija os pontos listados antes de enviar para aprovação.'],
    });
  });

  it('Story em conta Creator e data no passado (com "agora" injetado)', async () => {
    const { client, ctx } = await gestorOf();
    const account = await createSocialAccount({
      clientId: client.id,
      accountType: AccountType.Creator,
    });
    const post = await createPost({
      clientId: client.id,
      type: PostType.Story,
      socialAccountId: account.id,
      scheduledAt: minutes(-30),
    });
    await attachMediaToPost(
      post,
      await createMediaAsset({ clientId: client.id, width: 1080, height: 1920 }),
    );
    expect((await getApprovalReadiness(ctx, post.ulid, NOW)).blockers).toEqual([
      'Stories por API exigem conta Business. Esta conta é Creator.',
      'A data de agendamento já passou.',
    ]);
  });

  it('regras de mídia da plataforma e mídia × tipo, no servidor (MIDIA-055, MIDIA-348)', async () => {
    const { client, ctx } = await gestorOf();
    const account = await createSocialAccount({ clientId: client.id });
    const post = await createPost({
      clientId: client.id,
      type: PostType.Reel,
      socialAccountId: account.id,
      scheduledAt: minutes(60),
    });
    await attachMediaToPost(
      post,
      await createMediaAsset({
        clientId: client.id,
        filename: 'capa.webp',
        mimeType: 'image/webp',
      }),
    );
    expect((await getApprovalReadiness(ctx, post.ulid, NOW)).blockers).toEqual([
      'capa.webp: Reel precisa de um vídeo, e este arquivo é uma imagem. Troque o tipo para Imagem no feed, ou escolha um vídeo.',
      'capa.webp: o Instagram aceita apenas JPEG e PNG em imagens.',
    ]);
  });

  it('post pronto passa; criador (sem approvals.request) recebe 403; outro cliente 403', async () => {
    const { client, ctx } = await gestorOf();
    const account = await createSocialAccount({ clientId: client.id });
    const post = await createPost({
      clientId: client.id,
      socialAccountId: account.id,
      scheduledAt: minutes(60),
    });
    await attachMediaToPost(post, await createMediaAsset({ clientId: client.id }));
    await expect(assertPostReadyForApproval(ctx, post, getDb(), NOW)).resolves.toMatchObject({
      blockers: [],
    });
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    expect(
      await rejection(assertPostReadyForApproval(await contextFor(criador), post, getDb(), NOW)),
    ).toBeInstanceOf(ForbiddenError);
    const outsider = await gestorOf();
    expect(await rejection(getApprovalReadiness(outsider.ctx, post.ulid, NOW))).toBeInstanceOf(
      ForbiddenError,
    );
    await expect(getApprovalReadiness(systemContext(), post.ulid, NOW)).resolves.toMatchObject({
      blockers: [],
    });
  });
});
