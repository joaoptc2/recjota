import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { posts, publishLogs } from '@/server/db/schema';
import { type EnqueueItem, enqueueMany, getQueue, QueueName } from '@/server/jobs/queues';
import { schedulers } from '@/server/jobs/schedulers';
import { resetEnvCache } from '@/server/lib/env';
import {
  checkContainers,
  dispatchDuePosts,
  prunePublishLogs,
} from '@/server/modules/publishing/dispatcher';
import { runCreateContainer } from '@/server/modules/publishing/engine';
import { ApprovalStatus, PostStatus, PublishStage } from '@/shared/enums';
import { processors } from '@/worker/processors';
import { dumpRedis, resetDb, resetRedis } from '../../helpers/db';
import { createPost } from '../../helpers/factories';
import { type FetchMock, mockFetch } from '../../helpers/http';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import {
  ACCESS_TOKEN,
  APP_SECRET,
  engineHarness,
  type Harness,
  mockCreateContainer,
  mockQuota,
  publishablePost,
} from '../../helpers/publishing';

// tests/Feature/Publishing/PublishingCommandsTest.php (INSTAGRAM-307 a INSTAGRAM-311), a rede de
// segurança (INSTAGRAM-189), a poda do log (INSTAGRAM-123, INSTAGRAM-343, CLIENTES-074) e os
// agendamentos (INSTAGRAM-186, INSTAGRAM-187, CLIENTES-170).

setupTemporaryStorage('rj-publish-dispatch-');
// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();

const NOW = new Date('2026-12-10T12:00:00Z');
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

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

function collector() {
  const items: EnqueueItem[] = [];
  return {
    items,
    enqueue: async (more: readonly EnqueueItem[]) => {
      items.push(...more);
    },
  };
}

