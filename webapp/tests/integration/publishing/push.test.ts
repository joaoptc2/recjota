import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@/server/db/client';
import { clients, users } from '@/server/db/schema';
import { getQueue, JobName, QueueName } from '@/server/jobs/queues';
import { resetEnvCache } from '@/server/lib/env';
import { receivesAgencyPush } from '@/server/modules/approvals/records';
import { runCheckContainerStatus } from '@/server/modules/publishing/engine';
import { RoleName } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { type FetchMock, mockFetch } from '../../helpers/http';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import {
  APP_SECRET,
  engineHarness,
  type Harness,
  mockStatus,
  publishablePost,
} from '../../helpers/publishing';
import { subscribeDevice, useVapidKeys } from '../../helpers/push';

// Push da falha definitiva de publicação (ARQUITETURA §8 e §23; APROVACAO-165 a APROVACAO-167):
// gestores do cliente, ou o reserva owner/admin ativo, e o autor, no aparelho inscrito; o botão
// "Avisos neste aparelho" aparece para quem recebe (receivesAgencyPush).

setupTemporaryStorage('rj-publish-push-');
// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useInlineMail();
// biome-ignore lint/correctness/useHookAtTopLevel: registra beforeEach/afterEach do Vitest, não é hook do React
useVapidKeys();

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

async function pushJobs() {
  // Fila própria do push desde a Fase E (§8.1): nada de `send-push` na `mail`.
  const mail = await getQueue(QueueName.Mail).getJobs(['waiting', 'delayed']);
  expect(mail.filter((job) => job.name === JobName.SendPush)).toEqual([]);
  const jobs = await getQueue(QueueName.Push).getJobs(['waiting', 'delayed']);
  return jobs.filter((job) => job.name === JobName.SendPush).map((job) => job.data);
}

describe('push da falha de publicação', () => {
  it('sem gestor ativo, o owner (reserva) e o autor recebem "Post não publicado" no aparelho; admin sem aparelho não', async () => {
    const owner = await createUser({ role: RoleName.Owner, name: 'Dona' });
    await createUser({ role: RoleName.Admin, name: 'Admin' });
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: { externalContainerId: '17889455560051444', containerCreatedAt: NOW, lockedAt: NOW },
    });
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, setup.gestor.id));
    expect(await receivesAgencyPush(owner.id, getDb())).toBe(true);
    expect(await receivesAgencyPush(setup.author.id, getDb())).toBe(true);
    await subscribeDevice(owner);
    await subscribeDevice(setup.author);
    mockStatus(http, '17889455560051444', 'container_status_error');
    await runCheckContainerStatus({ postId: setup.post.id, version: 1 }, harness.deps(NOW));
    const jobs = (await pushJobs()) as Array<{ userId: number; title: string; url: string }>;
    expect(jobs.map((job) => job.userId).sort()).toEqual([owner.id, setup.author.id].sort());
    expect(jobs[0]?.url).toContain(`/painel/posts/${setup.post.ulid}`);
    expect(JSON.stringify(jobs)).not.toContain('IGAA');
  });

  it('owner e admin só ganham "Avisos neste aparelho" enquanto algum cliente não arquivado está sem gestor ativo (o reserva da falha)', async () => {
    const owner = await createUser({ role: RoleName.Owner, name: 'Dona' });
    const admin = await createUser({ role: RoleName.Admin, name: 'Admin' });
    // Sem cliente nenhum: ninguém para reservar.
    expect(await receivesAgencyPush(owner.id, getDb())).toBe(false);
    const setup = await publishablePost({ now: NOW });
    // O cliente tem gestora ativa: a falha vai para ela e o autor, não para owner/admin.
    expect(await receivesAgencyPush(owner.id, getDb())).toBe(false);
    expect(await receivesAgencyPush(admin.id, getDb())).toBe(false);
    expect(await receivesAgencyPush(setup.gestor.id, getDb())).toBe(true);
    // Um segundo cliente sem gestor: owner e admin passam a ser o reserva.
    const orphan = await createClient({ name: 'Cliente sem gestor' });
    expect(await receivesAgencyPush(owner.id, getDb())).toBe(true);
    expect(await receivesAgencyPush(admin.id, getDb())).toBe(true);
    // Arquivado não conta (o motor não publica post de cliente arquivado).
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, orphan.id));
    expect(await receivesAgencyPush(owner.id, getDb())).toBe(false);
    // Owner inativo nunca.
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, setup.gestor.id));
    expect(await receivesAgencyPush(owner.id, getDb())).toBe(true);
    await getDb().update(users).set({ isActive: false }).where(eq(users.id, owner.id));
    expect(await receivesAgencyPush(owner.id, getDb())).toBe(false);
  });

  it('falha transitória não manda push (só a definitiva)', async () => {
    const setup = await publishablePost({
      now: NOW,
      status: 'publishing',
      post: { externalContainerId: '17889455560051444', containerCreatedAt: NOW, lockedAt: NOW },
    });
    await subscribeDevice(setup.author);
    await subscribeDevice(setup.gestor);
    mockStatus(http, '17889455560051444', 'container_status_in_progress');
    await runCheckContainerStatus(
      { postId: setup.post.id, version: 1 },
      harness.deps(new Date(NOW.getTime() + 5 * 60_000)),
    );
    expect(await pushJobs()).toEqual([]);
  });
});
