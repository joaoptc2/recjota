import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { activityLog, NotificationType, postMedia as postMediaTable } from '@/server/db/schema';
import { resetEnvCache } from '@/server/lib/env';
import { dispatchDuePosts } from '@/server/modules/publishing/dispatcher';
import {
  runCheckContainerStatus,
  runCreateContainer,
  runPublishContainer,
} from '@/server/modules/publishing/engine';
import { PostStatus, PostType } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { type FetchMock, mockFetch } from '../../helpers/http';
import { mailsTo, useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import {
  ACCESS_TOKEN,
  APP_SECRET,
  callsTo,
  drain,
  engineHarness,
  formOf,
  type Harness,
  logsOf,
  mockComment,
  mockCreateContainer,
  mockPermalink,
  mockPublish,
  mockQuota,
  mockStatus,
  notificationsOf,
  postRow,
  publishablePost,
  recordingBridge,
} from '../../helpers/publishing';

// tests/Feature/Publishing/PublishingEngineTest.php (INSTAGRAM-288 a INSTAGRAM-300) e a
// montagem dos parâmetros (INSTAGRAM-073 a INSTAGRAM-081), contra Postgres e Redis reais com o
// fetch interceptado pelas fixtures de tests/fixtures/instagram.

setupTemporaryStorage('rj-publish-');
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

describe('caminho feliz', () => {
  it('imagem: despachante → container (ponte, legenda, sem media_type) → status 60 s → publicação, permalink, comentário, avisos e logs (INSTAGRAM-288)', async () => {
    const setup = await publishablePost({ now: NOW, firstComment: '  #cafe #manha  ' });
    const external = setup.account.externalId;
    const deps = harness.deps(NOW);

    const dispatched = await dispatchDuePosts({
      now: NOW,
      logger: deps.logger,
      enqueue: deps.enqueue,
    });
    expect(dispatched.summary).toBe('1 despachado(s), 0 pulado(s).');
    expect(dispatched.lines).toEqual([
      `#${setup.post.id} despachado (@${setup.account.username}, v1).`,
    ]);
    expect(harness.enqueued).toEqual([
      { name: 'create-container', payload: { postId: setup.post.id, version: 1 } },
    ]);
    harness.enqueued.length = 0;

    mockQuota(http, external);
    mockCreateContainer(http, external);
    const created = await runCreateContainer({ postId: setup.post.id, version: 1 }, deps);
    expect(created.outcome).toBe('container_created');
    const containerCall = callsTo(http, 'POST', `/${external}/media`)[0];
    const params = formOf(containerCall?.body);
    expect(params.image_url).toMatch(
      /^http:\/\/localhost:3000\/m\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.jpg$/,
    );
    expect(params.caption).toBe('Legenda do post #cafe');
    expect(params.media_type).toBeUndefined();
    expect(params.access_token).toBe(ACCESS_TOKEN);
    let row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Publishing);
    expect(row.lockedAt?.toISOString()).toBe(NOW.toISOString());
    expect(row.externalContainerId).toBe('17889455560051444');
    expect(row.containerCreatedAt?.toISOString()).toBe(NOW.toISOString());
    expect(row.containerNextCheckAt?.toISOString()).toBe(plus(60).toISOString());
    expect(harness.enqueued).toEqual([
      {
        name: 'check-container-status',
        payload: { postId: setup.post.id, version: 1 },
        options: { delay: 60_000 },
      },
    ]);
    harness.enqueued.length = 0;

    mockStatus(http, '17889455560051444', 'container_status_finished');
    const checked = await runCheckContainerStatus(
      { postId: setup.post.id, version: 1 },
      harness.deps(plus(60)),
    );
    expect(checked.outcome).toBe('finished');
    expect(harness.enqueued).toEqual([
      { name: 'publish-container', payload: { postId: setup.post.id, version: 1 } },
    ]);
    row = await postRow(setup.post.id);
    expect(row.containerNextCheckAt).toBeNull();
    harness.enqueued.length = 0;

    mockPublish(http, external);
    mockPermalink(http);
    mockComment(http);
    const published = await runPublishContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(plus(61)),
    );
    expect(published.outcome).toBe('published');
    row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Published);
    expect(row.externalPostId).toBe('17895695668004550');
    expect(row.externalPermalink).toBe('https://www.instagram.com/p/CxYz123AbCd/');
    expect(row.publishedAt?.toISOString()).toBe(plus(61).toISOString());
    expect(row.publishMeta).toEqual({ comment_id: '17870913679156914' });
    expect(row.lockedAt).toBeNull();
    expect(row.lastError).toBeNull();
    expect(formOf(callsTo(http, 'POST', `/${external}/media_publish`)[0]?.body).creation_id).toBe(
      '17889455560051444',
    );
    expect(formOf(callsTo(http, 'POST', '/17895695668004550/comments')[0]?.body).message).toBe(
      '#cafe #manha',
    );
    http.assertDone();

    // "Post publicado" ao autor e ao gestor, por e-mail e no banco (INSTAGRAM-099, INSTAGRAM-192).
    expect(mailsTo(setup.author.email)[0]?.subject).toBe('Post publicado — Café Aurora');
    expect(mailsTo(setup.gestor.email)[0]?.text).toContain('Ver no Instagram');
    const rows = await notificationsOf(NotificationType.PostPublished);
    expect(rows.map((n) => n.notifiableId).sort()).toEqual(
      [setup.author.id, setup.gestor.id].sort(),
    );

    // Logs: quota, container, status, publish, publish (permalink), comment — todos com sucesso.
    const logs = await logsOf(setup.post.id);
    expect(logs.map((log) => log.stage)).toEqual([
      'quota',
      'container',
      'status',
      'publish',
      'publish',
      'comment',
    ]);
    expect(logs.every((log) => log.succeeded)).toBe(true);
    expect(JSON.stringify(logs)).not.toContain(ACCESS_TOKEN);

    // Auditoria do post sem causador: → publicando, → publicado (INSTAGRAM-375).
    const audit = await getDb()
      .select()
      .from(activityLog)
      .where(eq(activityLog.subjectId, setup.post.id));
    const statuses = audit
      .filter((line) => line.logName === 'Post')
      .map((line) => (line.properties as { attributes?: { status?: string } }).attributes?.status);
    expect(statuses).toEqual(['publishing', 'published']);
    expect(audit.every((line) => line.causerId === null)).toBe(true);
  });
});