describe('despachante', () => {
  it('despacha só o que está na hora e elegível; pula a versão não aprovada com a linha do motivo (INSTAGRAM-307, INSTAGRAM-053 a INSTAGRAM-056, INSTAGRAM-157)', async () => {
    const base = await publishablePost({ now: NOW });
    const common = {
      clientId: base.client.id,
      socialAccountId: base.account.id,
      approvalStatus: ApprovalStatus.Approved,
      approvedVersion: 1,
      currentVersion: 1,
    };
    const scheduled = await createPost({
      ...common,
      status: PostStatus.Scheduled,
      scheduledAt: minutes(-5),
    });
    const future = await createPost({
      ...common,
      status: PostStatus.Scheduled,
      scheduledAt: minutes(5),
    });
    const draft = await createPost({
      ...common,
      status: PostStatus.Draft,
      scheduledAt: minutes(-5),
    });
    const retry = await createPost({
      ...common,
      status: PostStatus.Failed,
      scheduledAt: minutes(-30),
      publishAttempts: 2,
      lastErrorIsPermanent: false,
      nextAttemptAt: minutes(0),
    });
    const retryLater = await createPost({
      ...common,
      status: PostStatus.Failed,
      scheduledAt: minutes(-30),
      publishAttempts: 2,
      nextAttemptAt: minutes(1),
    });
    const permanent = await createPost({
      ...common,
      status: PostStatus.Failed,
      scheduledAt: minutes(-30),
      publishAttempts: 1,
      lastErrorIsPermanent: true,
      nextAttemptAt: minutes(-1),
    });
    const exhausted = await createPost({
      ...common,
      status: PostStatus.Failed,
      scheduledAt: minutes(-30),
      publishAttempts: 6,
      nextAttemptAt: minutes(-1),
    });
    const deleted = await createPost({
      ...common,
      status: PostStatus.Scheduled,
      scheduledAt: minutes(-5),
      deletedAt: NOW,
    });
    const edited = await createPost({
      ...common,
      status: PostStatus.Scheduled,
      scheduledAt: minutes(-5),
      currentVersion: 3,
      approvedVersion: 2,
    });
    const noApproval = await createPost({
      clientId: base.client.id,
      socialAccountId: null,
      status: PostStatus.Scheduled,
      approvalStatus: ApprovalStatus.NotRequired,
      approvedVersion: null,
      currentVersion: 4,
      scheduledAt: minutes(-2),
    });
    // Sem conta, mas aprovado: entra, para falhar com a instrução (INSTAGRAM-054).
    const noAccount = await createPost({
      ...common,
      socialAccountId: null,
      status: PostStatus.Approved,
      scheduledAt: minutes(-3),
    });
    // Preso em "Publicando" sem container: com lock vencido entra; com lock vivo, não.
    const stuckExpired = await createPost({
      ...common,
      status: PostStatus.Publishing,
      scheduledAt: minutes(-30),
      lockedAt: minutes(-16),
    });
    const stuckAlive = await createPost({
      ...common,
      status: PostStatus.Publishing,
      scheduledAt: minutes(-30),
      lockedAt: minutes(-3),
    });
    const publishingWithContainer = await createPost({
      ...common,
      status: PostStatus.Publishing,
      scheduledAt: minutes(-30),
      externalContainerId: '17889455560051444',
      containerCreatedAt: minutes(-2),
      lockedAt: minutes(-20),
    });
    const awaitingClient = await createPost({
      ...common,
      status: PostStatus.AwaitingClient,
      approvalStatus: ApprovalStatus.Pending,
      approvedVersion: null,
      scheduledAt: minutes(-5),
    });
    const locked = await createPost({
      ...common,
      status: PostStatus.Scheduled,
      scheduledAt: minutes(-5),
      lockedAt: minutes(-3),
    });
    // Retry vencido, mas reagendado para depois: espera a data (`scheduled_at` ≤ agora).
    const retryRescheduled = await createPost({
      ...common,
      status: PostStatus.Failed,
      scheduledAt: minutes(10),
      publishAttempts: 2,
      lastErrorIsPermanent: false,
      nextAttemptAt: minutes(-1),
    });
    const queue = collector();
    const result = await dispatchDuePosts({
      now: NOW,
      logger: harness.log.logger,
      enqueue: queue.enqueue,
    });
    const dispatchedIds = queue.items
      .map((item) => (item.payload as { postId: number }).postId)
      .sort((a, b) => a - b);
    expect(dispatchedIds).toEqual(
      [base.post.id, scheduled.id, retry.id, noApproval.id, noAccount.id, stuckExpired.id].sort(
        (a, b) => a - b,
      ),
    );
    expect(result.summary).toBe('6 despachado(s), 1 pulado(s).');
    expect(result.lines).toContain(
      `#${edited.id} pulado: versão atual (3) difere da aprovada (2).`,
    );
    expect(result.lines).toContain(`#${noApproval.id} despachado (sem conta, v4).`);
    expect(
      queue.items.find((item) => (item.payload as { postId: number }).postId === noApproval.id),
    ).toEqual({
      name: 'create-container',
      payload: { postId: noApproval.id, version: 4 },
    });
    for (const skipped of [
      future,
      draft,
      awaitingClient,
      publishingWithContainer,
      retryLater,
      permanent,
      exhausted,
      locked,
      retryRescheduled,
      stuckAlive,
      deleted,
    ]) {
      expect(dispatchedIds).not.toContain(skipped.id);
    }
    // O resumo vai para o log estruturado (adaptação 4).
    expect(harness.log.withMessage('6 despachado(s), 1 pulado(s).')).toHaveLength(1);
  });

  it('no máximo 20 por passada, --limite=3, e os sem data primeiro (INSTAGRAM-308)', async () => {
    const base = await publishablePost({ now: NOW });
    const common = {
      clientId: base.client.id,
      socialAccountId: base.account.id,
      approvalStatus: ApprovalStatus.Approved,
      approvedVersion: 1,
      currentVersion: 1,
      status: PostStatus.Scheduled,
    };
    for (let index = 0; index < 24; index += 1) {
      await createPost({ ...common, scheduledAt: minutes(-60 + index) });
    }
    const stuck = await createPost({
      ...common,
      status: PostStatus.Publishing,
      scheduledAt: null,
      lockedAt: minutes(-20),
    });
    const all = collector();
    const result = await dispatchDuePosts({
      now: NOW,
      logger: harness.log.logger,
      enqueue: all.enqueue,
    });
    expect(result.dispatched).toBe(20);
    expect((all.items[0]?.payload as { postId: number } | undefined)?.postId).toBe(stuck.id);
    const three = collector();
    expect(
      (
        await dispatchDuePosts(
          { now: NOW, logger: harness.log.logger, enqueue: three.enqueue },
          { limit: 3 },
        )
      ).dispatched,
    ).toBe(3);
    expect(
      (
        await dispatchDuePosts(
          { now: NOW, logger: harness.log.logger, enqueue: three.enqueue },
          { limit: 0 },
        )
      ).dispatched,
    ).toBe(1);
  });

  it('20 posts vencidos com a aprovação de outra versão (presos do Laravel, INSTAGRAM-228) não ocupam as vagas da passada: o válido sai e os presos ficam no log como pulados (divergência de INSTAGRAM-227)', async () => {
    const base = await publishablePost({ now: NOW });
    const stuck = {
      clientId: base.client.id,
      socialAccountId: base.account.id,
      status: PostStatus.Scheduled,
      approvalStatus: ApprovalStatus.Approved,
      currentVersion: 2,
      approvedVersion: 1,
    };
    // Os presos vêm antes na ordem do despachante (data mais antiga).
    const stuckPosts = [];
    for (let index = 0; index < 20; index += 1) {
      stuckPosts.push(await createPost({ ...stuck, scheduledAt: minutes(-120 + index) }));
    }
    const first = collector();
    const result = await dispatchDuePosts({
      now: NOW,
      logger: harness.log.logger,
      enqueue: first.enqueue,
    });
    // O publicável (base.post, vencido há pouco) sai mesmo com os 20 presos na frente.
    expect(first.items.map((item) => (item.payload as { postId: number }).postId)).toEqual([
      base.post.id,
    ]);
    expect(result.summary).toBe('1 despachado(s), 20 pulado(s).');
    for (const post of stuckPosts) {
      expect(result.lines).toContain(
        `#${post.id} pulado: versão atual (2) difere da aprovada (1).`,
      );
    }
    // Com o limite menor, a contagem dos pulados também fica no limite (é só o log).
    const small = collector();
    expect(
      (
        await dispatchDuePosts(
          { now: NOW, logger: harness.log.logger, enqueue: small.enqueue },
          { limit: 3 },
        )
      ).summary,
    ).toBe('1 despachado(s), 3 pulado(s).');
  });

  it('duas passadas ao mesmo tempo: só uma roda e cada post entra na fila uma vez (lição 9)', async () => {
    const setup = await publishablePost({ now: NOW });
    const queue = collector();
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        dispatchDuePosts({ now: NOW, logger: harness.log.logger, enqueue: queue.enqueue }),
      ),
    );
    expect(results.filter((result) => result.ran).length).toBeGreaterThanOrEqual(1);
    // Uma passada que não rodou não enfileira; as que rodaram em sequência mandam o mesmo
    // par {post, versão} (de propósito, INSTAGRAM-363), e o job decide pelo lock.
    const ids = queue.items.map((item) => (item.payload as { postId: number }).postId);
    expect(new Set(ids)).toEqual(new Set([setup.post.id]));
    expect(ids.length).toBe(results.filter((result) => result.ran).length);
  });
});

