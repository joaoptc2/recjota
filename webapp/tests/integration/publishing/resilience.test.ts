import { eq, gt, max } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import {
  clients,
  mediaAssets,
  NotificationType,
  posts,
  publishLogs,
  socialAccounts,
} from '@/server/db/schema';
import { INSTAGRAM_ACTIONABLE_MESSAGES } from '@/server/integrations/instagram/errors';
import type { SocialPublisher } from '@/server/integrations/instagram/publisher';
import { toLocalInputValue } from '@/server/lib/dates';
import { resetEnvCache } from '@/server/lib/env';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { reschedulePost } from '@/server/modules/posts/actions/reschedule-post';
import { savePostDraft } from '@/server/modules/posts/actions/save-post';
import { getEditPostPage, getPostDetail } from '@/server/modules/posts/queries';
import { retryFailedPost } from '@/server/modules/publishing/actions/retry-post';
import { checkContainers, dispatchDuePosts } from '@/server/modules/publishing/dispatcher';
import {
  runCheckContainerStatus,
  runCreateContainer,
  runPublishContainer,
} from '@/server/modules/publishing/engine';
import { ApprovalStatus, ConnectionStatus, PostStatus, PostType } from '@/shared/enums';
import {
  attemptsExhaustedMessage,
  PUBLISH_UNANSWERED_AT_META_KEY,
  PUBLISH_UNCONFIRMED_META_KEY,
  PUBLISHING_MESSAGES,
  publishOutcomeUnknown,
  RETRY_MESSAGES,
} from '@/shared/rules/publishing';
import type { PostComposerInput } from '@/shared/schemas/posts';
import { tokenOf } from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { attachMediaToPost, createClientSettings, createMediaAsset } from '../../helpers/factories';
import { type FetchMock, mockFetch } from '../../helpers/http';
import { useInlineMail } from '../../helpers/mail';
import { jpeg, setupTemporaryStorage } from '../../helpers/media';
import {
  APP_SECRET,
  callsTo,
  drain,
  engineHarness,
  formOf,
  GRAPH,
  type Harness,
  logsOf,
  mockCreateContainer,
  mockPermalink,
  mockPublish,
  mockQuota,
  mockStatus,
  notificationsOf,
  type PublishableSetup,
  postRow,
  publishablePost,
  recordingBridge,
  storeOriginal,
} from '../../helpers/publishing';

// tests/Feature/Publishing/PublishingResilienceTest.php (INSTAGRAM-317 a INSTAGRAM-325) e os
// casos de borda do motor (INSTAGRAM-096, INSTAGRAM-098, INSTAGRAM-104, INSTAGRAM-225,
// INSTAGRAM-226, INSTAGRAM-233, INSTAGRAM-345, INSTAGRAM-347 a INSTAGRAM-350, INSTAGRAM-364).

setupTemporaryStorage('rj-publish-res-');
// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

const NOW = new Date('2026-12-10T12:00:00Z');
const plus = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

let http: FetchMock;
let harness: Harness;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  vi.stubEnv('IG_APP_SECRET', APP_SECRET);
  resetEnvCache();
  http = mockFetch();
  harness = engineHarness();
});

afterEach(async () => {
  await http.restore();
});

describe('container mantido', () => {
  it('falha transitória no media_publish mantém o container e o retry não cria outro nem relê a cota (INSTAGRAM-317, INSTAGRAM-104, INSTAGRAM-061, INSTAGRAM-345)', async () => {
    const createdAt = new Date(NOW.getTime() - 2 * 60_000);
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: {
        externalContainerId: '17889455560051444',
        containerCreatedAt: createdAt,
        lockedAt: NOW,
      },
    });
    const bridge = recordingBridge();
    http
      .on('POST', `${GRAPH}/${setup.account.externalId}/media_publish`)
      .replyJson(
        { error: { message: 'Please retry', code: 2, is_transient: true } },
        { status: 500 },
      );
    await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW, { bridge }));
    let row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Failed);
    expect(row.externalContainerId).toBe('17889455560051444');
    expect(row.containerCreatedAt?.toISOString()).toBe(createdAt.toISOString());
    expect(row.nextAttemptAt?.toISOString()).toBe(plus(60).toISOString());
    // Container mantido: a ponte não é solta (a URL ainda vai ser baixada).
    expect(bridge.released).toEqual([]);

    const retry = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(plus(60), { bridge }),
    );
    expect(retry.outcome).toBe('reused_container');
    expect(retry.followUps).toEqual([
      { name: 'check-container-status', payload: { postId: setup.post.id, version: 1 } },
    ]);
    row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Publishing);
    expect(row.publishAttempts).toBe(1);
    expect(row.containerCreatedAt?.toISOString()).toBe(createdAt.toISOString());
    expect(bridge.released).toEqual([]);

    harness.enqueued.length = 0;
    mockStatus(http, '17889455560051444', 'container_status_finished');
    await runCheckContainerStatus(
      { postId: setup.post.id, version: 1 },
      harness.deps(plus(61), { bridge }),
    );
    expect(bridge.released).toEqual([]);
    mockPublish(http, setup.account.externalId);
    mockPermalink(http);
    expect(
      (
        await runPublishContainer(
          { postId: setup.post.id, version: 1 },
          harness.deps(plus(62), { bridge }),
        )
      ).outcome,
    ).toBe('published');
    // Depois que o retry publica, a ponte é solta (MIDIA-381).
    expect(bridge.released).toEqual(setup.media.map((media) => media.id));
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    expect(
      callsTo(http, 'GET', `/${setup.account.externalId}/content_publishing_limit`),
    ).toHaveLength(0);
    row = await postRow(setup.post.id);
    expect(row.publishAttempts).toBe(1);
    http.assertDone();
  });

  it('container mantido com mais de 24 h é descartado no retry: cria outro (INSTAGRAM-318, INSTAGRAM-225)', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'failed',
      post: {
        externalContainerId: 'velho',
        containerCreatedAt: new Date(NOW.getTime() - 25 * 3_600_000),
        publishAttempts: 1,
        lastErrorIsPermanent: false,
        nextAttemptAt: new Date(NOW.getTime() - 1000),
      },
    });
    mockQuota(http, setup.account.externalId);
    mockCreateContainer(http, setup.account.externalId, 'novo');
    const result = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(result.outcome).toBe('container_created');
    const row = await postRow(setup.post.id);
    expect(row.externalContainerId).toBe('novo');
    expect(row.containerCreatedAt?.toISOString()).toBe(NOW.toISOString());
    http.assertDone();
  });
});

/** Post que caiu num 5xx do `media_publish`: "Falhou" transitório com o container mantido. */
async function failedWithKeptContainer(post: Partial<typeof posts.$inferInsert> = {}) {
  const setup = await publishablePost({
    now: NOW,
    status: 'publishing',
    caption: 'Legenda ANTIGA',
    post: {
      externalContainerId: '17889455560051444',
      containerCreatedAt: NOW,
      lockedAt: NOW,
      ...post,
    },
  });
  http
    .on('POST', `${GRAPH}/${setup.account.externalId}/media_publish`)
    .replyJson({ error: { message: 'Please retry', code: 2 } }, { status: 500 });
  await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
  const row = await postRow(setup.post.id);
  expect(row).toMatchObject({
    status: PostStatus.Failed,
    lastErrorIsPermanent: false,
    externalContainerId: '17889455560051444',
  });
  return setup;
}

/** O que o composer aberto manda, com as mudanças da pessoa. */
async function saveFromComposer(
  setup: PublishableSetup,
  overrides: Partial<PostComposerInput>,
): Promise<void> {
  const ctx = await contextFor(setup.gestor);
  const screen = await getEditPostPage(ctx, setup.post.ulid);
  if (screen.post === null) {
    throw new Error('composer sem post');
  }
  await savePostDraft(
    ctx,
    {
      clientUlid: screen.client.ulid,
      postUlid: screen.post.ulid,
      expectedVersion: String(screen.post.version),
      expectedLockVersion: String(screen.post.lockVersion),
      type: screen.initial.type,
      caption: screen.initial.caption,
      firstComment: screen.initial.firstComment,
      socialAccount: screen.initial.socialAccount,
      campaign: screen.initial.campaign,
      scheduledAt: screen.initial.scheduledAt,
      media: screen.initial.media.map((item) => item.ulid),
      ...overrides,
    },
    { mode: 'save' },
  );
}