describe('fila síncrona e tipos de post', () => {
  it('uma passada do despachante com os jobs em sequência publica de ponta a ponta (INSTAGRAM-289, INSTAGRAM-190)', async () => {
    const setup = await publishablePost({ now: NOW });
    const external = setup.account.externalId;
    mockQuota(http, external);
    mockCreateContainer(http, external);
    mockStatus(http, '17889455560051444', 'container_status_finished');
    mockPublish(http, external);
    mockPermalink(http);
    const deps = harness.deps(NOW);
    harness.enqueued.push({ name: 'dispatch-due-posts', payload: {} });
    const ran = await drain(harness, deps);
    expect(ran).toEqual([
      'dispatch-due-posts',
      'create-container',
      'check-container-status',
      'publish-container',
    ]);
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Published);
    expect(row.externalPermalink).toBe('https://www.instagram.com/p/CxYz123AbCd/');
    http.assertDone();
  });

  it('reel e vídeo do feed: REELS com video_url, legenda e thumb_offset; story sem legenda e sem comentário (INSTAGRAM-074, INSTAGRAM-076, INSTAGRAM-077)', async () => {
    const reel = await publishablePost({ now: NOW, type: PostType.Reel, firstComment: null });
    await getDb()
      .update(postMediaTable)
      .set({ thumbnailOffsetMs: 2500 })
      .where(eq(postMediaTable.postId, reel.post.id));
    mockQuota(http, reel.account.externalId);
    mockCreateContainer(http, reel.account.externalId, '900001');
    await runCreateContainer({ postId: reel.post.id, version: 1 }, harness.deps(NOW));
    const reelParams = formOf(callsTo(http, 'POST', `/${reel.account.externalId}/media`)[0]?.body);
    expect(reelParams.media_type).toBe('REELS');
    expect(reelParams.video_url).toMatch(/\/m\/[^/]+\.mp4$/);
    expect(reelParams.caption).toBe('Legenda do post #cafe');
    expect(reelParams.thumb_offset).toBe('2500');
    expect(reelParams.image_url).toBeUndefined();

    const video = await publishablePost({
      now: NOW,
      type: PostType.FeedVideo,
      clientName: 'Padaria Sol',
    });
    mockQuota(http, video.account.externalId);
    mockCreateContainer(http, video.account.externalId, '900002');
    await runCreateContainer({ postId: video.post.id, version: 1 }, harness.deps(NOW));
    const videoParams = formOf(
      callsTo(http, 'POST', `/${video.account.externalId}/media`)[0]?.body,
    );
    expect(videoParams.media_type).toBe('REELS');
    expect(videoParams.thumb_offset).toBeUndefined();

    const storyImage = await publishablePost({
      now: NOW,
      type: PostType.Story,
      firstComment: 'não vai',
      clientName: 'Loja Lua',
    });
    mockQuota(http, storyImage.account.externalId);
    mockCreateContainer(http, storyImage.account.externalId, '900003');
    await runCreateContainer({ postId: storyImage.post.id, version: 1 }, harness.deps(NOW));
    const storyParams = formOf(
      callsTo(http, 'POST', `/${storyImage.account.externalId}/media`)[0]?.body,
    );
    expect(storyParams).toMatchObject({ media_type: 'STORIES' });
    expect(storyParams.image_url).toMatch(/\/m\/[^/]+\.jpg$/);
    expect(storyParams.caption).toBeUndefined();

    const storyVideo = await publishablePost({
      now: NOW,
      type: PostType.Story,
      kinds: ['video'],
      clientName: 'Loja Mar',
    });
    mockQuota(http, storyVideo.account.externalId);
    mockCreateContainer(http, storyVideo.account.externalId, '900004');
    await runCreateContainer({ postId: storyVideo.post.id, version: 1 }, harness.deps(NOW));
    const storyVideoParams = formOf(
      callsTo(http, 'POST', `/${storyVideo.account.externalId}/media`)[0]?.body,
    );
    expect(storyVideoParams.media_type).toBe('STORIES');
    expect(storyVideoParams.video_url).toMatch(/\/m\/[^/]+\.mp4$/);

    // Story publicado: sem chamada de comentário mesmo com primeiro comentário (só tipos com legenda).
    harness.enqueued.length = 0;
    mockStatus(http, '900003', 'container_status_finished');
    await runCheckContainerStatus(
      { postId: storyImage.post.id, version: 1 },
      harness.deps(plus(60)),
    );
    mockPublish(http, storyImage.account.externalId, '17895695668004550');
    mockPermalink(http);
    const published = await runPublishContainer(
      { postId: storyImage.post.id, version: 1 },
      harness.deps(plus(61)),
    );
    expect(published.outcome).toBe('published');
    expect(callsTo(http, 'POST', '/17895695668004550/comments')).toHaveLength(0);
    http.assertDone();
  });

  it('carrossel de três itens: três filhos is_carousel_item na ordem e o pai CAROUSEL com a legenda (INSTAGRAM-290, INSTAGRAM-070, INSTAGRAM-072, INSTAGRAM-078, INSTAGRAM-079)', async () => {
    const setup = await publishablePost({
      now: NOW,
      type: PostType.Carousel,
      kinds: ['image', 'video', 'image'],
    });
    const external = setup.account.externalId;
    mockQuota(http, external);
    const ids = ['c1', 'c2', 'c3', 'pai'];
    for (const id of ids) {
      mockCreateContainer(http, external, id);
    }
    const result = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(result.outcome).toBe('container_created');
    const bodies = callsTo(http, 'POST', `/${external}/media`).map((call) => formOf(call.body));
    expect(bodies).toHaveLength(4);
    expect(bodies[0]).toMatchObject({ is_carousel_item: '1' });
    expect(bodies[0]?.image_url).toContain(`/m/`);
    expect(bodies[0]?.caption).toBeUndefined();
    expect(bodies[1]).toMatchObject({ is_carousel_item: '1', media_type: 'VIDEO' });
    expect(bodies[1]?.video_url).toMatch(/\.mp4$/);
    expect(bodies[2]?.image_url).toMatch(/\.jpg$/);
    expect(bodies[3]).toMatchObject({
      media_type: 'CAROUSEL',
      children: 'c1,c2,c3',
      caption: 'Legenda do post #cafe',
    });
    const row = await postRow(setup.post.id);
    expect(row.externalContainerId).toBe('pai');
    expect(row.publishMeta).toEqual({ children: ['c1', 'c2', 'c3'] });
    const logs = await logsOf(setup.post.id);
    expect(logs.map((log) => log.stage)).toEqual([
      'quota',
      'container',
      'container',
      'container',
      'container',
    ]);
    http.assertDone();
  });

  it('carrossel de dez itens: 4 + 4 + 2 filhos em três execuções, sem atraso entre elas, e o pai com os dez na ordem (INSTAGRAM-071, INSTAGRAM-224, INSTAGRAM-363)', async () => {
    const setup = await publishablePost({
      now: NOW,
      type: PostType.Carousel,
      kinds: Array.from({ length: 10 }, () => 'image' as const),
    });
    const external = setup.account.externalId;
    mockQuota(http, external);
    for (let index = 1; index <= 10; index += 1) {
      mockCreateContainer(http, external, `filho${index}`);
    }
    mockCreateContainer(http, external, 'pai10');
    const first = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(first.outcome).toBe('carousel_batch');
    expect(harness.enqueued).toEqual([
      { name: 'create-container', payload: { postId: setup.post.id, version: 1 } },
    ]);
    let row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Publishing);
    expect(row.lockedAt).toBeNull();
    expect(row.externalContainerId).toBeNull();
    expect((row.publishMeta as { children: unknown[] }).children).toHaveLength(4);
    expect(
      harness.log.withMessage('Publicação: carrossel continua na próxima execução'),
    ).toHaveLength(1);

    harness.enqueued.length = 0;
    expect(
      (await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW))).outcome,
    ).toBe('carousel_batch');
    row = await postRow(setup.post.id);
    expect((row.publishMeta as { children: unknown[] }).children).toHaveLength(8);

    harness.enqueued.length = 0;
    expect(
      (await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW))).outcome,
    ).toBe('container_created');
    row = await postRow(setup.post.id);
    expect(row.externalContainerId).toBe('pai10');
    const parent = formOf(callsTo(http, 'POST', `/${external}/media`).at(-1)?.body);
    expect(parent.children).toBe(
      Array.from({ length: 10 }, (_, index) => `filho${index + 1}`).join(','),
    );
    // A cota é lida uma vez por execução, do cache depois da primeira (INSTAGRAM-111).
    expect(callsTo(http, 'GET', `/${external}/content_publishing_limit`)).toHaveLength(1);
    // A tentativa continua a mesma nos lotes (sem gastar tentativa).
    expect(row.publishAttempts).toBe(0);
    http.assertDone();
  });
});