describe('rede de segurança dos containers', () => {
  it('reenfileira só as checagens vencidas há 1 min ou mais (nulas primeiro) e adia a próxima para agora + 60 s (INSTAGRAM-309, INSTAGRAM-189, INSTAGRAM-158)', async () => {
    const base = await publishablePost({ now: NOW });
    const common = {
      clientId: base.client.id,
      socialAccountId: base.account.id,
      status: PostStatus.Publishing,
      approvalStatus: ApprovalStatus.Approved,
      approvedVersion: 1,
      currentVersion: 2,
      externalContainerId: '999',
      containerCreatedAt: NOW,
      lockedAt: NOW,
    };
    const overdue = await createPost({ ...common, containerNextCheckAt: minutes(-1) });
    const nullCheck = await createPost({ ...common, containerNextCheckAt: null });
    const waiting = await createPost({
      ...common,
      containerNextCheckAt: new Date(NOW.getTime() - 59_000),
    });
    const published = await createPost({
      ...common,
      externalPostId: '1',
      containerNextCheckAt: minutes(-10),
    });
    // Os dois casos que faltavam do PHP ($noPrazo e $semContainer): checagem no futuro (+30 s) e
    // "Publicando" sem container (ainda criando), mesmo com a checagem vencida.
    const onTime = await createPost({
      ...common,
      containerNextCheckAt: new Date(NOW.getTime() + 30_000),
    });
    const noContainer = await createPost({
      ...common,
      externalContainerId: null,
      containerCreatedAt: null,
      containerNextCheckAt: minutes(-10),
    });
    const queue = collector();
    const result = await checkContainers({
      now: NOW,
      logger: harness.log.logger,
      enqueue: queue.enqueue,
    });
    expect(result.summary).toBe('2 checagem(ns) reenfileirada(s).');
    expect(queue.items).toEqual([
      { name: 'check-container-status', payload: { postId: nullCheck.id, version: 2 } },
      { name: 'check-container-status', payload: { postId: overdue.id, version: 2 } },
    ]);
    expect(result.lines).toEqual([
      `#${nullCheck.id}: checagem do container 999 reenfileirada.`,
      `#${overdue.id}: checagem do container 999 reenfileirada.`,
    ]);
    const [row] = await getDb().select().from(posts).where(eq(posts.id, overdue.id));
    expect(row?.containerNextCheckAt?.toISOString()).toBe(minutes(1).toISOString());
    for (const other of [waiting, published, onTime, noContainer]) {
      expect(queue.items.map((item) => (item.payload as { postId: number }).postId)).not.toContain(
        other.id,
      );
    }
    // Logo em seguida não reenfileira de novo.
    const again = collector();
    await checkContainers({ now: NOW, logger: harness.log.logger, enqueue: again.enqueue });
    expect(again.items.filter((item) => item.name === 'check-container-status')).toEqual([]);
  });
});