describe('container mantido × edição e "Publicar de novo" (INSTAGRAM-226)', () => {
  it('editar a legenda depois de um 5xx no media_publish: o retry cria container novo com a legenda nova (INSTAGRAM-226)', async () => {
    const setup = await failedWithKeptContainer({
      approvalStatus: ApprovalStatus.NotRequired,
      approvedVersion: null,
    });
    await saveFromComposer(setup, { caption: 'Legenda NOVA corrigida' });
    let row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      currentVersion: 2,
      caption: 'Legenda NOVA corrigida',
      externalContainerId: null,
      containerCreatedAt: null,
      publishMeta: null,
    });

    mockQuota(http, setup.account.externalId);
    mockCreateContainer(http, setup.account.externalId, 'novo');
    const retry = await runCreateContainer(
      { postId: setup.post.id, version: 2 },
      harness.deps(plus(61)),
    );
    expect(retry.outcome).toBe('container_created');
    const created = callsTo(http, 'POST', `/${setup.account.externalId}/media`);
    expect(created).toHaveLength(1);
    expect(formOf(created[0]?.body).caption).toBe('Legenda NOVA corrigida');
    row = await postRow(setup.post.id);
    expect(row.externalContainerId).toBe('novo');
    http.assertDone();
  });

  it('mudar só a data ou o primeiro comentário mantém o container; trocar a mídia o descarta, também fora de "Falhou" (INSTAGRAM-226)', async () => {
    const setup = await failedWithKeptContainer({
      approvalStatus: ApprovalStatus.NotRequired,
      approvedVersion: null,
    });
    await saveFromComposer(setup, { firstComment: 'Primeiro comentário novo' });
    let row = await postRow(setup.post.id);
    expect(row.currentVersion).toBe(2);
    expect(row.externalContainerId).toBe('17889455560051444');

    // Reagendar pelo calendário: só a data muda; volta para a fila com o container.
    await reschedulePost(await contextFor(setup.gestor), setup.post.ulid, plus(3_600));
    row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Scheduled,
      currentVersion: 3,
      publishAttempts: 0,
      lastError: null,
      externalContainerId: '17889455560051444',
    });

    // Agendado com o container mantido: trocar a mídia o descarta.
    const other = await createMediaAsset({ clientId: setup.client.id, kind: 'image' });
    await storeOriginal(other.id, setup.client.id, other.ulid, await jpeg(40, 50));
    await saveFromComposer(setup, { media: [other.ulid] });
    row = await postRow(setup.post.id);
    expect(row.currentVersion).toBe(4);
    expect(row.externalContainerId).toBeNull();
    expect(row.containerCreatedAt).toBeNull();
    expect(row.publishMeta).toBeNull();
  });

  it('com aprovação: mudar só o primeiro comentário ou só a data volta para rascunho com o container; mudar a legenda o descarta (INSTAGRAM-226)', async () => {
    // O fluxo padrão é o post com aprovação: a versão nova o manda para rascunho (a aprovação era
    // de outra versão), mas o container — tipo, legenda, conta e mídia — continua o do post.
    for (const change of ['firstComment', 'scheduledAt'] as const) {
      const setup = await failedWithKeptContainer();
      await saveFromComposer(
        setup,
        change === 'firstComment'
          ? { firstComment: 'Primeiro comentário novo' }
          : { scheduledAt: toLocalInputValue(plus(10 * 86_400), setup.client.timezone) },
      );
      const row = await postRow(setup.post.id);
      expect(row, change).toMatchObject({
        status: PostStatus.Draft,
        currentVersion: 2,
        approvalStatus: ApprovalStatus.Pending,
        approvedVersion: null,
        publishAttempts: 0,
        nextAttemptAt: null,
        lastError: null,
        externalContainerId: '17889455560051444',
      });
      expect(row.containerCreatedAt?.toISOString(), change).toBe(NOW.toISOString());
    }

    const setup = await failedWithKeptContainer();
    await saveFromComposer(setup, { caption: 'Legenda NOVA corrigida' });
    expect(await postRow(setup.post.id)).toMatchObject({
      status: PostStatus.Draft,
      currentVersion: 2,
      externalContainerId: null,
      containerCreatedAt: null,
      publishMeta: null,
    });
  });

  it('reagendar pelo calendário um "Falhou" com a aprovação de outra versão (dado do Laravel) volta para rascunho com o container (INSTAGRAM-226)', async () => {
    const setup = await failedWithKeptContainer();
    // Como o Laravel deixava um "Falhou" editado (POSTS-309): versão 2, aprovação da versão 1.
    await getDb().update(posts).set({ currentVersion: 2 }).where(eq(posts.id, setup.post.id));
    await reschedulePost(await contextFor(setup.gestor), setup.post.ulid, plus(3_600));
    const row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Draft,
      currentVersion: 3,
      approvalStatus: ApprovalStatus.Pending,
      approvedVersion: null,
      publishAttempts: 0,
      lastError: null,
      externalContainerId: '17889455560051444',
    });
    expect(row.containerCreatedAt?.toISOString()).toBe(NOW.toISOString());
  });

  it('"Publicar de novo" depois de um 5xx no media_publish mantém o container: o motor reconsulta, para em PUBLISHED e não publica em dobro (INSTAGRAM-090, INSTAGRAM-104)', async () => {
    const setup = await failedWithKeptContainer();
    const result = await retryFailedPost(
      await contextFor(setup.gestor),
      { postUlid: setup.post.ulid },
      plus(20),
    );
    expect(result.status).toBe(PostStatus.Scheduled);
    let row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Scheduled,
      publishAttempts: 0,
      lastError: null,
      nextAttemptAt: null,
      lockedAt: null,
      externalContainerId: '17889455560051444',
    });
    expect(row.containerCreatedAt?.toISOString()).toBe(NOW.toISOString());

    // A Meta publicou apesar do 5xx: a reconsulta do container mantido barra o segundo post.
    http
      .on('GET', `${GRAPH}/17889455560051444`, { query: { fields: 'status_code,status' } })
      .replyJson({ status_code: 'PUBLISHED', status: 'Published', id: '17889455560051444' });
    harness.enqueued.length = 0;
    harness.enqueued.push({ name: 'dispatch-due-posts', payload: {} });
    const ran = await drain(harness, harness.deps(plus(90)));
    expect(ran).toEqual(['dispatch-due-posts', 'create-container', 'check-container-status']);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`)).toHaveLength(1);
    expect(callsTo(http, 'GET', '/17889455560051444')).toHaveLength(1);
    row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: true,
      lastError: PUBLISHING_MESSAGES.alreadyPublished,
    });

    // E aí "Publicar de novo" duplicaria o post: recusado com o que conferir.
    await expect(
      retryFailedPost(await contextFor(setup.gestor), { postUlid: setup.post.ulid }, plus(120)),
    ).rejects.toMatchObject({ status: 409, message: RETRY_MESSAGES.alreadyPublished });
    http.assertDone();
  });
});

describe('6ª falha transitória no media_publish (esgotou): nada de segundo media_publish cego (M10)', () => {
  /** A 6ª tentativa: o media_publish estoura o prazo (a Meta pode ter publicado mesmo assim). */
  async function exhaustedOnPublish(bridge = recordingBridge()): Promise<PublishableSetup> {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: {
        publishAttempts: 5,
        externalContainerId: '17889455560051444',
        containerCreatedAt: NOW,
        lockedAt: NOW,
      },
    });
    http
      .on('POST', `${GRAPH}/${setup.account.externalId}/media_publish`)
      .replyWithError(new Error('ETIMEDOUT'));
    await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW, { bridge }));
    return setup;
  }

  it('o container fica como marca, "Publicar de novo" é recusado com o que conferir e o calendário reconsulta o container: a Meta publicou, o motor para em PUBLISHED', async () => {
    const bridge = recordingBridge();
    const setup = await exhaustedOnPublish(bridge);
    let row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      publishAttempts: 6,
      lastErrorIsPermanent: true,
      nextAttemptAt: null,
      externalContainerId: '17889455560051444',
    });
    expect(row.lastError).toMatch(/^Falhou 6 vezes seguidas; o sistema parou de tentar\./);
    expect(publishOutcomeUnknown(row)).toBe(true);
    // Sem retry automático: a ponte é solta mesmo com o container mantido.
    expect(bridge.released).toEqual(setup.media.map((media) => media.id));
    expect(await notificationsOf(NotificationType.PostPublishFailed)).not.toHaveLength(0);

    // "Publicar de novo" às cegas criaria outro container e publicaria em dobro: 409.
    await expect(
      retryFailedPost(await contextFor(setup.gestor), { postUlid: setup.post.ulid }, plus(60)),
    ).rejects.toMatchObject({ status: 409, message: RETRY_MESSAGES.unconfirmedPublish });
    row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Failed);

    // O caminho explícito, depois de conferir o perfil: reagendar pelo calendário. O container
    // fica e o motor o reconsulta em vez de criar outro.
    await reschedulePost(await contextFor(setup.gestor), setup.post.ulid, plus(120));
    row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Scheduled,
      publishAttempts: 0,
      lastError: null,
      externalContainerId: '17889455560051444',
    });
    http
      .on('GET', `${GRAPH}/17889455560051444`, { query: { fields: 'status_code,status' } })
      .replyJson({ status_code: 'PUBLISHED', status: 'Published', id: '17889455560051444' });
    harness.enqueued.length = 0;
    harness.enqueued.push({ name: 'dispatch-due-posts', payload: {} });
    const ran = await drain(harness, harness.deps(plus(180)));
    expect(ran).toEqual(['dispatch-due-posts', 'create-container', 'check-container-status']);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`)).toHaveLength(1);
    row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastError: PUBLISHING_MESSAGES.alreadyPublished,
    });
    http.assertDone();
  });

  it('com aprovação, mudar só a data no composer volta para rascunho com o container; aprovado de novo, o motor o reconsulta e não publica em dobro', async () => {
    const setup = await exhaustedOnPublish();
    await createClientSettings(setup.client, { autoPublishOnApproval: true });
    expect(publishOutcomeUnknown(await postRow(setup.post.id))).toBe(true);

    // O aviso da página manda reagendar; o composer tem o campo de data. A aprovação era da
    // versão 1, então o post volta para rascunho — e o container fica.
    await saveFromComposer(setup, {
      scheduledAt: toLocalInputValue(plus(3_600), setup.client.timezone),
    });
    let row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Draft,
      currentVersion: 2,
      approvalStatus: ApprovalStatus.Pending,
      publishAttempts: 0,
      lastError: null,
      lastErrorIsPermanent: false,
      externalContainerId: '17889455560051444',
    });

    // Aprovado de novo pelo link, com publicação automática: volta para "Agendado".
    const sent = await submitPostForApproval(
      await contextFor(setup.gestor),
      { postUlid: setup.post.ulid },
      plus(60),
    );
    await decideByMagicLink(
      tokenOf(sent.links[0]?.url ?? ''),
      { postUlid: setup.post.ulid, decision: 'approved' },
      plus(120),
    );
    row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Scheduled,
      approvedVersion: 2,
      externalContainerId: '17889455560051444',
    });

    // A Meta tinha publicado na 6ª tentativa: a reconsulta do container barra o segundo post.
    http
      .on('GET', `${GRAPH}/17889455560051444`, { query: { fields: 'status_code,status' } })
      .replyJson({ status_code: 'PUBLISHED', status: 'Published', id: '17889455560051444' });
    harness.enqueued.length = 0;
    harness.enqueued.push({ name: 'dispatch-due-posts', payload: {} });
    const ran = await drain(harness, harness.deps(plus(3_660)));
    expect(ran).toEqual(['dispatch-due-posts', 'create-container', 'check-container-status']);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`)).toHaveLength(1);
    expect(await postRow(setup.post.id)).toMatchObject({
      status: PostStatus.Failed,
      lastError: PUBLISHING_MESSAGES.alreadyPublished,
    });
    http.assertDone();
  });

  it('a Meta recusou o media_publish na 6ª tentativa (400, código 4, limite de chamadas): o post não saiu, então sem a marca nem o aviso "sem resposta", e o "Publicar de novo" continua valendo', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: {
        publishAttempts: 5,
        externalContainerId: '17889455560051444',
        containerCreatedAt: NOW,
        lockedAt: NOW,
      },
    });
    http
      .on('POST', `${GRAPH}/${setup.account.externalId}/media_publish`)
      .replyFixture('instagram/error_4.json', { status: 400 });
    await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      publishAttempts: 6,
      lastErrorIsPermanent: true,
      nextAttemptAt: null,
      lastError: attemptsExhaustedMessage(6, INSTAGRAM_ACTIONABLE_MESSAGES.rateLimit),
      externalContainerId: null,
      publishMeta: null,
    });
    expect(publishOutcomeUnknown(row)).toBe(false);
    expect(
      (await getPostDetail(await contextFor(setup.gestor), setup.post.ulid)).publication,
    ).toMatchObject({
      kind: 'failed',
      lastError: row.lastError,
      unconfirmedPublish: false,
      canRetry: true,
    });
    expect(
      await retryFailedPost(
        await contextFor(setup.gestor),
        { postUlid: setup.post.ulid },
        plus(60),
      ),
    ).toEqual({ status: PostStatus.Scheduled, message: RETRY_MESSAGES.queued });
    http.assertDone();
  });

  it('a Meta recusou o media_publish antes da 6ª (400, código 4): o container fica para o retry, sem a marca, e o retry o reconsulta e publica nele, sem POST /media', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: {
        externalContainerId: '17889455560051444',
        containerCreatedAt: new Date(NOW.getTime() - 2 * 60_000),
        lockedAt: NOW,
      },
    });
    http
      .on('POST', `${GRAPH}/${setup.account.externalId}/media_publish`)
      .replyFixture('instagram/error_4.json', { status: 400 });
    await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      publishAttempts: 1,
      lastErrorIsPermanent: false,
      lastError: INSTAGRAM_ACTIONABLE_MESSAGES.rateLimit,
      externalContainerId: '17889455560051444',
      publishMeta: null,
    });
    expect(row.nextAttemptAt?.toISOString()).toBe(plus(60).toISOString());

    mockStatus(http, '17889455560051444', 'container_status_finished');
    mockPublish(http, setup.account.externalId);
    mockPermalink(http);
    harness.enqueued.length = 0;
    harness.enqueued.push({ name: 'dispatch-due-posts', payload: {} });
    expect(await drain(harness, harness.deps(plus(60)))).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
      'publish-container',
    ]);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    expect(
      callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`).map(
        (call) => formOf(call.body).creation_id,
      ),
    ).toEqual(['17889455560051444', '17889455560051444']);
    expect((await postRow(setup.post.id)).status).toBe(PostStatus.Published);
    http.assertDone();
  });

  it('a 6ª falha permanente no media_publish (a Meta recusou) descarta o container e o "Publicar de novo" continua valendo', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: {
        publishAttempts: 5,
        externalContainerId: '17889455560051444',
        containerCreatedAt: NOW,
        lockedAt: NOW,
      },
    });
    http
      .on('POST', `${GRAPH}/${setup.account.externalId}/media_publish`)
      .replyFixture('instagram/error_10_permission.json', { status: 403 });
    await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: true,
      externalContainerId: null,
    });
    expect(publishOutcomeUnknown(row)).toBe(false);
    const result = await retryFailedPost(
      await contextFor(setup.gestor),
      { postUlid: setup.post.ulid },
      plus(60),
    );
    expect(result.status).toBe(PostStatus.Scheduled);
  });
});

