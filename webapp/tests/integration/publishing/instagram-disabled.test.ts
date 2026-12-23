import type { Job } from 'bullmq';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { posts, socialAccounts } from '@/server/db/schema';
import { getQueue, JobName, QUEUE_NAMES } from '@/server/jobs/queues';
import { schedulers, syncSchedulers } from '@/server/jobs/schedulers';
import { resetEnvCache } from '@/server/lib/env';
import { INSTAGRAM_ROUTINE_DISABLED_LOG } from '@/server/lib/features';
import { checkContainers, dispatchDuePosts } from '@/server/modules/publishing/dispatcher';
import {
  runCheckContainerStatus,
  runCreateContainer,
  runPublishContainer,
} from '@/server/modules/publishing/engine';
import { PostStatus } from '@/shared/enums';
import { INSTAGRAM_ROUTINES } from '@/shared/rules/instagram-mode';
import { startWorker, type WorkerHandle } from '@/worker/main';
import { processors } from '@/worker/processors';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  createClient,
  createPost,
  createSocialAccount,
  type PostRow,
} from '../../helpers/factories';
import { captureLogger } from '../../helpers/log-capture';
import { engineHarness } from '../../helpers/publishing';

/**
 * Publicação automática desligada (`INSTAGRAM_ENABLED=false`, Fase 1; ARQUITETURA §34): os jobs
 * que já estavam na fila antes do deploy não falam com o Instagram nem mexem no post (sem trava,
 * sem "Falhou", sem jobs seguintes), e o worker não registra as rotinas do Instagram — tira do
 * Redis as que estavam lá. Nenhuma chamada sai para a Graph API (a guarda de rede dos testes
 * derrubaria qualquer uma).
 */

const NOW = new Date('2026-12-10T12:00:00.000Z');
let handle: WorkerHandle | undefined;

async function reload(post: Pick<PostRow, 'id'>): Promise<PostRow> {
  const [row] = await getDb().select().from(posts).where(eq(posts.id, post.id));
  if (row === undefined) throw new Error('post sumiu');
  return row;
}

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  vi.stubEnv('INSTAGRAM_ENABLED', 'false');
  resetEnvCache();
});

afterEach(async () => {
  await handle?.stop();
  handle = undefined;
  vi.unstubAllEnvs();
  resetEnvCache();
  await resetRedis();
});

async function duePost(state: 'approved' | 'scheduled') {
  const client = await createClient();
  const account = await createSocialAccount({ clientId: client.id });
  return createPost({
    clientId: client.id,
    state,
    socialAccountId: account.id,
    scheduledAt: new Date(NOW.getTime() - 5 * 60_000),
  });
}

describe('jobs de publicação com a flag desligada', () => {
  it('despacho: nada entra na fila, o post vencido fica "Agendado" e o log diz por quê', async () => {
    const post = await duePost('scheduled');
    const log = captureLogger();
    const enqueued: unknown[] = [];
    const result = await dispatchDuePosts({
      now: NOW,
      logger: log.logger,
      enqueue: async (items) => {
        enqueued.push(...items);
      },
    });
    expect(result).toMatchObject({ ran: true, disabled: true, dispatched: 0, skipped: 0 });
    expect(result.summary).toContain('INSTAGRAM_ENABLED=false');
    expect(enqueued).toEqual([]);
    expect(await reload(post)).toMatchObject({ status: PostStatus.Scheduled, lockedAt: null });
    expect(
      log.lines.some((line) => String(line.msg).includes('Publicação automática desligada')),
    ).toBe(true);

    const containers = await checkContainers({
      now: NOW,
      logger: log.logger,
      enqueue: async () => {},
    });
    expect(containers).toMatchObject({ ran: true, disabled: true, requeued: 0, resumed: 0 });
  });

  it('create-container de antes do deploy: recusado com log, sem trava e sem "Falhou"', async () => {
    const post = await duePost('approved');
    const harness = engineHarness();
    const result = await runCreateContainer(
      { postId: post.id, version: post.currentVersion },
      harness.deps(NOW),
    );
    expect(result).toEqual({ outcome: 'instagram_disabled', followUps: [] });
    expect(harness.enqueued).toEqual([]);
    const row = await reload(post);
    expect(row).toMatchObject({
      status: PostStatus.Approved,
      lockedAt: null,
      lockedBy: null,
      publishAttempts: 0,
      lastError: null,
      externalContainerId: null,
    });
    expect(row.lockVersion).toBe(post.lockVersion);
    const warning = harness.log.lines.find((line) =>
      String(line.msg).includes('Publicação automática desligada'),
    );
    expect(warning).toMatchObject({ post_id: post.id, versao: post.currentVersion });
    expect(String(warning?.msg)).toContain('o post ficou como estava');
  });

  it('check-container-status e publish-container de um post "Publicando": recusados, o post continua "Publicando" (sem ir para "Falhou")', async () => {
    const client = await createClient();
    const post = await createPost({
      clientId: client.id,
      status: PostStatus.Publishing,
      externalContainerId: '17890000000000001',
      lockedAt: new Date(NOW.getTime() - 60_000),
      publishAttempts: 1,
    });
    const harness = engineHarness();
    for (const run of [runCheckContainerStatus, runPublishContainer]) {
      const result = await run(
        { postId: post.id, version: post.currentVersion },
        harness.deps(NOW),
      );
      expect(result.outcome).toBe('instagram_disabled');
    }
    const row = await reload(post);
    expect(row).toMatchObject({
      status: PostStatus.Publishing,
      externalContainerId: '17890000000000001',
      publishAttempts: 1,
      lastError: null,
    });
    expect(harness.enqueued).toEqual([]);
  });

  it('pelo registro do worker (o job que sai da fila): mesmo resultado', async () => {
    const post = await duePost('scheduled');
    const log = captureLogger();
    const processor = processors[JobName.CreateContainer];
    if (processor === undefined) throw new Error('sem processador');
    const outcome = await processor(
      { postId: post.id, version: post.currentVersion },
      { job: {} as Job, logger: log.logger },
    );
    expect(outcome).toBe('instagram_disabled');
    expect((await reload(post)).status).toBe(PostStatus.Scheduled);
  });
});