describe('idempotência, lock e versão', () => {
  it('reexecutar o create-container não cria segundo container (INSTAGRAM-291, INSTAGRAM-118)', async () => {
    const setup = await publishablePost({ now: NOW });
    mockQuota(http, setup.account.externalId);
    mockCreateContainer(http, setup.account.externalId);
    await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const again = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(plus(30)),
    );
    expect(again.outcome).toBe('not_run:in_flight');
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(1);
    const logs = await logsOf(setup.post.id);
    expect(logs.filter((log) => log.stage === 'container')).toHaveLength(1);
  });

  it('publish-container reexecutado não publica duas vezes; com a mídia já publicada e o processo morto, retoma sem novo media_publish (INSTAGRAM-292, INSTAGRAM-095, INSTAGRAM-346)', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: { externalContainerId: '17889455560051444', containerCreatedAt: NOW, lockedAt: NOW },
    });
    mockPublish(http, setup.account.externalId);
    mockPermalink(http);
    expect(
      (await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW))).outcome,
    ).toBe('published');
    expect(
      (await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(plus(5))))
        .outcome,
    ).toBe('stale');
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`)).toHaveLength(1);

    // Morreu depois de gravar o id da mídia: a redelivery só busca o permalink e conclui.
    const resumed = await publishablePost({
      now: NOW,
      status: 'publishing',
      clientName: 'Padaria Sol',
      post: {
        externalContainerId: '17889455560051445',
        externalPostId: '17895695668004550',
        containerCreatedAt: NOW,
        lockedAt: null,
      },
    });
    mockPermalink(http);
    expect(
      (await runPublishContainer({ postId: resumed.post.id, version: 1 }, harness.deps(NOW)))
        .outcome,
    ).toBe('published');
    expect(callsTo(http, 'POST', `/${resumed.account.externalId}/media_publish`)).toHaveLength(0);
    http.assertDone();
  });

  it('lock recente (3 min) não é processado; vencido (16 min) é tomado; publicando sem container e lock vencido continua com o contador (INSTAGRAM-293, INSTAGRAM-294, INSTAGRAM-295, INSTAGRAM-059)', async () => {
    const recent = await publishablePost({
      now: NOW,
      post: { lockedAt: new Date(NOW.getTime() - 3 * 60_000) },
    });
    const dispatched = await dispatchDuePosts({
      now: NOW,
      logger: harness.log.logger,
      enqueue: async () => undefined,
    });
    expect(dispatched.summary).toBe('0 despachado(s), 0 pulado(s).');
    expect(
      (await runCreateContainer({ postId: recent.post.id, version: 1 }, harness.deps(NOW))).outcome,
    ).toBe('locked');
    expect(harness.log.withMessage('Publicação: post já travado por outro processo')).toHaveLength(
      1,
    );
    expect(http.calls()).toHaveLength(0);

    const stale = await publishablePost({
      now: NOW,
      clientName: 'Padaria Sol',
      post: { lockedAt: new Date(NOW.getTime() - 16 * 60_000) },
    });
    mockQuota(http, stale.account.externalId);
    mockCreateContainer(http, stale.account.externalId, '777');
    expect(
      (await runCreateContainer({ postId: stale.post.id, version: 1 }, harness.deps(NOW))).outcome,
    ).toBe('container_created');
    expect((await postRow(stale.post.id)).lockedAt?.toISOString()).toBe(NOW.toISOString());

    const resumed = await publishablePost({
      now: NOW,
      status: 'publishing',
      clientName: 'Loja Lua',
      post: {
        lockedAt: new Date(NOW.getTime() - 16 * 60_000),
        publishAttempts: 2,
        lastError: 'erro anterior',
      },
    });
    mockQuota(http, resumed.account.externalId);
    mockCreateContainer(http, resumed.account.externalId, '778');
    expect(
      (await runCreateContainer({ postId: resumed.post.id, version: 1 }, harness.deps(NOW)))
        .outcome,
    ).toBe('container_created');
    const row = await postRow(resumed.post.id);
    expect(row.status).toBe(PostStatus.Publishing);
    expect(row.publishAttempts).toBe(2);
    expect(row.externalContainerId).toBe('778');
  });

  it('job com versão diferente da atual não chama a API; versão atual ≠ aprovada não publica (INSTAGRAM-300, INSTAGRAM-058, INSTAGRAM-055)', async () => {
    const setup = await publishablePost({ now: NOW });
    for (const run of [runCreateContainer, runCheckContainerStatus, runPublishContainer]) {
      expect((await run({ postId: setup.post.id, version: 99 }, harness.deps(NOW))).outcome).toBe(
        'stale',
      );
    }
    const edited = await publishablePost({
      now: NOW,
      clientName: 'Padaria Sol',
      post: { currentVersion: 2, approvedVersion: 1 },
    });
    expect(
      (await runCreateContainer({ postId: edited.post.id, version: 2 }, harness.deps(NOW))).outcome,
    ).toBe('not_run:approval');
    expect(
      harness.log.withMessage('Publicação: versão atual difere da aprovada; post não publicado'),
    ).toHaveLength(1);
    expect(http.calls()).toHaveLength(0);
    expect((await postRow(setup.post.id)).status).toBe(PostStatus.Approved);
    expect((await postRow(edited.post.id)).status).toBe(PostStatus.Approved);
  });

  it('publicando só sai para publicado ou falhou (INSTAGRAM-299)', () => {
    expect([...PostStatus.allowedTransitions(PostStatus.Publishing)].sort()).toEqual([
      PostStatus.Failed,
      PostStatus.Published,
    ]);
  });
});

describe('checagem de status', () => {
  it('ERROR falha de vez com o texto do Instagram, sem retry, avisa e solta a ponte (INSTAGRAM-296, INSTAGRAM-089, INSTAGRAM-149)', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: { externalContainerId: '17889455560051444', containerCreatedAt: NOW, lockedAt: NOW },
    });
    const bridge = recordingBridge();
    mockStatus(http, '17889455560051444', 'container_status_error');
    const result = await runCheckContainerStatus(
      { postId: setup.post.id, version: 1 },
      harness.deps(plus(60), { bridge }),
    );
    expect(result.outcome).toBe('failed:rejected');
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Failed);
    expect(row.lastErrorIsPermanent).toBe(true);
    expect(row.nextAttemptAt).toBeNull();
    expect(row.publishAttempts).toBe(1);
    expect(row.externalContainerId).toBeNull();
    expect(row.lastError).toBe(
      'O Instagram recusou a mídia deste post ("Error: Media has failed processing. The video file is too long (max 90s)."). Confira formato, proporção e duração, substitua o arquivo e reagende.',
    );
    expect(bridge.released).toEqual([setup.media[0]?.id]);
    const failed = await notificationsOf(NotificationType.PostPublishFailed);
    expect(failed.map((n) => n.notifiableId).sort()).toEqual(
      [setup.author.id, setup.gestor.id].sort(),
    );
    expect(mailsTo(setup.gestor.email)[0]?.subject).toBe('Post não publicado — Café Aurora');
    expect(harness.enqueued).toEqual([]);
  });

  it('IN_PROGRESS reagenda a checagem em 60 s e estoura aos 5 min como falha transitória (INSTAGRAM-297, INSTAGRAM-091, INSTAGRAM-092, INSTAGRAM-151)', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: { externalContainerId: '17889455560051444', containerCreatedAt: NOW, lockedAt: NOW },
    });
    mockStatus(http, '17889455560051444', 'container_status_in_progress');
    const twoMinutes = plus(120);
    expect(
      (
        await runCheckContainerStatus(
          { postId: setup.post.id, version: 1 },
          harness.deps(twoMinutes),
        )
      ).outcome,
    ).toBe('recheck');
    let row = await postRow(setup.post.id);
    expect(row.containerNextCheckAt?.toISOString()).toBe(plus(180).toISOString());
    expect(row.lockedAt?.toISOString()).toBe(twoMinutes.toISOString());
    expect(harness.enqueued).toEqual([
      {
        name: 'check-container-status',
        payload: { postId: setup.post.id, version: 1 },
        options: { delay: 60_000 },
      },
    ]);

    mockStatus(http, '17889455560051444', 'container_status_in_progress');
    const fiveMinutes = plus(300);
    expect(
      (
        await runCheckContainerStatus(
          { postId: setup.post.id, version: 1 },
          harness.deps(fiveMinutes),
        )
      ).outcome,
    ).toBe('failed:timeout');
    row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Failed);
    expect(row.lastErrorIsPermanent).toBe(false);
    expect(row.lastError).toBe(
      'O Instagram não terminou de processar a mídia em 5 minutos. O sistema vai tentar de novo automaticamente.',
    );
    expect(row.nextAttemptAt?.toISOString()).toBe(
      new Date(fiveMinutes.getTime() + 60_000).toISOString(),
    );
    expect(await notificationsOf(NotificationType.PostPublishFailed)).toHaveLength(0);
  });

  it('container sem data de criação nunca estoura; FINISHED depois do prazo publica; PUBLISHED falha de vez (INSTAGRAM-230, INSTAGRAM-231, INSTAGRAM-090, INSTAGRAM-150)', async () => {
    const noDate = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: { externalContainerId: '17889455560051444', containerCreatedAt: null, lockedAt: NOW },
    });
    mockStatus(http, '17889455560051444', 'container_status_in_progress');
    expect(
      (
        await runCheckContainerStatus(
          { postId: noDate.post.id, version: 1 },
          harness.deps(plus(3600)),
        )
      ).outcome,
    ).toBe('recheck');

    const late = await publishablePost({
      now: NOW,
      status: 'publishing',
      clientName: 'Padaria Sol',
      post: {
        externalContainerId: '17889455560051444',
        containerCreatedAt: new Date(NOW.getTime() - 10 * 60_000),
        lockedAt: NOW,
      },
    });
    mockStatus(http, '17889455560051444', 'container_status_finished');
    expect(
      (await runCheckContainerStatus({ postId: late.post.id, version: 1 }, harness.deps(NOW)))
        .outcome,
    ).toBe('finished');

    const elsewhere = await publishablePost({
      now: NOW,
      status: 'publishing',
      clientName: 'Loja Lua',
      post: { externalContainerId: '555', containerCreatedAt: NOW, lockedAt: NOW },
    });
    http
      .on('GET', 'https://graph.instagram.com/v23.0/555', {
        query: { fields: 'status_code,status' },
      })
      .replyJson({ status_code: 'PUBLISHED', status: 'Published', id: '555' });
    expect(
      (
        await runCheckContainerStatus(
          { postId: elsewhere.post.id, version: 1 },
          harness.deps(plus(60)),
        )
      ).outcome,
    ).toBe('failed:already_published');
    const row = await postRow(elsewhere.post.id);
    expect(row.lastErrorIsPermanent).toBe(true);
    expect(row.lastError).toBe(
      'O Instagram informa que esta mídia já foi publicada por outro caminho. Confira o perfil antes de reagendar.',
    );
    http.assertDone();
  });
});