describe('reconsulta do container de um media_publish sem resposta: nada de segundo media_publish (M10)', () => {
  const OLD = '17889455560051444';

  /** O media_publish da tentativa corrente fica sem resposta: a Meta pode ter publicado. */
  async function unansweredPublish(options: {
    attempts?: number;
    containerAgeMs: number;
  }): Promise<PublishableSetup> {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: {
        publishAttempts: options.attempts ?? 0,
        externalContainerId: OLD,
        containerCreatedAt: new Date(NOW.getTime() - options.containerAgeMs),
        lockedAt: NOW,
      },
    });
    http
      .on('POST', `${GRAPH}/${setup.account.externalId}/media_publish`)
      .replyWithError(new Error('ETIMEDOUT'));
    await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    expect(await postRow(setup.post.id)).toMatchObject({
      status: PostStatus.Failed,
      externalContainerId: OLD,
    });
    return setup;
  }

  /** A Meta tinha publicado: a reconsulta responde PUBLISHED. */
  function replyPublished(): void {
    http
      .on('GET', `${GRAPH}/${OLD}`, { query: { fields: 'status_code,status' } })
      .replyJson({ status_code: 'PUBLISHED', status: 'Published', id: OLD });
  }

  async function dispatchAt(at: Date): Promise<string[]> {
    harness.enqueued.length = 0;
    harness.enqueued.push({ name: 'dispatch-due-posts', payload: {} });
    return drain(harness, harness.deps(at));
  }

  function expectSinglePublish(setup: PublishableSetup): void {
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`)).toHaveLength(1);
  }

  /** O post "Publicando" com o container FINISHED: a checagem zerou `container_next_check_at`. */
  async function readyToPublish(containerAgeMs: number): Promise<PublishableSetup> {
    return publishablePost({
      now: NOW,
      status: 'publishing',
      post: {
        externalContainerId: OLD,
        containerCreatedAt: new Date(NOW.getTime() - containerAgeMs),
        containerNextCheckAt: null,
      },
    });
  }

  /**
   * O processo morre no meio do media_publish (OOM, kill -9, máquina que cai): fica no banco o
   * estado do momento da chamada e nada do que viria depois (o id da mídia, o tratador de
   * falhas, os logs). A chamada chegou à Meta (`calls`), e a Meta pode ter publicado.
   */
  async function dieDuringMediaPublish(
    setup: PublishableSetup,
    at: Date,
  ): Promise<{ calls: string[] }> {
    const calls: string[] = [];
    let atCall: Awaited<ReturnType<typeof postRow>> | undefined;
    let lastLogId = 0;
    const real = harness.deps(at).publisher;
    const dying: SocialPublisher = Object.assign(Object.create(real) as SocialPublisher, {
      publish: async (_account: unknown, containerId: string): Promise<string> => {
        calls.push(containerId);
        atCall = await postRow(setup.post.id);
        const [logs] = await getDb()
          .select({ last: max(publishLogs.id) })
          .from(publishLogs);
        lastLogId = logs?.last ?? 0;
        throw new Error('o processo morreu no meio do media_publish');
      },
    });
    await runPublishContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(at, { publisher: dying }),
    );
    if (atCall === undefined) {
      throw new Error('o media_publish não foi chamado');
    }
    // Desfaz o que o processo morto não chegaria a gravar.
    await getDb()
      .update(posts)
      .set({
        status: atCall.status,
        publishAttempts: atCall.publishAttempts,
        lastError: atCall.lastError,
        lastErrorIsPermanent: atCall.lastErrorIsPermanent,
        nextAttemptAt: atCall.nextAttemptAt,
        containerNextCheckAt: atCall.containerNextCheckAt,
        lockedAt: atCall.lockedAt,
        lockedBy: atCall.lockedBy,
        externalContainerId: atCall.externalContainerId,
        containerCreatedAt: atCall.containerCreatedAt,
        externalPostId: atCall.externalPostId,
        publishMeta: atCall.publishMeta,
      })
      .where(eq(posts.id, setup.post.id));
    await getDb().delete(publishLogs).where(gt(publishLogs.id, lastLogId));
    return { calls };
  }

  it('processo morto no meio do media_publish: a marca gravada antes da chamada mantém o container quando a reconsulta da rede de segurança cai com 503; o retry o reconsulta e a Meta tinha publicado: um só media_publish, contando o que morreu', async () => {
    // Container FINISHED de 20 min; o publish-container morre 16 min antes: trava vencida.
    const setup = await readyToPublish(20 * 60_000);
    const died = await dieDuringMediaPublish(setup, new Date(NOW.getTime() - 16 * 60_000));
    expect(died.calls).toEqual([OLD]);
    expect(await postRow(setup.post.id)).toMatchObject({
      status: PostStatus.Publishing,
      externalContainerId: OLD,
      externalPostId: null,
      containerNextCheckAt: null,
    });

    // A rede de segurança pega o post (checagem nula) e a reconsulta cai depois do prazo.
    http
      .on('GET', `${GRAPH}/${OLD}`, { query: { fields: 'status_code,status' } })
      .replyJson(
        { error: { message: 'Service temporarily unavailable', code: 2, is_transient: true } },
        { status: 503 },
      );
    harness.enqueued.length = 0;
    harness.enqueued.push({ name: 'check-containers', payload: {} });
    expect(await drain(harness, harness.deps(NOW))).toEqual([
      'check-containers',
      'check-container-status',
    ]);
    let row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      publishAttempts: 1,
      lastErrorIsPermanent: false,
      externalContainerId: OLD,
      publishMeta: { [PUBLISH_UNCONFIRMED_META_KEY]: true },
    });
    expect(row.nextAttemptAt?.toISOString()).toBe(plus(60).toISOString());

    // O retry reconsulta o mesmo container: PUBLISHED, o motor para sem outro post.
    replyPublished();
    expect(await dispatchAt(plus(60))).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
    ]);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    expect(
      died.calls.length +
        callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`).length,
    ).toBe(1);
    row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastError: PUBLISHING_MESSAGES.alreadyPublished,
    });
    http.assertDone();
  });

  it('processo morto no meio do media_publish: a reconsulta com ETIMEDOUT mantém o container; no retry ela responde FINISHED (o que morreu não publicou) e o media_publish sai de novo no mesmo container, sem POST /media', async () => {
    const setup = await readyToPublish(20 * 60_000);
    const died = await dieDuringMediaPublish(setup, new Date(NOW.getTime() - 16 * 60_000));
    http
      .on('GET', `${GRAPH}/${OLD}`, { query: { fields: 'status_code,status' } })
      .replyWithError(new Error('ETIMEDOUT'));
    harness.enqueued.length = 0;
    harness.enqueued.push({ name: 'check-containers', payload: {} });
    await drain(harness, harness.deps(NOW));
    expect(await postRow(setup.post.id)).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: false,
      externalContainerId: OLD,
    });

    mockStatus(http, OLD, 'container_status_finished');
    mockPublish(http, setup.account.externalId);
    mockPermalink(http);
    expect(await dispatchAt(plus(60))).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
      'publish-container',
    ]);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    const publishes = callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`);
    expect([...died.calls, ...publishes.map((call) => formOf(call.body).creation_id)]).toEqual([
      OLD,
      OLD,
    ]);
    const row = await postRow(setup.post.id);
    expect(row).toMatchObject({ status: PostStatus.Published, externalContainerId: OLD });
    // Com o id da mídia gravado, a marca sai: a resposta veio.
    expect(row.publishMeta).toBeNull();
    http.assertDone();
  });

  it('publicação em dobro por clique (§25, Fase E): prazo do media_publish → reconsulta FINISHED → a segunda chamada é recusada (código 100) → o container fica com a marca, o "Publicar de novo" é recusado com o que conferir e o calendário reconsulta e para em PUBLISHED, sem segundo container', async () => {
    // 1) O media_publish estoura o prazo (a Meta ainda processa a chamada): sem resposta.
    const setup = await unansweredPublish({ containerAgeMs: 2 * 60_000 });
    let row = await postRow(setup.post.id);
    expect(row.publishMeta).toMatchObject({
      [PUBLISH_UNCONFIRMED_META_KEY]: true,
      [PUBLISH_UNANSWERED_AT_META_KEY]: NOW.toISOString(),
    });

    // 2) O retry reconsulta: FINISHED (a primeira chamada ainda não terminou na Meta). A marca
    // sai, o instante da chamada sem resposta fica, e o media_publish sai de novo no mesmo
    // container — 3) que a Meta recusa (código 100: o container já está sendo publicado).
    mockStatus(http, OLD, 'container_status_finished');
    http.on('POST', `${GRAPH}/${setup.account.externalId}/media_publish`).replyJson(
      {
        error: {
          message: 'Invalid parameter',
          type: 'OAuthException',
          code: 100,
          error_subcode: 2207027,
          fbtrace_id: 'AbCdEf',
        },
      },
      { status: 400 },
    );
    expect(await dispatchAt(plus(60))).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
      'publish-container',
    ]);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`)).toHaveLength(2);
    row = await postRow(setup.post.id);
    // A recusa não prova que nada saiu: o container fica com a marca (definitiva: código 100).
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: true,
      nextAttemptAt: null,
      externalContainerId: OLD,
    });
    expect(row.publishMeta).toMatchObject({
      [PUBLISH_UNCONFIRMED_META_KEY]: true,
      [PUBLISH_UNANSWERED_AT_META_KEY]: NOW.toISOString(),
    });
    expect(publishOutcomeUnknown(row)).toBe(true);

    // 4) "Publicar de novo": recusado com o que conferir, nenhum container novo.
    await expect(
      retryFailedPost(await contextFor(setup.gestor), { postUlid: setup.post.ulid }, plus(120)),
    ).rejects.toMatchObject({ status: 409, message: RETRY_MESSAGES.unconfirmedPublish });
    expect((await postRow(setup.post.id)).status).toBe(PostStatus.Failed);

    // O caminho explícito (calendário, depois de conferir): reconsulta o mesmo container, que a
    // primeira chamada publicou — o motor para em PUBLISHED, sem POST /media nem 3º media_publish.
    await reschedulePost(await contextFor(setup.gestor), setup.post.ulid, plus(180));
    replyPublished();
    expect(await dispatchAt(plus(240))).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
    ]);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`)).toHaveLength(2);
    row = await postRow(setup.post.id);
    expect(row.lastError).toBe(PUBLISHING_MESSAGES.alreadyPublished);
    expect(row.externalContainerId).toBeNull();
    http.assertDone();
  });

  it('publicação em dobro (§25, Fase E): depois da reconsulta FINISHED o publish-container enfileirado se perde (processo ou Redis caiu); a rede de segurança reconsulta, a reconsulta cai depois do prazo e o container da chamada sem resposta fica com a marca — o retry o reconsulta e para em PUBLISHED, sem segundo container nem segundo media_publish', async () => {
    // 1) O media_publish estoura o prazo num container de 10 min (passado o prazo de
    // processamento de 5 min): sem resposta, a Meta ainda processa a chamada.
    const setup = await unansweredPublish({ containerAgeMs: 10 * 60_000 });

    // 2) O retry reconsulta: FINISHED. A marca sai e fica o instante da chamada sem resposta. O
    // publish-container enfileirado depois da reconsulta não chega a rodar (perdido).
    mockStatus(http, OLD, 'container_status_finished');
    harness.enqueued.length = 0;
    harness.enqueued.push({ name: 'dispatch-due-posts', payload: {} });
    expect(await drain(harness, harness.deps(plus(60)), 3)).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
    ]);
    expect(harness.enqueued.map((item) => item.name)).toEqual(['publish-container']);
    harness.enqueued.length = 0;
    let row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Publishing,
      externalContainerId: OLD,
      containerNextCheckAt: null,
      publishMeta: { [PUBLISH_UNANSWERED_AT_META_KEY]: NOW.toISOString() },
    });

    // 3) A rede de segurança pega o post (checagem nula) e a reconsulta cai (rede) já passado
    // o prazo de processamento: nada se soube do container.
    http
      .on('GET', `${GRAPH}/${OLD}`, { query: { fields: 'status_code,status' } })
      .replyWithError(new Error('ECONNRESET'));
    harness.enqueued.push({ name: 'check-containers', payload: {} });
    expect(await drain(harness, harness.deps(plus(120)))).toEqual([
      'check-containers',
      'check-container-status',
    ]);
    row = await postRow(setup.post.id);
    // O container da chamada sem resposta fica, com a marca de volta e o instante da primeira.
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      publishAttempts: 2,
      lastErrorIsPermanent: false,
      externalContainerId: OLD,
    });
    expect(row.publishMeta).toEqual({
      [PUBLISH_UNCONFIRMED_META_KEY]: true,
      [PUBLISH_UNANSWERED_AT_META_KEY]: NOW.toISOString(),
    });

    // 4) O retry automático reconsulta o mesmo container: a primeira chamada tinha publicado.
    replyPublished();
    expect(await dispatchAt(row.nextAttemptAt as Date)).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
    ]);
    expectSinglePublish(setup);
    row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastError: PUBLISHING_MESSAGES.alreadyPublished,
    });
    http.assertDone();
  });

  it('publicação em dobro (§25, Fase E): a reconsulta que cai na 6ª tentativa depois de um FINISHED mantém o container da chamada sem resposta com a marca e o "Publicar de novo" é recusado com o que conferir', async () => {
    // 5ª tentativa: o media_publish fica sem resposta; a 6ª sai em 4 h (backoff).
    const setup = await unansweredPublish({ attempts: 4, containerAgeMs: 10 * 60_000 });
    const retryAt = (await postRow(setup.post.id)).nextAttemptAt as Date;
    expect(retryAt.toISOString()).toBe(plus(4 * 3_600).toISOString());
    mockStatus(http, OLD, 'container_status_finished');
    harness.enqueued.length = 0;
    harness.enqueued.push({ name: 'dispatch-due-posts', payload: {} });
    expect(await drain(harness, harness.deps(retryAt), 3)).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
    ]);
    harness.enqueued.length = 0;
    http
      .on('GET', `${GRAPH}/${OLD}`, { query: { fields: 'status_code,status' } })
      .replyWithError(new Error('ECONNRESET'));
    harness.enqueued.push({ name: 'check-containers', payload: {} });
    await drain(harness, harness.deps(new Date(retryAt.getTime() + 60_000)));
    const row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      publishAttempts: 6,
      lastErrorIsPermanent: true,
      nextAttemptAt: null,
      externalContainerId: OLD,
    });
    expect(publishOutcomeUnknown(row)).toBe(true);
    await expect(
      retryFailedPost(
        await contextFor(setup.gestor),
        { postUlid: setup.post.ulid },
        new Date(retryAt.getTime() + 120_000),
      ),
    ).rejects.toMatchObject({ status: 409, message: RETRY_MESSAGES.unconfirmedPublish });
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    http.assertDone();
  });

  it('sem chamada anterior sem resposta, a recusa permanente do media_publish continua descartando o container e o "Publicar de novo" continua valendo (nada saiu)', async () => {
    const setup = await readyToPublish(2 * 60_000);
    http
      .on('POST', `${GRAPH}/${setup.account.externalId}/media_publish`)
      .replyJson(
        { error: { message: 'Invalid parameter', type: 'OAuthException', code: 100 } },
        { status: 400 },
      );
    await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: true,
      externalContainerId: null,
      publishMeta: null,
    });
    expect(publishOutcomeUnknown(row)).toBe(false);
    await retryFailedPost(await contextFor(setup.gestor), { postUlid: setup.post.ulid }, plus(60));
    expect((await postRow(setup.post.id)).status).toBe(PostStatus.Scheduled);
    http.assertDone();
  });

  it('com o id da mídia gravado, as duas marcas (sem resposta e o instante) saem do publish_meta', async () => {
    const setup = await unansweredPublish({ containerAgeMs: 2 * 60_000 });
    mockStatus(http, OLD, 'container_status_finished');
    mockPublish(http, setup.account.externalId);
    mockPermalink(http);
    expect(await dispatchAt(plus(60))).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
      'publish-container',
    ]);
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Published);
    expect(row.publishMeta).toBeNull();
    http.assertDone();
  });

  it('job do media_publish reentregue depois de o processo morrer (BullMQ, travado): não chama o media_publish de novo às cegas, reconsulta o container antes', async () => {
    const setup = await readyToPublish(2 * 60_000);
    const died = await dieDuringMediaPublish(setup, new Date(NOW.getTime() - 60_000));
    const again = await runPublishContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(again).toEqual({
      outcome: 'recheck:unconfirmed',
      followUps: [
        { name: 'check-container-status', payload: { postId: setup.post.id, version: 1 } },
      ],
    });
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`)).toHaveLength(0);
    expect((await postRow(setup.post.id)).containerNextCheckAt?.toISOString()).toBe(
      NOW.toISOString(),
    );

    replyPublished();
    await runCheckContainerStatus({ postId: setup.post.id, version: 1 }, harness.deps(plus(1)));
    expect(died.calls).toHaveLength(1);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`)).toHaveLength(0);
    expect(await postRow(setup.post.id)).toMatchObject({
      status: PostStatus.Failed,
      lastError: PUBLISHING_MESSAGES.alreadyPublished,
    });
    http.assertDone();
  });

  it('retry automático: a reconsulta de um container com mais de 5 min cai com 503, o container fica e o retry seguinte o reconsulta: a Meta publicou, o motor para em PUBLISHED', async () => {
    const setup = await unansweredPublish({ containerAgeMs: 10 * 60_000 });
    http
      .on('GET', `${GRAPH}/${OLD}`, { query: { fields: 'status_code,status' } })
      .replyJson(
        { error: { message: 'Service temporarily unavailable', code: 2, is_transient: true } },
        { status: 503 },
      );
    expect(await dispatchAt(plus(60))).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
    ]);
    let row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      publishAttempts: 2,
      lastErrorIsPermanent: false,
      externalContainerId: OLD,
    });
    expect(row.nextAttemptAt?.toISOString()).toBe(plus(60 + 300).toISOString());
    expect(publishOutcomeUnknown(row)).toBe(false);

    replyPublished();
    expect(await dispatchAt(plus(60 + 300))).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
    ]);
    expectSinglePublish(setup);
    row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastError: PUBLISHING_MESSAGES.alreadyPublished,
    });
    http.assertDone();
  });

  it('6ª falha no media_publish e reagendamento pelo calendário: a reconsulta com ETIMEDOUT mantém o container e o retry seguinte o reconsulta, sem segundo media_publish', async () => {
    const setup = await unansweredPublish({ attempts: 5, containerAgeMs: 5 * 3_600_000 });
    expect(publishOutcomeUnknown(await postRow(setup.post.id))).toBe(true);
    await reschedulePost(await contextFor(setup.gestor), setup.post.ulid, plus(120));
    http
      .on('GET', `${GRAPH}/${OLD}`, { query: { fields: 'status_code,status' } })
      .replyWithError(new Error('ETIMEDOUT'));
    expect(await dispatchAt(plus(180))).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
    ]);
    let row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      publishAttempts: 1,
      lastErrorIsPermanent: false,
      externalContainerId: OLD,
    });
    expect(publishOutcomeUnknown(row)).toBe(false);

    replyPublished();
    expect(await dispatchAt(plus(240))).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
    ]);
    expectSinglePublish(setup);
    row = await postRow(setup.post.id);
    expect(row.lastError).toBe(PUBLISHING_MESSAGES.alreadyPublished);
    http.assertDone();
  });

  it('reconsulta que falha na 6ª tentativa: o container fica como marca e "Publicar de novo" é recusado com o que conferir', async () => {
    const setup = await unansweredPublish({ attempts: 4, containerAgeMs: 10 * 60_000 });
    http
      .on('GET', `${GRAPH}/${OLD}`, { query: { fields: 'status_code,status' } })
      .replyJson({ error: { message: 'Unknown error', code: 1 } }, { status: 500 });
    // A 5ª falha esperou 4 h (backoff); o container, criado 10 min antes dela, ainda vale.
    expect(await dispatchAt(plus(4 * 3_600))).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
    ]);
    const row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      publishAttempts: 6,
      lastErrorIsPermanent: true,
      nextAttemptAt: null,
      externalContainerId: OLD,
    });
    expect(publishOutcomeUnknown(row)).toBe(true);
    await expect(
      retryFailedPost(
        await contextFor(setup.gestor),
        { postUlid: setup.post.ulid },
        plus(4 * 3_600 + 60),
      ),
    ).rejects.toMatchObject({ status: 409, message: RETRY_MESSAGES.unconfirmedPublish });
    expectSinglePublish(setup);
    http.assertDone();
  });

  it('conta desconectada (ou token revogado na reconsulta) depois do media_publish sem resposta: o container fica como marca; reconectada, o calendário o reconsulta e não publica em dobro', async () => {
    const setup = await unansweredPublish({ containerAgeMs: 2 * 60_000 });
    await getDb()
      .update(socialAccounts)
      .set({ connectionStatus: ConnectionStatus.Expired })
      .where(eq(socialAccounts.id, setup.account.id));
    expect(await dispatchAt(plus(60))).toEqual(['dispatch-due-posts', 'create-container']);
    let row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: true,
      externalContainerId: OLD,
    });
    expect(row.lastError).toContain('está desconectada');
    expect(publishOutcomeUnknown(row)).toBe(true);
    await expect(
      retryFailedPost(await contextFor(setup.gestor), { postUlid: setup.post.ulid }, plus(120)),
    ).rejects.toMatchObject({ status: 409, message: RETRY_MESSAGES.unconfirmedPublish });

    await getDb()
      .update(socialAccounts)
      .set({ connectionStatus: ConnectionStatus.Connected })
      .where(eq(socialAccounts.id, setup.account.id));
    await reschedulePost(await contextFor(setup.gestor), setup.post.ulid, plus(180));
    replyPublished();
    expect(await dispatchAt(plus(240))).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
    ]);
    expectSinglePublish(setup);
    expect((await postRow(setup.post.id)).lastError).toBe(PUBLISHING_MESSAGES.alreadyPublished);

    // O token revogado aparece na própria reconsulta (190): a conta é marcada e o container fica.
    const revoked = await unansweredPublish({ containerAgeMs: 10 * 60_000 });
    http
      .on('GET', `${GRAPH}/${OLD}`, { query: { fields: 'status_code,status' } })
      .replyFixture('instagram/error_190.json', { status: 400 });
    await dispatchAt(plus(60));
    row = await postRow(revoked.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: true,
      externalContainerId: OLD,
    });
    expect(publishOutcomeUnknown(row)).toBe(true);
    const [account] = await getDb()
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, revoked.account.id));
    expect(account?.connectionStatus).toBe(ConnectionStatus.Expired);
    http.assertDone();
  });

  it('reconsulta do container marcado com 400 código 100 (o container não existe mais): a resposta diz algo sobre ele, então ele sai com a marca e o "Publicar de novo" continua valendo', async () => {
    const setup = await unansweredPublish({ containerAgeMs: 10 * 60_000 });
    http.on('GET', `${GRAPH}/${OLD}`, { query: { fields: 'status_code,status' } }).replyJson(
      {
        error: {
          message: `Unsupported get request. Object with ID '${OLD}' does not exist, cannot be loaded due to missing permissions, or does not support this operation.`,
          type: 'GraphMethodException',
          code: 100,
          error_subcode: 33,
          fbtrace_id: 'AzLk3pQ9vXbN2mWc7sYtRe1',
        },
      },
      { status: 400 },
    );
    expect(await dispatchAt(plus(60))).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
    ]);
    const row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: true,
      externalContainerId: null,
      publishMeta: null,
    });
    expect(publishOutcomeUnknown(row)).toBe(false);
    expect(
      (
        await retryFailedPost(
          await contextFor(setup.gestor),
          { postUlid: setup.post.ulid },
          plus(120),
        )
      ).status,
    ).toBe(PostStatus.Scheduled);
    http.assertDone();
  });

  it('reconsulta do container marcado recusada por permissão (403, código 10): a recusa é da conta e não diz nada do container, que fica com a marca, e o "Publicar de novo" responde 409', async () => {
    const setup = await unansweredPublish({ containerAgeMs: 10 * 60_000 });
    http
      .on('GET', `${GRAPH}/${OLD}`, { query: { fields: 'status_code,status' } })
      .replyFixture('instagram/error_10_permission.json', { status: 403 });
    await dispatchAt(plus(60));
    const row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: true,
      externalContainerId: OLD,
      publishMeta: { [PUBLISH_UNCONFIRMED_META_KEY]: true },
    });
    expect(publishOutcomeUnknown(row)).toBe(true);
    await expect(
      retryFailedPost(await contextFor(setup.gestor), { postUlid: setup.post.ulid }, plus(120)),
    ).rejects.toMatchObject({ status: 409, message: RETRY_MESSAGES.unconfirmedPublish });
    expectSinglePublish(setup);
    http.assertDone();
  });

  it('conta que deixa de valer entre o create-container (container reaproveitado) e o check-container-status: o container marcado fica e o "Publicar de novo" responde 409', async () => {
    const setup = await unansweredPublish({ containerAgeMs: 2 * 60_000 });
    const reused = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(plus(60)),
    );
    expect(reused.outcome).toBe('reused_container');
    await getDb()
      .update(socialAccounts)
      .set({ connectionStatus: ConnectionStatus.Expired })
      .where(eq(socialAccounts.id, setup.account.id));
    const checked = await runCheckContainerStatus(
      { postId: setup.post.id, version: 1 },
      harness.deps(plus(61)),
    );
    expect(checked.outcome).toBe('failed:account');
    const row = await postRow(setup.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: true,
      externalContainerId: OLD,
      publishMeta: { [PUBLISH_UNCONFIRMED_META_KEY]: true },
    });
    expect(row.lastError).toContain('está desconectada');
    expect(publishOutcomeUnknown(row)).toBe(true);
    await expect(
      retryFailedPost(await contextFor(setup.gestor), { postUlid: setup.post.ulid }, plus(120)),
    ).rejects.toMatchObject({ status: 409, message: RETRY_MESSAGES.unconfirmedPublish });
    expectSinglePublish(setup);
    http.assertDone();
  });

  it('container sem media_publish (recém-criado) sai como no Laravel quando a reconsulta cai depois do prazo ou a conta deixa de valer, e o "Publicar de novo" continua valendo', async () => {
    const late = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: {
        externalContainerId: OLD,
        containerCreatedAt: new Date(NOW.getTime() - 6 * 60_000),
        lockedAt: NOW,
      },
    });
    http
      .on('GET', `${GRAPH}/${OLD}`, { query: { fields: 'status_code,status' } })
      .replyWithError(new Error('ETIMEDOUT'));
    await runCheckContainerStatus({ postId: late.post.id, version: 1 }, harness.deps(NOW));
    expect(await postRow(late.post.id)).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: false,
      externalContainerId: null,
    });

    const checking = await publishablePost({
      now: NOW,
      status: 'publishing',
      clientName: 'Padaria Sol',
      post: { externalContainerId: OLD, containerCreatedAt: NOW, lockedAt: NOW },
    });
    await getDb()
      .update(socialAccounts)
      .set({ connectionStatus: ConnectionStatus.Expired })
      .where(eq(socialAccounts.id, checking.account.id));
    await runCheckContainerStatus({ postId: checking.post.id, version: 1 }, harness.deps(NOW));
    const row = await postRow(checking.post.id);
    expect(row).toMatchObject({
      status: PostStatus.Failed,
      lastErrorIsPermanent: true,
      externalContainerId: null,
    });
    expect(publishOutcomeUnknown(row)).toBe(false);
    expect(
      (
        await retryFailedPost(
          await contextFor(checking.gestor),
          { postUlid: checking.post.ulid },
          plus(60),
        )
      ).status,
    ).toBe(PostStatus.Scheduled);
    http.assertDone();
  });
});

describe('instabilidade na consulta de status', () => {
  it('500 dentro do prazo reconsulta sem gastar tentativa; depois do prazo conta como falha (INSTAGRAM-319, INSTAGRAM-320, INSTAGRAM-086)', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: { externalContainerId: '17889455560051444', containerCreatedAt: NOW, lockedAt: NOW },
    });
    http
      .on('GET', `${GRAPH}/17889455560051444`, { query: { fields: 'status_code,status' } })
      .replyJson({ error: { message: 'Unknown error', code: 1 } }, { status: 500 });
    const result = await runCheckContainerStatus(
      { postId: setup.post.id, version: 1 },
      harness.deps(plus(60)),
    );
    expect(result.outcome).toBe('recheck:error');
    let row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Publishing);
    expect(row.publishAttempts).toBe(0);
    expect(row.containerNextCheckAt?.toISOString()).toBe(plus(120).toISOString());
    let logs = await logsOf(setup.post.id);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ stage: 'status', succeeded: false, attempt: 1 });

    const late = await publishablePost({
      now: NOW,
      status: 'publishing',
      clientName: 'Padaria Sol',
      post: {
        externalContainerId: '17889455560051445',
        containerCreatedAt: new Date(NOW.getTime() - 6 * 60_000),
        lockedAt: NOW,
      },
    });
    http
      .on('GET', `${GRAPH}/17889455560051445`, { query: { fields: 'status_code,status' } })
      .replyWithError(new Error('ETIMEDOUT'));
    expect(
      (await runCheckContainerStatus({ postId: late.post.id, version: 1 }, harness.deps(NOW)))
        .outcome,
    ).toBe('failed:status');
    row = await postRow(late.post.id);
    expect(row.status).toBe(PostStatus.Failed);
    expect(row.publishAttempts).toBe(1);
    expect(row.lastErrorIsPermanent).toBe(false);
    logs = await logsOf(late.post.id);
    expect(logs.map((log) => log.stage)).toEqual(['status']);
    http.assertDone();
  });
});

describe('carrossel', () => {
  it('carrossel com um item só falha de vez sem chamar a API de mídia (INSTAGRAM-321, INSTAGRAM-069)', async () => {
    const setup = await publishablePost({ now: NOW, type: PostType.Carousel, kinds: ['image'] });
    mockQuota(http, setup.account.externalId);
    await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Failed);
    expect(row.lastErrorIsPermanent).toBe(true);
    expect(row.lastError).toBe(
      'Um carrossel precisa ter de 2 a 10 itens; este tem 1. Ajuste as mídias e reagende.',
    );
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(0);
    http.assertDone();
  });

  it('carrossel de seis mídias cria quatro filhos, se reenfileira e termina com dois e o pai (INSTAGRAM-322)', async () => {
    const setup = await publishablePost({
      now: NOW,
      type: PostType.Carousel,
      kinds: Array.from({ length: 6 }, () => 'image' as const),
    });
    const external = setup.account.externalId;
    mockQuota(http, external);
    for (let index = 1; index <= 6; index += 1) {
      mockCreateContainer(http, external, `f${index}`);
    }
    mockCreateContainer(http, external, 'pai');
    const first = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(first.outcome).toBe('carousel_batch');
    expect(callsTo(http, 'POST', `/${external}/media`)).toHaveLength(4);
    const second = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(second.outcome).toBe('container_created');
    expect(callsTo(http, 'POST', `/${external}/media`)).toHaveLength(7);
    expect((await postRow(setup.post.id)).publishMeta).toEqual({
      children: ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'],
    });
    http.assertDone();
  });

  it('falha transitória no meio dos filhos descarta os já criados; filho com mídia excluída falha de vez com o nome do arquivo (INSTAGRAM-344, INSTAGRAM-349)', async () => {
    const setup = await publishablePost({ now: NOW, type: PostType.Carousel });
    const external = setup.account.externalId;
    mockQuota(http, external);
    mockCreateContainer(http, external, 'f1');
    http
      .on('POST', `${GRAPH}/${external}/media`)
      .replyJson({ error: { message: 'boom', code: 2 } }, { status: 500 });
    await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Failed);
    expect(row.publishMeta).toBeNull();
    expect(row.lastErrorIsPermanent).toBe(false);

    const deleted = await publishablePost({
      now: NOW,
      type: PostType.Carousel,
      clientName: 'Padaria Sol',
    });
    const [asset] = await getDb()
      .update(mediaAssets)
      .set({ deletedAt: NOW })
      .where(eq(mediaAssets.id, deleted.media[1]?.id ?? 0))
      .returning();
    mockQuota(http, deleted.account.externalId);
    mockCreateContainer(http, deleted.account.externalId, 'g1');
    await runCreateContainer({ postId: deleted.post.id, version: 1 }, harness.deps(NOW));
    const deletedRow = await postRow(deleted.post.id);
    expect(deletedRow.lastErrorIsPermanent).toBe(true);
    expect(deletedRow.lastError).toContain(`"${asset?.filename}" não foi encontrado`);
    http.assertDone();
  });
});

describe('rodada nova, ponte e depois de publicar', () => {
  it('rodada nova zera o contador e o erro da publicação anterior (INSTAGRAM-324, INSTAGRAM-065)', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'scheduled',
      post: { publishAttempts: 6, lastError: 'Falhou 6 vezes', lastErrorIsPermanent: true },
    });
    mockQuota(http, setup.account.externalId);
    mockCreateContainer(http, setup.account.externalId);
    await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Publishing);
    expect(row.publishAttempts).toBe(0);
    expect(row.lastError).toBeNull();
    expect(row.lastErrorIsPermanent).toBe(false);
    expect(row.nextAttemptAt).toBeNull();
  });

  it('soltar a ponte preserva a mídia que outro post em publicando ainda usa (INSTAGRAM-325, INSTAGRAM-082)', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: { externalContainerId: '17889455560051444', containerCreatedAt: NOW, lockedAt: NOW },
    });
    const other = await publishablePost({
      now: NOW,
      status: 'publishing',
      clientName: 'Mesmo Cliente',
      post: { clientId: setup.client.id, socialAccountId: setup.account.id, lockedAt: NOW },
    });
    // O outro post usa a mesma mídia.
    await attachMediaToPost(other.post, { id: setup.media[0]?.id ?? 0 }, { position: 5 });
    const bridge = recordingBridge();
    mockPublish(http, setup.account.externalId);
    mockPermalink(http);
    await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW, { bridge }));
    expect(bridge.released).toEqual([]);
    // Sem o outro post em publicando, solta.
    await getDb().update(posts).set({ deletedAt: NOW }).where(eq(posts.id, other.post.id));
    const third = await publishablePost({
      now: NOW,
      status: 'publishing',
      clientName: 'Terceiro',
      post: { externalContainerId: '17889455560051449', containerCreatedAt: NOW, lockedAt: NOW },
    });
    mockStatus(http, '17889455560051449', 'container_status_error');
    await runCheckContainerStatus(
      { postId: third.post.id, version: 1 },
      harness.deps(NOW, { bridge }),
    );
    expect(bridge.released).toEqual([third.media[0]?.id]);
  });

  it('permalink e primeiro comentário que falham não desfazem a publicação nem tentam de novo (INSTAGRAM-096, INSTAGRAM-098, INSTAGRAM-233, POSTS-212)', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      firstComment: 'Primeiro!',
      post: { externalContainerId: '17889455560051444', containerCreatedAt: NOW, lockedAt: NOW },
    });
    mockPublish(http, setup.account.externalId);
    http
      .on('GET', `${GRAPH}/17895695668004550`, { query: { fields: 'permalink' } })
      .replyJson({ error: { message: 'boom', code: 2 } }, { status: 500 });
    http
      .on('POST', `${GRAPH}/17895695668004550/comments`)
      .replyFixture('instagram/error_10_permission.json', { status: 403 });
    const result = await runPublishContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(result.outcome).toBe('published');
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Published);
    expect(row.externalPermalink).toBeNull();
    expect(row.publishMeta).toBeNull();
    expect(row.lastError).toBeNull();
    const logs = await logsOf(setup.post.id);
    expect(logs.map((log) => [log.stage, log.succeeded])).toEqual([
      ['publish', true],
      ['publish', false],
      ['comment', false],
    ]);
    expect(harness.log.withMessage('Permalink indisponível após publicar')).toHaveLength(1);
    expect(harness.log.withMessage('Primeiro comentário não publicado')).toHaveLength(1);
    expect(await notificationsOf(NotificationType.PostPublished)).toHaveLength(2);
    // Nada fica para outra passada.
    const requeued = await checkContainers({
      now: plus(600),
      logger: harness.log.logger,
      enqueue: async () => undefined,
    });
    expect(requeued.requeued + requeued.resumed).toBe(0);
    http.assertDone();
  });

  it('liberar a ponte que falha depois de publicar não desfaz nada (INSTAGRAM-350)', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: { externalContainerId: '17889455560051444', containerCreatedAt: NOW, lockedAt: NOW },
    });
    mockPublish(http, setup.account.externalId);
    mockPermalink(http);
    const bridge = recordingBridge();
    bridge.release = async () => {
      throw new Error('disco cheio');
    };
    const result = await runPublishContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW, { bridge }),
    );
    expect(result.outcome).toBe('published');
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Published);
    expect(row.lockedAt).toBeNull();
    expect(harness.log.withMessage('Não foi possível liberar a ponte de mídia')).toHaveLength(1);
  });

  it('processo morto depois do media_publish: a rede de segurança retoma a finalização sem publicar de novo (INSTAGRAM-347)', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: {
        externalContainerId: '17889455560051444',
        externalPostId: '17895695668004550',
        containerCreatedAt: NOW,
        lockedAt: new Date(NOW.getTime() - 16 * 60_000),
      },
    });
    const enqueued: unknown[] = [];
    const result = await checkContainers({
      now: NOW,
      logger: harness.log.logger,
      enqueue: async (items) => {
        enqueued.push(...items);
      },
    });
    expect(result.resumed).toBe(1);
    expect(enqueued).toEqual([
      { name: 'publish-container', payload: { postId: setup.post.id, version: 1 } },
    ]);
    mockPermalink(http);
    expect(
      (await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW))).outcome,
    ).toBe('published');
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`)).toHaveLength(0);
    http.assertDone();
  });
});