describe('fila e agendamentos', () => {
  it('despachar-publicacoes e checar-containers a cada minuto, limpar-logs às 02:50, com os processadores registrados (INSTAGRAM-310, INSTAGRAM-186, INSTAGRAM-187, CLIENTES-170)', () => {
    expect(schedulers.find((entry) => entry.id === 'despachar-publicacoes')).toMatchObject({
      job: 'dispatch-due-posts',
      pattern: '* * * * *',
      payload: {},
    });
    expect(schedulers.find((entry) => entry.id === 'checar-containers')).toMatchObject({
      job: 'check-containers',
      pattern: '* * * * *',
      payload: {},
    });
    expect(schedulers.find((entry) => entry.id === 'limpar-logs')).toMatchObject({
      job: 'cleanup-logs',
      pattern: '50 2 * * *',
    });
    for (const job of [
      'dispatch-due-posts',
      'check-containers',
      'create-container',
      'check-container-status',
      'publish-container',
      'cleanup-logs',
    ] as const) {
      expect(processors[job]).toBeTypeOf('function');
    }
  });

  it('os jobs do motor entram no BullMQ com uma tentativa, sem jobId que deduplique, a checagem com 60 s de atraso e nenhum token no Redis (INSTAGRAM-311, INSTAGRAM-119, INSTAGRAM-363, INSTAGRAM-172)', async () => {
    const setup = await publishablePost({ now: NOW });
    mockQuota(http, setup.account.externalId);
    mockCreateContainer(http, setup.account.externalId);
    await dispatchDuePosts({ now: NOW, logger: harness.log.logger });
    await dispatchDuePosts({ now: NOW, logger: harness.log.logger });
    const queue = getQueue(QueueName.Publishing);
    const waiting = await queue.getWaiting();
    expect(waiting.map((job) => [job.name, job.data, job.opts.attempts])).toEqual([
      ['create-container', { postId: setup.post.id, version: 1 }, 1],
      ['create-container', { postId: setup.post.id, version: 1 }, 1],
    ]);
    expect(new Set(waiting.map((job) => job.id)).size).toBe(2);

    await runCreateContainer(
      { postId: setup.post.id, version: 1 },
      harness.deps(NOW, { enqueue: async (items) => void (await enqueueMany(items)) }),
    );
    const delayed = await queue.getDelayed();
    expect(delayed).toHaveLength(1);
    expect(delayed[0]?.name).toBe('check-container-status');
    expect(delayed[0]?.opts).toMatchObject({ attempts: 1, delay: 60_000 });
    expect(delayed[0]?.data).toEqual({ postId: setup.post.id, version: 1 });
    const redis = await dumpRedis();
    expect(redis).toContain('publishing-limit');
    expect(redis).not.toContain(ACCESS_TOKEN);
    expect(redis).not.toContain('IGAA');
  });
});

describe('poda do log de publicação', () => {
  it('apaga o log com mais de 90 dias e mantém o de exatamente 90 (INSTAGRAM-123, INSTAGRAM-343, CLIENTES-074)', async () => {
    const setup = await publishablePost({ now: NOW });
    const day = 86_400_000;
    const insert = (createdAt: Date) =>
      getDb()
        .insert(publishLogs)
        .values({
          postId: setup.post.id,
          attempt: 1,
          stage: PublishStage.Container,
          request: {},
          response: {},
          succeeded: true,
          createdAt,
        })
        .returning({ id: publishLogs.id });
    const [old] = await insert(new Date(NOW.getTime() - 91 * day));
    const [limit] = await insert(new Date(NOW.getTime() - 90 * day));
    const [recent] = await insert(new Date(NOW.getTime() - day));
    expect(await prunePublishLogs({ now: NOW, logger: harness.log.logger })).toBe(1);
    const left = (await getDb().select({ id: publishLogs.id }).from(publishLogs)).map(
      (row) => row.id,
    );
    expect(left.sort()).toEqual([limit?.id, recent?.id].sort());
    expect(left).not.toContain(old?.id);
  });
});