describe('rotinas do Instagram que sobraram na fila com a flag desligada', () => {
  // Revisão da Fase 1: o worker começa a processar antes de o `syncSchedulers` tirar as rotinas
  // do Redis, e a rotina vencida durante o deploy (renovar-tokens às 03:00, as métricas às
  // 04:10/04:40, o relatório do dia 1) sai da fila logo na subida — ou um job de coleta que o
  // despachante enfileirou antes do deploy. Nenhuma delas fala com o Instagram nem enfileira nada.
  it('renovar tokens, despachar e coletar métricas e o relatório mensal: recusados, sem chamada ao Instagram e sem jobs novos', async () => {
    const client = await createClient();
    const account = await createSocialAccount({ clientId: client.id, state: 'expiringSoon' });
    const published = await createPost({
      clientId: client.id,
      state: 'published',
      socialAccountId: account.id,
      externalPostId: '17890000000000001',
      publishedAt: new Date(Date.now() - 2 * 86_400_000),
    });
    const before = await getDb()
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, account.id));
    const cases = [
      [JobName.RefreshSocialTokens, {}],
      [JobName.DispatchAccountMetrics, {}],
      [JobName.DispatchPostMetrics, {}],
      [JobName.SyncAccountMetrics, { socialAccountId: account.id, date: '2026-12-09' }],
      [JobName.SyncPostMetrics, { postId: published.id }],
      [JobName.SendMonthlyReports, {}],
    ] as const;
    for (const [name, data] of cases) {
      const log = captureLogger();
      const processor = processors[name] as
        | ((payload: unknown, context: { job: Job; logger: typeof log.logger }) => Promise<unknown>)
        | undefined;
      if (processor === undefined) throw new Error(`sem processador: ${name}`);
      const result = await processor(data, { job: {} as Job, logger: log.logger });
      expect(result, name).toMatchObject({
        disabled: true,
        summary: INSTAGRAM_ROUTINE_DISABLED_LOG,
      });
      expect(log.text(), name).toContain('INSTAGRAM_ENABLED=false');
    }
    for (const name of QUEUE_NAMES) {
      expect(await getQueue(name).getJobCounts('waiting', 'delayed', 'prioritized'), name).toEqual({
        waiting: 0,
        delayed: 0,
        prioritized: 0,
      });
    }
    // O token não foi renovado nem a conta marcada como expirada.
    expect(
      await getDb().select().from(socialAccounts).where(eq(socialAccounts.id, account.id)),
    ).toEqual(before);
  });

  it('com a flag ligada, as mesmas rotinas rodam como antes (o despacho das métricas enfileira a coleta)', async () => {
    vi.stubEnv('INSTAGRAM_ENABLED', 'true');
    resetEnvCache();
    const client = await createClient();
    await createSocialAccount({ clientId: client.id });
    const processor = processors[JobName.DispatchAccountMetrics];
    if (processor === undefined) throw new Error('sem processador');
    const result = await processor({}, { job: {} as Job, logger: captureLogger().logger });
    expect(result).toMatchObject({ queued: 1 });
    expect(result).not.toHaveProperty('disabled');
  });
});

describe('worker com a flag desligada', () => {
  it('a subida tira do Redis as rotinas do Instagram que um deploy anterior registrou e mantém as outras', async () => {
    // Deploy anterior, com a publicação automática ligada: as 12 rotinas no Redis.
    await syncSchedulers(schedulers);
    handle = await startWorker({ processors: {}, queues: [], bootHeartbeat: false });
    const registered: string[] = [];
    for (const name of QUEUE_NAMES) {
      for (const scheduler of await getQueue(name).getJobSchedulers()) {
        registered.push(scheduler.id ?? scheduler.key);
      }
    }
    const instagram = INSTAGRAM_ROUTINES.map((routine) => routine.id);
    for (const id of instagram) {
      expect(registered, id).not.toContain(id);
    }
    expect(registered.sort()).toEqual(
      schedulers
        .map((definition) => definition.id)
        .filter((id) => !instagram.includes(id as (typeof instagram)[number]))
        .sort(),
    );
  });

  it('com a flag ligada, a subida registra as 12', async () => {
    vi.stubEnv('INSTAGRAM_ENABLED', 'true');
    resetEnvCache();
    handle = await startWorker({ processors: {}, queues: [], bootHeartbeat: false });
    let total = 0;
    for (const name of QUEUE_NAMES) {
      total += (await getQueue(name).getJobSchedulers()).length;
    }
    expect(total).toBe(schedulers.length);
  });
});
