import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { clients, NotificationType, posts, socialAccounts } from '@/server/db/schema';
import type { SocialPublisher } from '@/server/integrations/instagram/publisher';
import { resetEnvCache } from '@/server/lib/env';
import {
  runCheckContainerStatus,
  runCreateContainer,
  runPublishContainer,
} from '@/server/modules/publishing/engine';
import { PublishingFailedError } from '@/server/modules/publishing/errors';
import { handlePublishFailure } from '@/server/modules/publishing/failure';
import { loadEnginePost } from '@/server/modules/publishing/records';
import { ConnectionStatus, PostStatus, PublishStage } from '@/shared/enums';
import { dumpRedis, resetDb, resetRedis } from '../../helpers/db';
import { type FetchMock, mockFetch } from '../../helpers/http';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import {
  ACCESS_TOKEN,
  APP_SECRET,
  callsTo,
  engineHarness,
  type Harness,
  logsOf,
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

// Corridas (lição 9 da Fase B): dois workers no mesmo post, redelivery do BullMQ, edição,
// cancelamento e exclusão no meio do caminho, isolamento entre clientes e nenhum token fora do
// banco cifrado (INSTAGRAM-059, INSTAGRAM-118, INSTAGRAM-154, INSTAGRAM-171, INSTAGRAM-172,
// INSTAGRAM-363; adaptação 6).

setupTemporaryStorage('rj-publish-race-');
// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

const NOW = new Date('2026-12-10T12:00:00Z');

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

/** Publisher real com um gancho antes de uma chamada (o "outro processo" age no meio). */
function hooked(
  base: SocialPublisher,
  hooks: Partial<Record<keyof SocialPublisher, () => Promise<void>>>,
): SocialPublisher {
  const before = async (name: keyof SocialPublisher) => {
    await hooks[name]?.();
  };
  return {
    createContainer: async (account, data) => {
      await before('createContainer');
      return base.createContainer(account, data);
    },
    containerStatus: async (account, id) => {
      await before('containerStatus');
      return base.containerStatus(account, id);
    },
    publish: async (account, id) => {
      await before('publish');
      return base.publish(account, id);
    },
    permalink: async (account, id) => {
      await before('permalink');
      return base.permalink(account, id);
    },
    createComment: async (account, id, message) => {
      await before('createComment');
      return base.createComment(account, id, message);
    },
    publishingLimit: async (account) => {
      await before('publishingLimit');
      return base.publishingLimit(account);
    },
  };
}

describe('dois workers no mesmo post', () => {
  it('dois create-container ao mesmo tempo: um container só; o outro sai sem fazer nada', async () => {
    const setup = await publishablePost({ now: NOW });
    mockQuota(http, setup.account.externalId);
    mockCreateContainer(http, setup.account.externalId);
    const results = await Promise.all([
      runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW)),
      runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW)),
      runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW)),
    ]);
    const outcomes = results.map((result) => result.outcome).sort();
    expect(outcomes.filter((outcome) => outcome === 'container_created')).toHaveLength(1);
    expect(
      outcomes.every((outcome) =>
        ['container_created', 'busy', 'locked', 'not_run:in_flight'].includes(outcome),
      ),
    ).toBe(true);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media`)).toHaveLength(1);
    expect(harness.enqueued.filter((item) => item.name === 'check-container-status')).toHaveLength(
      1,
    );
    http.assertDone();
  });

  it('dois publish-container ao mesmo tempo (redelivery do BullMQ): um media_publish e um aviso de publicado por pessoa', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: { externalContainerId: '17889455560051444', containerCreatedAt: NOW, lockedAt: NOW },
    });
    mockPublish(http, setup.account.externalId);
    mockPermalink(http);
    // O segundo job chega enquanto o primeiro está no media_publish (sem depender da ordem em
    // que o Promise.all os poria para rodar: o primeiro poderia terminar antes de o segundo
    // tentar a trava, e aí o segundo sairia por "stale", sem provar a trava de passo).
    let second: Awaited<ReturnType<typeof runPublishContainer>> | undefined;
    const first = await runPublishContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW, {
        publisher: hooked(harness.deps(NOW).publisher, {
          publish: async () => {
            second = await runPublishContainer(
              { postId: setup.post.id, version: 1 },
              harness.deps(NOW),
            );
          },
        }),
      }),
    );
    expect([first.outcome, second?.outcome]).toEqual(['published', 'busy']);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`)).toHaveLength(1);
    expect(await notificationsOf(NotificationType.PostPublished)).toHaveLength(2);
    // A redelivery depois (o job "travado" volta uma vez, adaptação 6) também não faz nada.
    expect(
      (await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW))).outcome,
    ).toBe('stale');
    http.assertDone();
  });

  it('a conexão da trava do post cai antes do media_publish (Postgres reiniciado): o passo para sem publicar nem marcar, sem jobs seguintes; o job seguinte pega a trava e publica uma vez só', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: { externalContainerId: '17889455560051444', containerCreatedAt: NOW, lockedAt: NOW },
    });
    const { getPool } = await import('@/server/db/client');
    const pool = getPool();
    const originalConnect = pool.connect.bind(pool);
    // Só a conexão da trava do primeiro job: logo depois de pegar a trava, o Postgres derruba a
    // sessão (a trava some com ela) e o passo segue com as outras conexões do pool.
    const spy = vi.spyOn(pool, 'connect').mockImplementationOnce(async () => {
      const client = await originalConnect();
      const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
      (client as unknown as { query: (...args: unknown[]) => Promise<unknown> }).query = async (
        ...args: unknown[]
      ) => {
        const result = await query(...args);
        if (typeof args[0] === 'string' && args[0].includes('pg_try_advisory_lock')) {
          const { rows } = (await query('select pg_backend_pid() as pid')) as {
            rows: Array<{ pid: number }>;
          };
          const ended = new Promise<void>((resolve) => client.once('end', () => resolve()));
          await pool.query('select pg_terminate_backend($1)', [rows[0]?.pid]);
          await ended;
        }
        return result;
      };
      return client;
    });
    let lost: Awaited<ReturnType<typeof runPublishContainer>>;
    try {
      lost = await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    } finally {
      spy.mockRestore();
    }
    expect(lost.outcome).toBe('lock_lost');
    expect(lost.followUps).toEqual([]);
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`)).toHaveLength(0);
    const row = await postRow(setup.post.id);
    expect(row.status).toBe(PostStatus.Publishing);
    // Nem a marca de media_publish sem resposta entrou: nada foi chamado.
    expect(row.publishMeta ?? {}).toEqual({});
    expect(harness.enqueued).toEqual([]);

    mockPublish(http, setup.account.externalId);
    mockPermalink(http);
    expect(
      (await runPublishContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW))).outcome,
    ).toBe('published');
    expect(callsTo(http, 'POST', `/${setup.account.externalId}/media_publish`)).toHaveLength(1);
    http.assertDone();
  });

  it('duas checagens que veem ERROR: uma falha tratada e um aviso por pessoa', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: { externalContainerId: '17889455560051444', containerCreatedAt: NOW, lockedAt: NOW },
    });
    mockStatus(http, '17889455560051444', 'container_status_error');
    // A segunda checagem chega enquanto a primeira consulta o status (sem depender da ordem do
    // Promise.all, como acima).
    let second: Awaited<ReturnType<typeof runCheckContainerStatus>> | undefined;
    const first = await runCheckContainerStatus(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW, {
        publisher: hooked(harness.deps(NOW).publisher, {
          containerStatus: async () => {
            second = await runCheckContainerStatus(
              { postId: setup.post.id, version: 1 },
              harness.deps(NOW),
            );
          },
        }),
      }),
    );
    expect([first.outcome, second?.outcome]).toEqual(['failed:rejected', 'busy']);
    expect(await notificationsOf(NotificationType.PostPublishFailed)).toHaveLength(2);

    // Mesmo sem a trava de passo, o tratador só grava uma vez (status publicando + versão).
    const other = await publishablePost({
      now: NOW,
      status: 'publishing',
      clientName: 'Padaria Sol',
      post: { externalContainerId: '17889455560051445', containerCreatedAt: NOW, lockedAt: NOW },
    });
    const post = await loadEnginePost(getDb(), other.post.id);
    if (post === null) throw new Error('post sumiu');
    const error = PublishingFailedError.containerRejected('motivo');
    const handled = await Promise.all([
      handlePublishFailure(
        { post, error, stage: PublishStage.Status, request: {}, handle: '@loja' },
        harness.deps(NOW),
      ),
      handlePublishFailure(
        { post, error, stage: PublishStage.Status, request: {}, handle: '@loja' },
        harness.deps(NOW),
      ),
    ]);
    expect(handled.map((result) => result.handled).sort()).toEqual([false, true]);
    expect((await postRow(other.post.id)).publishAttempts).toBe(1);
    expect((await logsOf(other.post.id)).filter((log) => !log.succeeded)).toHaveLength(1);
    expect(await notificationsOf(NotificationType.PostPublishFailed)).toHaveLength(4);
  });
});

describe('lock', () => {
  it('o publish-container renova o lock antes do media_publish e o solta ao concluir (INSTAGRAM-094, INSTAGRAM-099)', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: {
        externalContainerId: '17889455560051444',
        containerCreatedAt: NOW,
        lockedAt: new Date(NOW.getTime() - 4 * 60_000),
      },
    });
    mockPublish(http, setup.account.externalId);
    mockPermalink(http);
    const later = new Date(NOW.getTime() + 60_000);
    let lockAtPublish: Date | null = null;
    const publisher = hooked(harness.deps(later).publisher, {
      publish: async () => {
        lockAtPublish = (await postRow(setup.post.id)).lockedAt;
      },
    });
    await runPublishContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(later, { publisher }),
    );
    expect((lockAtPublish as Date | null)?.toISOString()).toBe(later.toISOString());
    expect((await postRow(setup.post.id)).lockedAt).toBeNull();
  });
});

describe('o post muda no meio do caminho', () => {
  it('reagendado (nova versão) enquanto o container é criado: não grava o container nem segue a cadeia', async () => {
    const setup = await publishablePost({ now: NOW });
    mockQuota(http, setup.account.externalId);
    mockCreateContainer(http, setup.account.externalId);
    const publisher = hooked(harness.deps(NOW).publisher, {
      createContainer: async () => {
        // Outro processo (o calendário, por exemplo) mexe no post: nova versão, volta a agendado.
        await getDb()
          .update(posts)
          .set({ currentVersion: 2, status: PostStatus.Scheduled, lockedAt: null })
          .where(eq(posts.id, setup.post.id));
      },
    });
    const result = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW, { publisher }),
    );
    expect(result.outcome).toBe('changed');
    expect(result.followUps).toEqual([]);
    const row = await postRow(setup.post.id);
    expect(row.externalContainerId).toBeNull();
    expect(row.status).toBe(PostStatus.Scheduled);
    expect(row.currentVersion).toBe(2);
  });

  it('cancelado ou excluído durante a checagem/publicação: a cadeia para sem marcar falha nem publicado', async () => {
    const canceled = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: { externalContainerId: '17889455560051444', containerCreatedAt: NOW, lockedAt: NOW },
    });
    mockStatus(http, '17889455560051444', 'container_status_finished');
    const cancelHook = hooked(harness.deps(NOW).publisher, {
      containerStatus: async () => {
        await getDb()
          .update(posts)
          .set({ status: PostStatus.Canceled })
          .where(eq(posts.id, canceled.post.id));
      },
    });
    const checked = await runCheckContainerStatus(
      { postId: canceled.post.id, version: 1 },
      harness.deps(NOW, { publisher: cancelHook }),
    );
    expect(checked.outcome).toBe('finished');
    expect(checked.followUps).toEqual([]);
    expect((await postRow(canceled.post.id)).status).toBe(PostStatus.Canceled);

    const deleted = await publishablePost({
      now: NOW,
      status: 'publishing',
      clientName: 'Padaria Sol',
      post: { externalContainerId: '17889455560051445', containerCreatedAt: NOW, lockedAt: NOW },
    });
    mockPublish(http, deleted.account.externalId);
    const deleteHook = hooked(harness.deps(NOW).publisher, {
      publish: async () => {
        await getDb().update(posts).set({ deletedAt: NOW }).where(eq(posts.id, deleted.post.id));
      },
    });
    const published = await runPublishContainer(
      { postId: deleted.post.id, version: 1 },
      harness.deps(NOW, { publisher: deleteHook }),
    );
    expect(published.outcome).toBe('changed');
    const row = await postRow(deleted.post.id);
    expect(row.status).toBe(PostStatus.Publishing);
    expect(row.deletedAt).not.toBeNull();
    // O id da mídia publicada fica no log (a publicação aconteceu de fato).
    const logs = await logsOf(deleted.post.id);
    expect(logs.map((log) => [log.stage, log.succeeded])).toEqual([['publish', true]]);
    expect(
      harness.log.withMessage(
        'Publicação: o post mudou depois do media_publish; o id da mídia não foi gravado',
      ),
    ).toHaveLength(1);
    expect(await notificationsOf(NotificationType.PostPublished)).toHaveLength(0);
    http.assertDone();
  });

  it('cliente excluído de vez (LGPD) enquanto o container é criado: o job termina sem exceção ("failed:container", a falha não acha o post), sem seguir a cadeia, sem recriar post, log nem aviso', async () => {
    const setup = await publishablePost({ now: NOW, clientName: 'Padaria Excluída' });
    mockQuota(http, setup.account.externalId);
    mockCreateContainer(http, setup.account.externalId);
    const { eraseClient } = await import('@/server/modules/lgpd/erase');
    const publisher = hooked(harness.deps(NOW).publisher, {
      // A exclusão roda inteira (banco e arquivos) enquanto o job fala com a Meta.
      createContainer: async () => {
        await eraseClient(setup.client.id, { causerId: null });
      },
    });
    const result = await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW, { publisher }),
    );
    expect(result.outcome).toBe('failed:container');
    expect(result.followUps).toEqual([]);
    expect(harness.enqueued).toEqual([]);
    expect(await getDb().select().from(posts).where(eq(posts.id, setup.post.id))).toEqual([]);
    expect(await logsOf(setup.post.id)).toEqual([]);
    expect(await notificationsOf(NotificationType.PostPublishFailed)).toEqual([]);
    expect(await getDb().select().from(clients).where(eq(clients.id, setup.client.id))).toEqual([]);
    expect(
      await getDb().select().from(socialAccounts).where(eq(socialAccounts.id, setup.account.id)),
    ).toEqual([]);
  });

  it('conta expira durante a criação do container (outro job recebeu 190): a checagem seguinte falha de vez', async () => {
    const setup = await publishablePost({ now: NOW });
    mockQuota(http, setup.account.externalId);
    mockCreateContainer(http, setup.account.externalId);
    await runCreateContainer({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    await getDb()
      .update(socialAccounts)
      .set({ connectionStatus: ConnectionStatus.Expired })
      .where(eq(socialAccounts.id, setup.account.id));
    const result = await runCheckContainerStatus(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW),
    );
    expect(result.outcome).toBe('failed:account');
    expect(callsTo(http, 'GET', '/17889455560051444')).toHaveLength(0);
  });
});

describe('isolamento e segredos', () => {
  it('o motor de um cliente não toca no post, na conta nem no token de outro; nenhum token no publish_logs, no log ou no Redis', async () => {
    const mine = await publishablePost({ now: NOW, clientName: 'Café Aurora' });
    const theirs = await publishablePost({
      now: NOW,
      clientName: 'Concorrente',
      account: { accessToken: 'IGAAtokenDoOutroCliente99999999' },
    });
    mockQuota(http, mine.account.externalId);
    mockCreateContainer(http, mine.account.externalId);
    mockStatus(http, '17889455560051444', 'container_status_finished');
    mockPublish(http, mine.account.externalId);
    mockPermalink(http);
    const bridge = recordingBridge();
    const deps = harness.deps(NOW, { bridge });
    await runCreateContainer({ postId: mine.post.id, version: 1 }, deps);
    await runCheckContainerStatus({ postId: mine.post.id, version: 1 }, deps);
    await runPublishContainer({ postId: mine.post.id, version: 1 }, deps);
    expect((await postRow(mine.post.id)).status).toBe(PostStatus.Published);
    expect((await postRow(theirs.post.id)).status).toBe(PostStatus.Approved);
    expect(bridge.released).toEqual([mine.media[0]?.id]);
    const calls = http.calls();
    expect(calls.every((call) => !String(call.fullUrl).includes(theirs.account.externalId))).toBe(
      true,
    );
    const everything = JSON.stringify(calls.map((call) => [call.fullUrl, call.body]));
    expect(everything).not.toContain('IGAAtokenDoOutroCliente99999999');
    // Segredos: só mascarados no publish_logs, nunca no log nem no Redis.
    const logs = JSON.stringify(await logsOf(mine.post.id));
    expect(logs).not.toContain(ACCESS_TOKEN);
    expect(logs).toContain('IGAA…0000');
    expect(harness.log.text()).not.toContain(ACCESS_TOKEN);
    expect(await dumpRedis()).not.toContain(ACCESS_TOKEN);
    expect(JSON.stringify(harness.enqueued)).not.toContain(ACCESS_TOKEN);
    http.assertDone();
  });
});