describe('conta e cliente no meio do caminho', () => {
  it('mídia já publicada e a conta expirou antes de concluir: vira publicado sem permalink, nunca falhou (o "Publicar de novo" duplicaria o post)', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: {
        externalContainerId: '17889455560051444',
        externalPostId: '17895695668004550',
        containerCreatedAt: NOW,
        lockedAt: null,
      },
    });
    await getDb()
      .update(socialAccounts)
      .set({ connectionStatus: ConnectionStatus.Expired })
      .where(eq(socialAccounts.id, setup.account.id));
    const result = await runPublishContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(result.outcome).toBe('published');
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Published);
    expect(row.externalPermalink).toBeNull();
    expect(row.lastError).toBeNull();
    expect(http.calls()).toHaveLength(0);
    expect(await notificationsOf(NotificationType.PostPublishFailed)).toHaveLength(0);
    expect(await notificationsOf(NotificationType.PostPublished)).toHaveLength(2);
  });

  it('conta expirada ou desconectada entre a criação e a checagem/publicação falha de vez sem usar o token (INSTAGRAM-348, INSTAGRAM-229)', async () => {
    const checking = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: { externalContainerId: '17889455560051444', containerCreatedAt: NOW, lockedAt: NOW },
    });
    await getDb()
      .update(socialAccounts)
      .set({ connectionStatus: ConnectionStatus.Expired })
      .where(eq(socialAccounts.id, checking.account.id));
    expect(
      (await runCheckContainerStatus({ postId: checking.post.id, version: 1 }, harness.deps(NOW)))
        .outcome,
    ).toBe('failed:account');
    const checkingRow = await postRow(checking.post.id);
    expect(checkingRow.lastErrorIsPermanent).toBe(true);
    expect(checkingRow.lastError).toContain('está desconectada');

    const publishing = await publishablePost({
      now: NOW,
      status: 'publishing',
      clientName: 'Padaria Sol',
      post: { externalContainerId: '17889455560051445', containerCreatedAt: NOW, lockedAt: NOW },
    });
    await getDb()
      .update(socialAccounts)
      .set({ deletedAt: NOW })
      .where(eq(socialAccounts.id, publishing.account.id));
    expect(
      (await runPublishContainer({ postId: publishing.post.id, version: 1 }, harness.deps(NOW)))
        .outcome,
    ).toBe('failed:account');
    const publishingRow = await postRow(publishing.post.id);
    // Desconectada pelo "Desconectar": a falha diz isso, com o @ (não "sem conta vinculada").
    expect(publishingRow.lastError).toBe(
      `A conta @${publishing.account.username} foi desconectada do sistema e o post não foi publicado. Conecte a conta de novo na página do cliente e use "Publicar de novo".`,
    );
    expect(http.calls()).toHaveLength(0);
  });

  it('cliente arquivado não publica: o despachante não pega e o job sai sem chamar a API (INSTAGRAM-364)', async () => {
    const setup = await publishablePost({ now: NOW });
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, setup.client.id));
    const dispatched = await dispatchDuePosts({
      now: NOW,
      logger: harness.log.logger,
      enqueue: async () => undefined,
    });
    expect(dispatched.dispatched).toBe(0);
    expect(
      (await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW))).outcome,
    ).toBe('client_archived');
    expect(http.calls()).toHaveLength(0);
    expect((await postRow(setup.post.id)).status).toBe(PostStatus.Approved);
  });
});
