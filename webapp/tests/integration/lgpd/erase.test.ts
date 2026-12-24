import { access, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { excluirCliente } from '@/app/_actions/clients';
import { systemContext } from '@/server/authz/context';
import { getDb, getPool, withTransaction } from '@/server/db/client';
import {
  activityLog,
  clients,
  clientUser,
  invitations,
  MorphType,
  mediaAssets,
  NotificationType,
  notifications,
  passwordResetTokens,
  posts,
  pushSubscriptions,
  reports,
  sessions,
  users,
} from '@/server/db/schema';
import {
  enqueue,
  getQueue,
  getRedis,
  JobName,
  jobDefinitions,
  QUEUE_NAMES,
  QueueName,
  whenRedisReady,
} from '@/server/jobs/queues';
import { schedulers } from '@/server/jobs/schedulers';
import { getEnv } from '@/server/lib/env';
import { ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { takeFlash } from '@/server/lib/flash';
import { logger } from '@/server/lib/logger';
import { clearSentMail, sentMail } from '@/server/mail/transport';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { remindPendingApprovals } from '@/server/modules/approvals/reminders';
import { requestCloudImport } from '@/server/modules/cloud/import';
import { mapNotificationType } from '@/server/modules/import/rules';
import { deleteClientData } from '@/server/modules/lgpd/actions/delete-client-data';
import {
  ERASE_QUEUE_FAILED_MESSAGES,
  ERASE_QUEUES_UNREACHABLE_MESSAGE,
  eraseClient,
  eraseQueueEventsFailedMessage,
  ROUTINE_LINES_OMITTED,
  ROUTINES_WITH_CLIENT_TEXT,
  sweepOrphanClientFolders,
  withoutLinesIfClientErased,
} from '@/server/modules/lgpd/erase';
import { deleteClientDataAction } from '@/server/modules/lgpd/form-actions';
import { cleanupTemporaryMedia, generateMediaDerivatives } from '@/server/modules/media/jobs';
import {
  cachedMetricsSummary,
  type MetricsSummary,
  metricsSummaryCacheKey,
} from '@/server/modules/metrics/summary';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import {
  deliverSystemAlert,
  expiringTokensAlert,
  failedJobsAlert,
  systemAlertCooldownKey,
} from '@/server/modules/notifications/system';
import { runGenerateMonthlyReport } from '@/server/modules/reports/generation';
import { dispatchMonthlyReports } from '@/server/modules/reports/monthly';
import type { PdfRenderer } from '@/server/modules/reports/pdf';
import { lockReportMonth, openReportRequest } from '@/server/modules/reports/records';
import {
  FailedJobGoneError,
  retryFailedJob,
} from '@/server/modules/system/actions/retry-failed-job';
import { connectedAccountsExpiringWithin, runHeartbeat } from '@/server/modules/system/heartbeat';
import { inviteUser } from '@/server/modules/users/actions/invite-user';
import { localStorage } from '@/server/storage';
import {
  ApprovalStatus,
  MediaProcessingStatus,
  PostStatus,
  RoleName,
  UserType,
} from '@/shared/enums';
import { CLIENT_ROUTES, withPanelNotice } from '@/shared/panel-notices';
import { clientErasedMessage, LGPD_MESSAGES } from '@/shared/rules/lgpd';
import { startWorker, type WorkerHandle } from '@/worker/main';
import { processors } from '@/worker/processors';
import { approvalScenario, readyPost } from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachUserToClient,
  createApproval,
  createClient,
  createCloudConnection,
  createInvitation,
  createMediaAsset,
  createPost,
  createSocialAccount,
  createUser,
} from '../../helpers/factories';
import { createCompletedJobs, createFailedJobs, obliterateQueues } from '../../helpers/failed-jobs';
import { seedClientWithEverything } from '../../helpers/lgpd';
import { holdLock, waitForLockWaiters } from '../../helpers/locks';
import { captureLogger } from '../../helpers/log-capture';
import { jpeg, setupTemporaryStorage, signIn } from '../../helpers/media';
import { redirectTarget, resetFakeRequest } from '../../helpers/next';
import { subscribeDevice, useVapidKeys } from '../../helpers/push';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
// O batimento roda aqui sem tratar do disco: o da máquina de teste não pode gerar alerta.
vi.mock(
  '@/server/modules/system/disk',
  async () => (await import('../../helpers/disk')).diskModuleBelowAlert,
);

/**
 * Exclusão definitiva do cliente (`DeleteClientData` + `ClientDataController::destroy` do
 * Laravel; ARQUITETURA §30), com Postgres e Redis reais e arquivos de verdade num STORAGE_PATH
 * temporário: o que sai (linhas, arquivos, pessoas, notificações, auditoria), o que fica (o outro
 * cliente, a equipe, quem tem outro cliente), a confirmação, a policy, corridas com os jobs que
 * gravam arquivo do cliente e a varredura das pastas que sobram.
 */

const storage = setupTemporaryStorage('rj-lgpd-erase-');
const HOUR = 60 * 60 * 1000;
let handle: WorkerHandle | undefined;

async function exists(relative: string): Promise<boolean> {
  try {
    await access(path.join(storage.root(), relative));
    return true;
  } catch {
    return false;
  }
}

/** Arquivos (não pastas) sob um caminho relativo; pasta ausente → 0. */
async function filesUnder(relative: string): Promise<number> {
  try {
    const entries = await readdir(path.join(storage.root(), relative), {
      recursive: true,
      withFileTypes: true,
    });
    return entries.filter((entry) => entry.isFile()).length;
  } catch {
    return 0;
  }
}

/** Tabelas do schema com a coluna pedida (para conferir que nenhuma linha sobrou). */
async function tablesWithColumn(column: string): Promise<string[]> {
  const result = await getPool().query<{ table_name: string }>(
    `select table_name from information_schema.columns
      where table_schema = 'public' and column_name = $1 order by table_name`,
    [column],
  );
  return result.rows.map((row) => row.table_name);
}

async function rowsReferencing(column: string, id: number): Promise<Record<string, number>> {
  const leftovers: Record<string, number> = {};
  for (const table of await tablesWithColumn(column)) {
    const result = await getPool().query<{ n: string }>(
      `select count(*)::text as n from public."${table}" where "${column}" = $1`,
      [id],
    );
    const count = Number(result.rows[0]?.n ?? 0);
    if (count > 0) leftovers[table] = count;
  }
  return leftovers;
}

/**
 * Todo o texto guardado no Redis do teste (chaves e valores de qualquer tipo: os hashes dos jobs,
 * listas, conjuntos e os streams de eventos do BullMQ), para conferir que nada de um cliente sobrou.
 */
async function redisText(): Promise<string> {
  const redis = getRedis();
  await whenRedisReady(redis);
  const parts: string[] = [];
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(
      cursor,
      'MATCH',
      `${getEnv().REDIS_PREFIX}:*`,
      'COUNT',
      500,
    );
    cursor = next;
    for (const key of keys) {
      const type = await redis.type(key);
      const value =
        type === 'hash'
          ? await redis.hgetall(key)
          : type === 'string'
            ? await redis.get(key)
            : type === 'list'
              ? await redis.lrange(key, 0, -1)
              : type === 'set'
                ? await redis.smembers(key)
                : type === 'zset'
                  ? await redis.zrange(key, 0, -1)
                  : type === 'stream'
                    ? await redis.xrange(key, '-', '+')
                    : null;
      parts.push(key, JSON.stringify(value));
    }
  } while (cursor !== '0');
  return parts.join('\n');
}

/** Pares [campo, valor] de uma entrada de stream (`XRANGE` devolve a lista achatada). */
function chunk(fields: string[]): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    pairs.push([fields[index] as string, fields[index + 1] as string]);
  }
  return pairs;
}

async function eraseEvents() {
  return getDb().select().from(activityLog).where(eq(activityLog.event, 'erase'));
}

describe('exclusão definitiva do cliente (LGPD)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
    clearSentMail();
    // Os ids recomeçam a cada teste (RESTART IDENTITY): a pasta clients/{id} do teste anterior
    // não pode somar arquivos à contagem deste.
    for (const entry of await readdir(storage.root())) {
      await rm(path.join(storage.root(), entry), { recursive: true, force: true });
    }
  });

  afterEach(async () => {
    await handle?.stop();
    handle = undefined;
    vi.restoreAllMocks();
  });

  it('owner exclui: o cliente e tudo dele saem (nenhuma linha com client_id, filhas em cascata), os arquivos (original, derivados, da lixeira, logo, PDF, temporário da nuvem, sobra) e a pasta; o outro cliente fica intacto (CLIENTES-034 a CLIENTES-037)', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    const ctx = await contextFor(seeded.owner);

    // Confirmação aparada (CLIENTES-093): espaços em volta não impedem.
    const result = await deleteClientData(ctx, seeded.client.ulid, {
      confirmacao: '  Padaria Central  ',
    });

    // 7 arquivos em clients/{id} (original, miniatura, preview, sobra, miniatura da lixeira, logo,
    // PDF) + o download da nuvem em tmp/ = 8 que existiam e saíram; 1 pessoa do portal.
    expect(result).toEqual({ name: 'Padaria Central', files: 8, people: 1 });
    for (const [label, relative] of Object.entries(seeded.files)) {
      expect(await exists(relative), label).toBe(false);
    }
    expect(await exists(`clients/${seeded.client.id}`)).toBe(false);
    expect(await exists(seeded.otherFiles.thumb)).toBe(true);
    expect(await exists(seeded.otherFiles.pdf)).toBe(true);

    const db = getDb();
    expect(await db.select().from(clients).where(eq(clients.id, seeded.client.id))).toEqual([]);
    expect(await rowsReferencing('client_id', seeded.client.id)).toEqual({});
    // Filhas sem client_id (versões, comentários, log de publicação, métricas, mídia do post).
    expect(await rowsReferencing('post_id', seeded.post.id)).toEqual({});
    expect(await rowsReferencing('post_id', seeded.deletedPost.id)).toEqual({});

    // O outro cliente: linha, post, mídia e relatório.
    expect(await db.select().from(clients).where(eq(clients.id, seeded.other.id))).toHaveLength(1);
    const otherPosts = await db.select().from(posts).where(eq(posts.clientId, seeded.other.id));
    expect(otherPosts.map((post) => post.caption)).toEqual([seeded.otherCaption]);
    expect(
      await db.select().from(mediaAssets).where(eq(mediaAssets.id, seeded.otherAsset.id)),
    ).toHaveLength(1);
    expect(
      await db.select().from(reports).where(eq(reports.clientId, seeded.other.id)),
    ).toHaveLength(1);
  });

  it('pessoas: a do portal só deste cliente sai de vez (sessões, push, notificações; o e-mail pode ser convidado de novo); quem tem outro cliente e a equipe da agência ficam; notificações de quem fica que apontam para o cliente saem, as outras ficam (CLIENTES-193, CLIENTES-271)', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    const db = getDb();
    await db.insert(notifications).values({
      type: 'ApprovalDecided',
      notifiableType: MorphType.User,
      notifiableId: seeded.gestor.id,
      data: { cliente: 'Outro Cliente Secreto', post_ulid: '01J00000000000000000000000' },
    });
    // Convite de OUTRO cliente que a pessoa exclusiva mandou e um que ela aceitou (AUTH-212):
    // o convite fica, sem apontar para quem saiu.
    const { invitation: sentByHer } = await createInvitation({
      type: UserType.Client,
      role: RoleName.ClientViewer,
      clientId: seeded.other.id,
      invitedBy: seeded.exclusivePortalUser.id,
    });
    const { invitation: acceptedByHer } = await createInvitation({
      type: UserType.Client,
      role: RoleName.ClientViewer,
      clientId: seeded.other.id,
      invitedBy: seeded.owner.id,
      acceptedAt: new Date('2026-11-01T12:00:00Z'),
      acceptedUserId: seeded.exclusivePortalUser.id,
    });
    // Pedidos de redefinição de senha (por e-mail, sem chave estrangeira): o da pessoa que sai
    // (gravado com maiúsculas, como pode vir do Laravel) sai junto; o de quem fica, fica.
    await db.insert(passwordResetTokens).values([
      { email: seeded.exclusivePortalUser.email.toUpperCase(), token: 'hash-da-pessoa-que-sai' },
      { email: seeded.sharedPortalUser.email, token: 'hash-de-quem-fica' },
    ]);

    await eraseClient(seeded.client.id, { causerId: seeded.owner.id });

    const exclusive = seeded.exclusivePortalUser.id;
    expect(
      (await db.select().from(passwordResetTokens)).map((row) => [row.email, row.token]),
    ).toEqual([[seeded.sharedPortalUser.email, 'hash-de-quem-fica']]);
    const keptInvitations = await db
      .select()
      .from(invitations)
      .where(eq(invitations.clientId, seeded.other.id));
    expect(
      keptInvitations
        .map((row) => ({
          id: row.id,
          invitedBy: row.invitedBy,
          acceptedUserId: row.acceptedUserId,
        }))
        .sort((a, b) => a.id - b.id),
    ).toEqual([
      { id: sentByHer.id, invitedBy: null, acceptedUserId: null },
      { id: acceptedByHer.id, invitedBy: seeded.owner.id, acceptedUserId: null },
    ]);
    expect(await db.select().from(users).where(eq(users.id, exclusive))).toEqual([]);
    expect(await db.select().from(sessions).where(eq(sessions.userId, exclusive))).toEqual([]);
    expect(
      await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, exclusive)),
    ).toEqual([]);

    // Ficam: equipe, owner e o visualizador com outro cliente (ainda vinculado a ele).
    for (const user of [seeded.owner, seeded.gestor, seeded.creator, seeded.sharedPortalUser]) {
      expect(await db.select().from(users).where(eq(users.id, user.id)), user.email).toHaveLength(
        1,
      );
    }
    expect(
      await db
        .select()
        .from(clientUser)
        .where(
          and(
            eq(clientUser.userId, seeded.sharedPortalUser.id),
            eq(clientUser.clientId, seeded.other.id),
          ),
        ),
    ).toHaveLength(1);

    // Notificações: só a do gestor que não fala deste cliente.
    const left = await db.select().from(notifications);
    expect(left.map((row) => [row.notifiableId, row.data])).toEqual([
      [
        seeded.gestor.id,
        { cliente: 'Outro Cliente Secreto', post_ulid: '01J00000000000000000000000' },
      ],
    ]);

    // O e-mail volta a ser livre (divergência de AUTH-213: o usuário sai, não fica desativado).
    const again = await createUser({
      role: RoleName.ClientViewer,
      email: seeded.exclusivePortalUser.email,
      clients: [seeded.other],
    });
    expect(again.email).toBe(seeded.exclusivePortalUser.email);
  });

  it('usuário do portal com vínculo a um cliente arquivado fica (o arquivado conta como vínculo: divergência de CLIENTES-194); só o exclusivo sai', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    const db = getDb();
    await db.update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, seeded.other.id));

    const result = await eraseClient(seeded.client.id, { causerId: seeded.owner.id });

    expect(result.people).toBe(1);
    expect(
      await db.select().from(users).where(eq(users.id, seeded.sharedPortalUser.id)),
    ).toHaveLength(1);
    expect(
      await db.select().from(clientUser).where(eq(clientUser.userId, seeded.sharedPortalUser.id)),
    ).toEqual([expect.objectContaining({ clientId: seeded.other.id })]);
    expect(
      await db.select().from(users).where(eq(users.id, seeded.exclusivePortalUser.id)),
    ).toEqual([]);
  });

  it('corrida com um vínculo novo: outra aba liga a pessoa exclusiva a outro cliente e confirma enquanto a exclusão roda; a pessoa fica, com o vínculo novo e as sessões (a exclusão trava os usuários antes de decidir quem é exclusivo)', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    const db = getDb();
    const person = seeded.exclusivePortalUser;
    const linker = await getPool().connect();
    let committed = false;
    try {
      await linker.query('begin');
      await linker.query('insert into client_user (client_id, user_id, role) values ($1, $2, $3)', [
        seeded.other.id,
        person.id,
        RoleName.ClientViewer,
      ]);
      const linkerPid = (await linker.query<{ pid: number }>('select pg_backend_pid() as pid'))
        .rows[0]?.pid;
      const erasing = eraseClient(seeded.client.id, { causerId: seeded.owner.id });
      // Encadeado pelo banco, não pelo relógio: a exclusão parou numa trava (a do vínculo que
      // ainda não foi confirmado) — só então o vínculo é confirmado.
      await vi.waitFor(
        async () => {
          const waiting = await getPool().query<{ n: number }>(
            `select count(*)::int as n from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock' and pid <> $1`,
            [linkerPid],
          );
          expect(waiting.rows[0]?.n ?? 0).toBeGreaterThan(0);
        },
        { timeout: 10_000, interval: 20 },
      );
      await linker.query('commit');
      committed = true;
      const result = await erasing;

      expect(result.people).toBe(0);
      expect(await db.select().from(users).where(eq(users.id, person.id))).toHaveLength(1);
      expect(
        (await db.select().from(clientUser).where(eq(clientUser.userId, person.id))).map(
          (row) => row.clientId,
        ),
      ).toEqual([seeded.other.id]);
      expect(await db.select().from(sessions).where(eq(sessions.userId, person.id))).toHaveLength(
        1,
      );
      const [erase] = await eraseEvents();
      expect(erase?.properties).toMatchObject({ pessoas_removidas: 0 });
    } finally {
      if (!committed) await linker.query('rollback').catch(() => undefined);
      linker.release();
    }
  });

  it('duas exclusões com um usuário do portal em comum (cada uma de um cliente, ao mesmo tempo): no fim ele sai, contado uma vez — nunca fica sem cliente nenhum', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    const db = getDb();
    const outcomes = await Promise.all([
      eraseClient(seeded.client.id, { causerId: seeded.owner.id }),
      eraseClient(seeded.other.id, { causerId: seeded.owner.id }),
    ]);
    // Em qualquer ordem: a exclusiva e a compartilhada saem, cada uma contada uma vez.
    expect(outcomes.reduce((sum, outcome) => sum + outcome.people, 0)).toBe(2);
    for (const user of [seeded.sharedPortalUser, seeded.exclusivePortalUser]) {
      expect(await db.select().from(users).where(eq(users.id, user.id)), user.email).toEqual([]);
    }
    expect(await db.select().from(clients)).toEqual([]);
    expect(await eraseEvents()).toHaveLength(2);
  });

  it('auditoria: saem as linhas do cliente, dos registros dele (post, conta, nuvem) e da pessoa removida; fica um único "erase" com client_id, nome e pessoas_removidas, por quem excluiu; a do outro cliente fica (CLIENTES-038, CLIENTES-301, MIDIA-404)', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    const db = getDb();
    await db.insert(activityLog).values({
      logName: 'Client',
      description: 'updated',
      event: 'updated',
      subjectType: MorphType.Client,
      subjectId: seeded.other.id,
      properties: { attributes: { name: 'Outro Cliente Secreto' } },
    });

    await deleteClientData(await contextFor(seeded.owner), seeded.client.ulid, {
      confirmacao: 'Padaria Central',
    });

    const rows = await db.select().from(activityLog);
    expect(rows.map((row) => row.event).sort()).toEqual(['erase', 'updated']);
    expect(rows.find((row) => row.event === 'updated')?.subjectId).toBe(seeded.other.id);
    const [erase] = await eraseEvents();
    expect(erase).toMatchObject({
      logName: 'Client',
      description: 'Cliente e todos os seus dados excluídos definitivamente (LGPD)',
      subjectType: null,
      subjectId: null,
      causerType: MorphType.User,
      causerId: seeded.owner.id,
    });
    // As propriedades exatas: as do Laravel mais o ULID (que distingue, depois, "já tinha sido
    // excluído" de um endereço que nunca existiu — clientWasErased).
    expect(erase?.properties).toEqual({
      client_id: seeded.client.id,
      client_ulid: seeded.client.ulid,
      nome: 'Padaria Central',
      pessoas_removidas: 1,
    });
  });

  it('pessoa do portal já desativada (soft delete) e exclusiva do cliente: sai de vez junto (sessões e pedido de redefinição), mas não conta em pessoas_removidas nem na mensagem — no Laravel ela nem aparecia (CLIENTES-036, CLIENTES-193, AUTH-283)', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    const db = getDb();
    const disabled = await createUser({
      role: RoleName.ClientViewer,
      clients: [seeded.client],
      deletedAt: new Date('2026-10-01T12:00:00Z'),
    });
    await db
      .insert(passwordResetTokens)
      .values({ email: disabled.email, token: 'hash-da-desativada' });

    const result = await eraseClient(seeded.client.id, { causerId: seeded.owner.id });

    expect(await db.select().from(users).where(eq(users.id, disabled.id))).toEqual([]);
    expect(
      await db
        .select()
        .from(passwordResetTokens)
        .where(eq(passwordResetTokens.email, disabled.email)),
    ).toEqual([]);
    // Conta só a pessoa exclusiva ativa (seedClientWithEverything tem uma).
    expect(result.people).toBe(1);
    expect(clientErasedMessage(result.name, result.files, result.people)).toBe(
      clientErasedMessage(result.name, result.files, 1),
    );
    const [erase] = await eraseEvents();
    expect(erase?.properties).toMatchObject({ pessoas_removidas: 1 });
  });

  it('confirmação: nome diferente (até em maiúsculas), vazio, só espaços, com NUL ou maior que 255 → erro no campo com a mensagem, sem 500 e nada apagado (CLIENTES-093, CLIENTES-094)', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    const ctx = await contextFor(seeded.owner);
    const cases: Array<[string | null, string]> = [
      ['padaria central', LGPD_MESSAGES.confirmMismatch],
      ['Padaria', LGPD_MESSAGES.confirmMismatch],
      ['Padaria\u0000', LGPD_MESSAGES.confirmMismatch],
      ['x'.repeat(300), LGPD_MESSAGES.confirmMismatch],
      ['', LGPD_MESSAGES.confirmRequired],
      ['   ', LGPD_MESSAGES.confirmRequired],
      [null, LGPD_MESSAGES.confirmRequired],
    ];
    for (const [typed, message] of cases) {
      const error = await deleteClientData(ctx, seeded.client.ulid, { confirmacao: typed }).catch(
        (caught: unknown) => caught,
      );
      expect(error, String(typed)).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).fieldErrors.confirmacao, String(typed)).toEqual([message]);
    }
    expect(
      await getDb().select().from(clients).where(eq(clients.id, seeded.client.id)),
    ).toHaveLength(1);
    expect(await exists(seeded.files.original)).toBe(true);
    expect(await eraseEvents()).toEqual([]);

    // Pela Server Action: o erro volta com o valor digitado limpo e cortado (o campo não perde).
    await signIn(seeded.owner.id);
    const form = new FormData();
    form.set('confirmacao', `Padaria\u0000 ${'y'.repeat(400)}`);
    const failure = await deleteClientDataAction(seeded.client.ulid, form);
    expect(failure).toMatchObject({
      ok: false,
      status: 422,
      errors: { confirmacao: [LGPD_MESSAGES.confirmMismatch] },
    });
    const kept = (failure as { values?: { confirmacao?: string } }).values?.confirmacao ?? '';
    expect(kept).not.toContain('\u0000');
    expect(kept.length).toBe(255);
  });

  it('só o owner (delete): admin e gestor → 403 mesmo com o nome certo e antes de olhar a confirmação; criador e portal também (também no cliente arquivado); cliente inexistente → 404 (CLIENTES-127)', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    const admin = await createUser({ role: RoleName.Admin });
    for (const user of [admin, seeded.gestor, seeded.creator, seeded.exclusivePortalUser]) {
      const ctx = await contextFor(user);
      for (const confirmacao of ['Padaria Central', 'nome errado', '']) {
        await expect(
          deleteClientData(ctx, seeded.client.ulid, { confirmacao }),
          `${user.email} ${confirmacao}`,
        ).rejects.toBeInstanceOf(ForbiddenError);
      }
    }
    expect(
      await getDb().select().from(clients).where(eq(clients.id, seeded.client.id)),
    ).toHaveLength(1);

    const owner = await contextFor(seeded.owner);
    await expect(
      deleteClientData(owner, '01HZZZZZZZZZZZZZZZZZZZZZZZ', { confirmacao: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      deleteClientData(owner, 'nao-e-ulid\u0000', { confirmacao: 'x' }),
    ).rejects.toBeInstanceOf(NotFoundError);
    // Arquivado: a policy continua valendo (só o owner).
    await getDb()
      .update(clients)
      .set({ deletedAt: new Date() })
      .where(eq(clients.id, seeded.client.id));
    for (const user of [admin, seeded.gestor]) {
      await expect(
        deleteClientData(await contextFor(user), seeded.client.ulid, {
          confirmacao: 'Padaria Central',
        }),
      ).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect(await exists(seeded.files.original)).toBe(true);
    expect(await eraseEvents()).toEqual([]);
  });

  it('cliente arquivado entre a abertura da página e o envio (aba velha, outra pessoa): a Server Action exclui de vez (linhas, pessoa exclusiva e arquivos saem) e volta com a mensagem de excluído — nunca "já tinha sido excluído" sem apagar nada; endereço que nunca existiu → "não encontrado" no formulário, sem dizer que excluiu (CLIENTES-034, CLIENTES-095)', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    const db = getDb();
    await db.update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, seeded.client.id));
    await signIn(seeded.owner.id);
    const form = new FormData();
    form.set('confirmacao', 'Padaria Central');

    const outcome = await excluirCliente(seeded.client.ulid, null, form).catch((e: unknown) => e);
    const target = redirectTarget(outcome) ?? '';
    expect(target).not.toContain('cliente-ja-excluido');
    const match = /^\/painel\/clientes\?retorno=([^&]+)$/.exec(target);
    expect(match, target).not.toBeNull();
    const flash = await takeFlash(seeded.owner.id, decodeURIComponent(match?.[1] ?? ''));
    expect(flash?.message).toBe(clientErasedMessage('Padaria Central', 8, 1));
    expect(await db.select().from(clients).where(eq(clients.id, seeded.client.id))).toEqual([]);
    expect(await db.select().from(posts).where(eq(posts.clientId, seeded.client.id))).toEqual([]);
    expect(
      await db.select().from(users).where(eq(users.id, seeded.exclusivePortalUser.id)),
    ).toEqual([]);
    for (const relative of Object.values(seeded.files)) {
      expect(await exists(relative), relative).toBe(false);
    }
    const [erase] = await eraseEvents();
    expect(erase?.properties).toMatchObject({
      client_id: seeded.client.id,
      client_ulid: seeded.client.ulid,
    });

    // De novo (aba velha): agora sim, "já tinha sido excluído" — há o registro da exclusão.
    const again = await excluirCliente(seeded.client.ulid, null, form).catch((e: unknown) => e);
    expect(redirectTarget(again)).toBe(withPanelNotice(CLIENT_ROUTES.list, 'cliente-ja-excluido'));

    // Um endereço que nunca existiu (ou malformado, com NUL) não ganha a garantia de exclusão.
    for (const ulid of ['01HZZZZZZZZZZZZZZZZZZZZZZZ', 'nao-e-ulid\u0000']) {
      const missing = await deleteClientDataAction(ulid, form);
      expect(missing, ulid).toMatchObject({
        ok: false,
        status: 404,
        message: expect.stringContaining('Não encontramos este cliente'),
      });
      expect(JSON.stringify(missing)).not.toContain('cliente-ja-excluido');
    }
    expect(await eraseEvents()).toHaveLength(1);
  });

  it('Server Action: volta para /painel/clientes com a mensagem do Laravel (aviso de leitura única); de novo (clique duplo, outra aba): volta para a lista com "já tinha sido excluído" (CLIENTES-095)', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    await signIn(seeded.owner.id);
    const form = new FormData();
    form.set('confirmacao', 'Padaria Central');

    const first = await excluirCliente(seeded.client.ulid, null, form).catch((e: unknown) => e);
    const target = redirectTarget(first) ?? '';
    const match = /^\/painel\/clientes\?retorno=([^&]+)$/.exec(target);
    expect(match, target).not.toBeNull();
    const flash = await takeFlash(seeded.owner.id, decodeURIComponent(match?.[1] ?? ''));
    expect(flash).toMatchObject({
      tone: 'success',
      message: clientErasedMessage('Padaria Central', 8, 1),
    });
    expect(flash?.message).toBe(
      'Cliente "Padaria Central" excluído definitivamente: 8 arquivo(s) e 1 usuário(s) do portal removidos. Isto não pode ser desfeito.',
    );

    const second = await excluirCliente(seeded.client.ulid, null, form).catch((e: unknown) => e);
    expect(redirectTarget(second)).toBe(withPanelNotice(CLIENT_ROUTES.list, 'cliente-ja-excluido'));
    expect(await eraseEvents()).toHaveLength(1);
  });

  it('duas exclusões ao mesmo tempo (duas abas, duas pessoas): uma exclui, a outra recebe "não encontrado"; um único erase', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    const secondOwner = await createUser({ role: RoleName.Owner });
    const outcomes = await Promise.allSettled([
      deleteClientData(await contextFor(seeded.owner), seeded.client.ulid, {
        confirmacao: 'Padaria Central',
      }),
      deleteClientData(await contextFor(secondOwner), seeded.client.ulid, {
        confirmacao: 'Padaria Central',
      }),
    ]);
    const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
    const rejected = outcomes.filter((outcome) => outcome.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(NotFoundError);
    expect(await eraseEvents()).toHaveLength(1);
    expect(await getDb().select().from(clients).where(eq(clients.id, seeded.client.id))).toEqual(
      [],
    );
  });

  it('o banco recusa no meio: nada sai (nem linha, nem pessoa, nem arquivo, nem auditoria); depois, tentar de novo exclui', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    const pool = getPool();
    await pool.query(`create or replace function zz_recusa_exclusao() returns trigger language plpgsql as $$
      begin raise exception 'exclusão recusada no teste'; end; $$`);
    await pool.query(
      'create trigger zz_recusa_exclusao before delete on clients for each row execute function zz_recusa_exclusao()',
    );
    const db = getDb();
    const auditBefore = (await db.select().from(activityLog)).length;
    try {
      await expect(eraseClient(seeded.client.id, { causerId: seeded.owner.id })).rejects.toThrow();
      expect(await db.select().from(clients).where(eq(clients.id, seeded.client.id))).toHaveLength(
        1,
      );
      expect(
        await db.select().from(users).where(eq(users.id, seeded.exclusivePortalUser.id)),
      ).toHaveLength(1);
      expect((await db.select().from(notifications)).length).toBe(3);
      expect((await db.select().from(activityLog)).length).toBe(auditBefore);
      for (const relative of Object.values(seeded.files)) {
        expect(await exists(relative), relative).toBe(true);
      }
    } finally {
      await pool.query('drop trigger if exists zz_recusa_exclusao on clients');
      await pool.query('drop function if exists zz_recusa_exclusao()');
    }
    const result = await eraseClient(seeded.client.id, { causerId: seeded.owner.id });
    expect(result).toEqual({ name: 'Padaria Central', files: 8, people: 1 });
    expect(await eraseEvents()).toHaveLength(1);
  });

  it('arquivo que não sai depois do commit fica para a limpeza de hora em hora: a pasta clients/{id} sem cliente sai depois de 1 h sem mudança (também a do cliente mais novo); a do arquivado e a de um id que nunca existiu ficam', async () => {
    const seeded = await seedClientWithEverything(storage.root());
    // O cliente mais novo (maior id) é o que sai: a varredura usa a sequência, não o maior id.
    const newest = await createClient({ name: 'Cliente Mais Novo' });
    await mkdir(path.join(storage.root(), `clients/${newest.id}/derivados`), { recursive: true });
    await writeFile(path.join(storage.root(), `clients/${newest.id}/derivados/x.webp`), 'X');
    await getDb()
      .update(clients)
      .set({ deletedAt: new Date() })
      .where(eq(clients.id, seeded.other.id));
    await mkdir(path.join(storage.root(), 'clients/999999'), { recursive: true });
    await writeFile(path.join(storage.root(), 'clients/999999/nao-mexer.txt'), 'importado');

    const removeTree = vi
      .spyOn(localStorage, 'removeTree')
      .mockRejectedValueOnce(Object.assign(new Error('permissão negada'), { code: 'EACCES' }))
      .mockRejectedValueOnce(Object.assign(new Error('permissão negada'), { code: 'EACCES' }));
    const first = await eraseClient(seeded.client.id, { causerId: null });
    const second = await eraseClient(newest.id, { causerId: null });
    // Só o temporário da nuvem (fora da pasta) saiu; a pasta ficou.
    expect(first.files).toBe(1);
    expect(second.files).toBe(0);
    expect(await filesUnder(`clients/${seeded.client.id}`)).toBe(7);
    removeTree.mockRestore();

    // Ainda dentro da hora de carência: nada sai.
    expect(await sweepOrphanClientFolders({ now: new Date() })).toBe(0);
    // Na limpeza de hora em hora, 2 h depois: saem as duas pastas sem cliente.
    const outcome = await cleanupTemporaryMedia(new Date(Date.now() + 2 * HOUR), logger);
    expect(outcome.orphanFolders).toBe(2);
    expect(await exists(`clients/${seeded.client.id}`)).toBe(false);
    expect(await exists(`clients/${newest.id}`)).toBe(false);
    // Arquivado (soft delete) e id que a sequência nunca entregou ficam.
    expect(await exists(seeded.otherFiles.thumb)).toBe(true);
    expect(await exists('clients/999999/nao-mexer.txt')).toBe(true);
    // Idempotente.
    expect(await sweepOrphanClientFolders({ now: new Date(Date.now() + 3 * HOUR) })).toBe(0);
  });

  it('corrida com a miniatura: o cliente sai enquanto o worker grava os derivados; o job vê a mídia sumida e apaga o que gravou; a pasta vazia que sobra a limpeza leva', async () => {
    const client = await createClient({ name: 'Cliente da Corrida' });
    const original = `clients/${client.id}/midia/original.jpg`;
    await mkdir(path.dirname(path.join(storage.root(), original)), { recursive: true });
    await writeFile(path.join(storage.root(), original), await jpeg(640, 800));
    const asset = await createMediaAsset({
      clientId: client.id,
      localPath: original,
      processingStatus: MediaProcessingStatus.Pending,
    });

    const realWrite = localStorage.write.bind(localStorage);
    let erased = false;
    vi.spyOn(localStorage, 'write').mockImplementation(async (relative, content) => {
      if (!erased) {
        erased = true;
        // A exclusão inteira (commit e arquivos) acontece entre o render e a gravação.
        await eraseClient(client.id, { causerId: null });
      }
      return realWrite(relative, content);
    });

    expect(await generateMediaDerivatives(asset.id)).toBe('skipped');
    expect(erased).toBe(true);
    expect(await filesUnder(`clients/${client.id}`)).toBe(0);
    expect(await getDb().select().from(mediaAssets).where(eq(mediaAssets.id, asset.id))).toEqual(
      [],
    );
    expect(await sweepOrphanClientFolders({ now: new Date(Date.now() + 2 * HOUR) })).toBe(1);
    expect(await exists(`clients/${client.id}`)).toBe(false);
  });

  it('corrida com o PDF mensal: o cliente sai enquanto o Chromium imprime; a gravação vê o pedido sumido, apaga o PDF e não cria relatório', async () => {
    const client = await createClient({ name: 'Cliente do PDF' });
    await createSocialAccount({ clientId: client.id });
    const month = '2026-11';
    const request = await withTransaction(async (tx) => {
      await lockReportMonth(tx, client.id, month);
      return (
        await openReportRequest(tx, {
          clientId: client.id,
          month,
          requestedBy: null,
          send: true,
          now: new Date(),
        })
      ).request;
    });
    const renderer: PdfRenderer = {
      async render() {
        await eraseClient(client.id, { causerId: null });
        return { pdf: Buffer.from(`%PDF-1.4\n${'x'.repeat(2000)}\n%%EOF`), blockedRequests: [] };
      },
    };
    const outcome = await runGenerateMonthlyReport(
      { clientId: client.id, month, send: true, requestId: request.id, generatedBy: null },
      { logger, renderer },
    );
    expect(['superseded', 'client_unavailable']).toContain(outcome);
    expect(await getDb().select().from(reports).where(eq(reports.clientId, client.id))).toEqual([]);
    expect(await filesUnder(`clients/${client.id}`)).toBe(0);
  });

  it('corrida com o envio do dia 1: o cliente do meio é excluído de vez enquanto o laço enfileira o anterior; ele é só pulado (uma linha no resultado), sem pedido recriado e sem deixar o job falho; os outros entram na fila', async () => {
    const make = async (name: string) => {
      const client = await createClient({ name, timezone: 'America/Sao_Paulo' });
      await createSocialAccount({ clientId: client.id });
      return client;
    };
    const first = await make('Cliente A');
    const middle = await make('Cliente B');
    const last = await make('Cliente C');
    const queue = getQueue(QueueName.Reports);
    await queue.obliterate({ force: true });
    const original = queue.addBulk.bind(queue);
    let calls = 0;
    // Encadeado na chamada (sem depender de relógio): ao enfileirar o primeiro, a exclusão do
    // cliente do meio roda inteira.
    vi.spyOn(queue, 'addBulk').mockImplementation(async (list) => {
      calls += 1;
      if (calls === 1) {
        await eraseClient(middle.id, { causerId: null });
      }
      return original(list);
    });
    const log = captureLogger();
    const result = await dispatchMonthlyReports({
      now: new Date('2026-10-01T09:00:00.000Z'),
      logger: log.logger,
    });
    expect(result.queued).toBe(2);
    expect(result.skipped).toBe(1);
    // A linha do pulado não leva o nome (vai para o log e para o resultado do job; revisão E6,
    // rodada 1, LGPD-ROTINA-EM-VOO).
    expect(result.lines).toContain(
      `Cliente de id ${middle.id}: excluído ou arquivado durante o envio; nada a enviar.`,
    );
    expect(result.lines.join('\n')).not.toContain('Cliente B');
    const jobs = await queue.getJobs(['waiting', 'prioritized', 'delayed']);
    expect(jobs.map((job) => (job.data as { clientId: number }).clientId).sort()).toEqual(
      [first.id, last.id].sort(),
    );
    expect(
      await getPool().query('select 1 from report_requests where client_id = $1', [middle.id]),
    ).toMatchObject({ rowCount: 0 });
    expect(log.withMessage('Relatório mensal: cliente ficou de fora do envio')).toEqual([]);
    await queue.obliterate({ force: true });
  });

  it('e-mails do cliente excluído saem do Redis junto (falhos e ainda na fila: o que cita o post, o anexo ou a pessoa removida); "Tentar de novo" num deles diz que o job já saiu da lista e nada é reenviado; os de outro cliente ficam (revisão E3)', async () => {
    await obliterateQueues(QUEUE_NAMES);
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor, email: 'gestora@agencia.test' });
    const erased = await createClient({ name: 'Cliente Que Sai' });
    const kept = await createClient({ name: 'Cliente Que Fica' });
    const person = await createUser({
      role: RoleName.ClientAdmin,
      email: 'pessoa.do.portal@cliente.test',
      clients: [erased],
    });
    const erasedPost = await createPost({ clientId: erased.id });
    const keptPost = await createPost({ clientId: kept.id });
    const appUrl = 'http://localhost:3000';
    const [aboutPost, aboutReport, aboutKept] = await createFailedJobs([
      {
        name: JobName.SendMail,
        payload: {
          template: 'post-publish-failed',
          to: [gestor.email],
          data: {
            clientName: erased.name,
            account: '@loja',
            scheduledAt: null,
            timezone: 'America/Sao_Paulo',
            stageLabel: 'Criação do container',
            reason: 'SMTP fora',
            postUrl: `${appUrl}/painel/posts/${erasedPost.ulid}`,
          },
        },
        message: 'SMTP fora do ar',
      },
      {
        name: JobName.SendMail,
        payload: {
          template: 'monthly-report-ready',
          to: [person.email],
          data: {
            periodLabel: 'Novembro/2026',
            clientName: erased.name,
            reportsUrl: `${appUrl}/portal/relatorios`,
            attachment: {
              storagePath: `clients/${erased.id}/relatorios/2026-11-abcdefabcdef.pdf`,
              filename: 'relatorio.pdf',
            },
          },
        },
        message: 'SMTP fora do ar',
      },
      {
        name: JobName.SendMail,
        payload: {
          template: 'post-published',
          to: [gestor.email],
          data: {
            clientName: kept.name,
            account: '@outra',
            scheduledAt: null,
            timezone: 'America/Sao_Paulo',
            permalink: null,
            postUrl: `${appUrl}/painel/posts/${keptPost.ulid}`,
          },
        },
        message: 'SMTP fora do ar',
      },
    ]);
    // Um ainda na fila (atrasado) sobre o cliente que sai, e um sobre o que fica.
    const mail = getQueue(QueueName.Mail);
    const pending = await mail.add(
      JobName.SendMail,
      {
        template: 'approval-decided',
        to: [gestor.email],
        data: { clientUrl: `${appUrl}/painel/clientes/${erased.ulid}` },
      },
      { delay: HOUR },
    );
    const pendingKept = await mail.add(
      JobName.SendMail,
      {
        template: 'approval-decided',
        to: [gestor.email],
        data: { clientUrl: `${appUrl}/painel/clientes/${kept.ulid}` },
      },
      { delay: HOUR },
    );

    await eraseClient(erased.id, { causerId: owner.id });

    const failedIds = (await mail.getFailed()).map((job) => job.id).sort();
    expect(failedIds).toEqual([aboutKept?.id]);
    expect(await mail.getJob(String(aboutPost?.id))).toBeUndefined();
    expect(await mail.getJob(String(aboutReport?.id))).toBeUndefined();
    expect(await mail.getJob(String(pending.id))).toBeUndefined();
    expect(await mail.getJob(String(pendingKept.id))).toBeDefined();

    const ctx = await contextFor(owner);
    for (const job of [aboutPost, aboutReport]) {
      await expect(
        retryFailedJob(ctx, { ref: `${QueueName.Mail}:${job?.id}` }),
      ).rejects.toBeInstanceOf(FailedJobGoneError);
    }
    // O do outro cliente continua na lista, para "Tentar de novo".
    const keptRetry = await retryFailedJob(ctx, { ref: `${QueueName.Mail}:${aboutKept?.id}` });
    expect(keptRetry.message).toContain('devolvido à fila mail');
  });

  it('e-mails do cliente excluído sem ULID nos dados (pedido e prazo de aprovação a quem também aprova outro cliente, convite a quem ainda não tem conta) saem da fila pelo marcador do cliente; os do outro cliente ficam (revisão E3, LGPD-EMAIL-FALHO-REENVIADO)', async () => {
    await obliterateQueues(QUEUE_NAMES);
    const owner = await createUser({ role: RoleName.Owner });
    const ownerCtx = await contextFor(owner);
    const s = await approvalScenario({ client: { name: 'Cliente Que Sai' } });
    const kept = await createClient({ name: 'Cliente Que Fica' });
    // O aprovador também aprova o outro cliente: não sai com a exclusão (o e-mail dele não marca).
    const approver = s.approver as NonNullable<typeof s.approver>;
    await attachUserToClient(approver, kept, { role: RoleName.ClientAdmin });
    const now = new Date();

    // "Aprovação pendente" (só o link com o token, o nome do cliente e a legenda).
    const submitted = await readyPost(s.client.id, s.account.id, { caption: 'Legenda que sai' });
    await submitPostForApproval(s.ctx.gestor, { postUlid: submitted.ulid }, now);
    // "Faltam poucas horas" de outro post do mesmo cliente.
    const due = await readyPost(s.client.id, s.account.id, { state: 'awaitingClient' });
    await createApproval({ post: due, dueAt: new Date(now.getTime() + 2 * HOUR) });
    expect(await remindPendingApprovals({ now })).toMatchObject({ reminded: 1 });
    // Convites a quem ainda não tem conta: um deste cliente e um do outro.
    await inviteUser(ownerCtx, {
      name: 'Convidada Que Sai',
      email: 'convidada.sai@cliente.test',
      role: RoleName.ClientViewer,
      clientUlid: s.client.ulid,
    });
    await inviteUser(ownerCtx, {
      name: 'Convidada Que Fica',
      email: 'convidada.fica@cliente.test',
      role: RoleName.ClientViewer,
      clientUlid: kept.ulid,
    });

    const mail = getQueue(QueueName.Mail);
    const queued = async () =>
      (await mail.getJobs(['waiting', 'delayed', 'prioritized', 'failed'], 0, -1))
        .filter((job) => job !== undefined)
        .map((job) => `${job.data.template} → ${job.data.to.join(',')}`)
        .sort();
    expect(await queued()).toEqual([
      `approval-deadline → ${approver.email}`,
      `approval-requested → ${approver.email}`,
      'user-invited → convidada.fica@cliente.test',
      'user-invited → convidada.sai@cliente.test',
    ]);

    await eraseClient(s.client.id, { causerId: owner.id });

    expect(await queued()).toEqual(['user-invited → convidada.fica@cliente.test']);
  });

  it('avisos no aparelho do cliente excluído saem do Redis junto (falho e ainda esperando: pelo post no caminho e na tag, pelo marcador do cliente, pela pessoa removida), e também o pedido de senha da pessoa removida e o evento do Instagram da conta dele; "Tentar de novo" num deles diz que o job já saiu da lista; os do outro cliente ficam (revisão E4, LGPD-PUSH-FALHO-REENVIADO)', async () => {
    await obliterateQueues(QUEUE_NAMES);
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor, email: 'gestora@agencia.test' });
    const erased = await createClient({ name: 'Cliente Que Sai' });
    const kept = await createClient({ name: 'Cliente Que Fica' });
    const person = await createUser({
      role: RoleName.ClientAdmin,
      email: 'pessoa.do.portal@cliente.test',
      clients: [erased],
    });
    const erasedPost = await createPost({ clientId: erased.id, caption: 'Legenda que sai' });
    const keptPost = await createPost({ clientId: kept.id, caption: 'Legenda que fica' });
    const erasedAccount = await createSocialAccount({ clientId: erased.id });
    const keptAccount = await createSocialAccount({ clientId: kept.id });
    const failedPush = (post: { ulid: string }, client: { ulid: string; name: string }) => ({
      userId: gestor.id,
      title: `Post não publicado — ${client.name}`,
      body: 'Legenda: abra o post para ver o motivo e reagendar.',
      url: `/painel/posts/${post.ulid}`,
      tag: `falha-${post.ulid}-v1`,
      clientUlid: client.ulid,
    });
    const webhook = (externalId: string) => ({
      payload: {
        object: 'instagram',
        entry: [
          {
            id: externalId,
            time: 1_765_000_000,
            changes: [{ field: 'comments', value: { text: 'comentário de terceiro' } }],
          },
        ],
      },
    });
    const [pushErased, pushKept, resetErased, resetKept, eventErased, eventKept] =
      await createFailedJobs([
        {
          name: JobName.SendPush,
          payload: failedPush(erasedPost, erased),
          message: 'Serviço de push fora',
        },
        { name: JobName.SendPush, payload: failedPush(keptPost, kept) },
        { name: JobName.RequestPasswordReset, payload: { email: person.email } },
        { name: JobName.RequestPasswordReset, payload: { email: gestor.email } },
        { name: JobName.ProcessInstagramWebhook, payload: webhook(erasedAccount.externalId) },
        { name: JobName.ProcessInstagramWebhook, payload: webhook(keptAccount.externalId) },
      ]);
    // Ainda esperando (worker parado ou atrasado): um de antes do marcador (só o post no caminho e
    // na tag), um só com o marcador, um só da pessoa removida e um do outro cliente.
    const push = getQueue(QueueName.Push);
    const byPost = await push.add(
      JobName.SendPush,
      {
        userId: person.id,
        title: 'Aprovação pendente — Cliente Que Sai',
        body: 'Um post espera o seu aval: Legenda que sai',
        url: `/portal/aprovacoes?post=${erasedPost.ulid}#post-${erasedPost.ulid}`,
        tag: `aprovacao-${erasedPost.ulid}-v1`,
      },
      { delay: HOUR },
    );
    const byMarker = await push.add(JobName.SendPush, {
      userId: gestor.id,
      title: 'Cliente Que Sai',
      body: '',
      url: '/painel',
      tag: 'so-o-marcador',
      clientUlid: erased.ulid,
    });
    const byPerson = await push.add(JobName.SendPush, {
      userId: person.id,
      title: 'Aviso',
      body: '',
      url: '/portal',
      tag: 'so-a-pessoa',
    });
    const pendingKept = await push.add(JobName.SendPush, {
      ...failedPush(keptPost, kept),
      tag: `decisao-${keptPost.ulid}-v1`,
    });

    await eraseClient(erased.id, { causerId: owner.id });

    expect((await push.getFailed()).map((job) => job.id)).toEqual([pushKept?.id]);
    for (const job of [byPost, byMarker, byPerson]) {
      expect(await push.getJob(String(job.id))).toBeUndefined();
    }
    expect(await push.getJob(String(pendingKept.id))).toBeDefined();
    expect((await getQueue(QueueName.Mail).getFailed()).map((job) => job.id)).toEqual([
      resetKept?.id,
    ]);
    expect((await getQueue(QueueName.Default).getFailed()).map((job) => job.id)).toEqual([
      eventKept?.id,
    ]);

    const ctx = await contextFor(owner);
    for (const [queue, job] of [
      [QueueName.Push, pushErased],
      [QueueName.Mail, resetErased],
      [QueueName.Default, eventErased],
    ] as const) {
      await expect(retryFailedJob(ctx, { ref: `${queue}:${job?.id}` })).rejects.toBeInstanceOf(
        FailedJobGoneError,
      );
    }
    // O do outro cliente continua na lista, para "Tentar de novo".
    const keptRetry = await retryFailedJob(ctx, { ref: `${QueueName.Push}:${pushKept?.id}` });
    expect(keptRetry.message).toContain('devolvido à fila push');
  });

  it('jobs concluídos do cliente excluído (o aviso no aparelho e o e-mail, que o histórico guarda até 24 h com o nome e a legenda; o evento do Instagram entra por defesa, para um job concluído com outras opções — o do webhook sai do Redis ao terminar) saem do Redis junto; os do outro cliente ficam (revisão E5, LGPD-RESTO-NA-FILA)', async () => {
    await obliterateQueues(QUEUE_NAMES);
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor, email: 'gestora@agencia.test' });
    const erased = await createClient({ name: 'Cliente Sonda Sai' });
    const kept = await createClient({ name: 'Cliente Que Fica' });
    const erasedPost = await createPost({ clientId: erased.id });
    const keptPost = await createPost({ clientId: kept.id });
    const erasedAccount = await createSocialAccount({ clientId: erased.id });
    const keptAccount = await createSocialAccount({ clientId: kept.id });
    const push = (post: { ulid: string }, client: { ulid: string; name: string }) => ({
      userId: gestor.id,
      title: `Post não publicado — ${client.name}`,
      body: `Legenda sonda privada de ${client.name}: abra o post`,
      url: `/painel/posts/${post.ulid}`,
      tag: `falha-${post.ulid}-v1`,
      clientUlid: client.ulid,
    });
    const mail = (post: { ulid: string }, client: { ulid: string; name: string }) => ({
      template: 'post-published',
      to: [gestor.email],
      data: {
        clientName: client.name,
        account: '@loja',
        scheduledAt: null,
        timezone: 'America/Sao_Paulo',
        permalink: null,
        postUrl: `http://localhost:3000/painel/posts/${post.ulid}`,
      },
      clientUlid: client.ulid,
    });
    const webhook = (externalId: string, client: { name: string }) => ({
      payload: {
        object: 'instagram',
        entry: [
          {
            id: externalId,
            time: 1_765_000_000,
            changes: [{ field: 'comments', value: { text: `comentário sobre ${client.name}` } }],
          },
        ],
      },
    });
    const [pushErased, pushKept, mailErased, mailKept, eventErased, eventKept] =
      await createCompletedJobs([
        { name: JobName.SendPush, payload: push(erasedPost, erased) },
        { name: JobName.SendPush, payload: push(keptPost, kept) },
        { name: JobName.SendMail, payload: mail(erasedPost, erased) },
        { name: JobName.SendMail, payload: mail(keptPost, kept) },
        {
          name: JobName.ProcessInstagramWebhook,
          payload: webhook(erasedAccount.externalId, erased),
        },
        { name: JobName.ProcessInstagramWebhook, payload: webhook(keptAccount.externalId, kept) },
      ]);
    // Concluídos, os jobs continuam no Redis com o payload (o histórico padrão guarda 24 h). O
    // evento do Instagram que chega pelo webhook é enfileirado com `removeOnComplete: true` e não
    // fica concluído; o daqui (opções padrão) cobre um job concluído com outras opções.
    const completedIds = async (queue: QueueName) =>
      (await getQueue(queue).getCompleted(0, -1)).map((job) => job.id).sort();
    expect(await completedIds(QueueName.Push)).toEqual([pushErased?.id, pushKept?.id].sort());
    expect(await redisText()).toContain('Cliente Sonda Sai');

    await eraseClient(erased.id, { causerId: owner.id });

    expect(await completedIds(QueueName.Push)).toEqual([pushKept?.id]);
    expect(await completedIds(QueueName.Mail)).toEqual([mailKept?.id]);
    expect(await completedIds(QueueName.Default)).toEqual([eventKept?.id]);
    for (const [queue, job] of [
      [QueueName.Push, pushErased],
      [QueueName.Mail, mailErased],
      [QueueName.Default, eventErased],
    ] as const) {
      expect(await getQueue(queue).getJob(String(job?.id))).toBeUndefined();
    }
    // Nada do cliente excluído sobra em chave nenhuma do Redis; o do outro cliente continua.
    const text = await redisText();
    expect(text).not.toContain('Cliente Sonda Sai');
    expect(text).not.toContain(erasedPost.ulid);
    expect(text).toContain('Cliente Que Fica');
  });

  it('o registro de eventos das filas limpas (mail, push e default) é esvaziado na exclusão: a resposta do SMTP com o endereço recusado e o motivo das outras falhas não ficam em chave nenhuma do Redis; o job falho do outro cliente fica (revisão E6, LGPD-RESTO-STREAM-EVENTOS)', async () => {
    await obliterateQueues(QUEUE_NAMES);
    const owner = await createUser({ role: RoleName.Owner });
    const erased = await createClient({ name: 'Cliente Sonda Sai' });
    const kept = await createClient({ name: 'Cliente Que Fica' });
    const erasedPost = await createPost({ clientId: erased.id });
    const erasedAccount = await createSocialAccount({ clientId: erased.id });
    const removed = 'pessoa.removida@cliente-sonda.test';
    const other = 'outra.pessoa@cliente-fica.test';
    const rejected = (address: string) =>
      `Can't send mail - all recipients were rejected: 550 5.1.1 <${address}>: Recipient address rejected`;
    const mail = (client: { ulid: string; name: string }, to: string) => ({
      template: 'post-published',
      to: [to],
      data: {
        clientName: client.name,
        account: '@loja',
        scheduledAt: null,
        timezone: 'America/Sao_Paulo',
        permalink: null,
        postUrl: 'http://localhost:3000/painel',
      },
      clientUlid: client.ulid,
    });
    // Um de cada vez: o worker do helper escolhe a mensagem da falha pelo nome do job.
    const [mailErased] = await createFailedJobs([
      { name: JobName.SendMail, payload: mail(erased, removed), message: rejected(removed) },
    ]);
    const [mailKept] = await createFailedJobs([
      { name: JobName.SendMail, payload: mail(kept, other), message: rejected(other) },
    ]);
    await createFailedJobs([
      {
        name: JobName.SendPush,
        payload: {
          userId: owner.id,
          title: `Post não publicado — ${erased.name}`,
          body: 'Legenda sonda privada',
          url: `/painel/posts/${erasedPost.ulid}`,
          tag: `falha-${erasedPost.ulid}-v1`,
          clientUlid: erased.ulid,
        },
        message: `Aviso recusado: Post não publicado — ${erased.name}`,
      },
      {
        name: JobName.ProcessInstagramWebhook,
        payload: {
          payload: {
            object: 'instagram',
            entry: [{ id: erasedAccount.externalId, time: 1_765_000_000, changes: [] }],
          },
        },
        message: `Comentário de @quem.comentou sobre ${erased.name} não registrado`,
      },
    ]);
    const redis = getRedis();
    await whenRedisReady(redis);
    const events = async (queue: QueueName) =>
      JSON.stringify(await redis.xrange(getQueue(queue).keys.events, '-', '+'));
    // A sonda: o motivo da falha (com o endereço) fica no stream de eventos da fila mail.
    expect(await events(QueueName.Mail)).toContain(removed);
    expect(await events(QueueName.Push)).toContain('Cliente Sonda Sai');
    expect(await events(QueueName.Default)).toContain('Cliente Sonda Sai');

    await eraseClient(erased.id, { causerId: owner.id });

    expect(await getQueue(QueueName.Mail).getJob(String(mailErased?.id))).toBeUndefined();
    expect((await getQueue(QueueName.Mail).getFailed(0, -1)).map((job) => job.id)).toEqual([
      mailKept?.id,
    ]);
    // Nada do cliente excluído — nem o endereço recusado — sobra em chave nenhuma do Redis.
    const text = await redisText();
    expect(text).not.toContain(removed);
    expect(text).not.toContain('Cliente Sonda Sai');
    expect(text).not.toContain('@quem.comentou');
    expect(text).toContain(other);
    // Os streams saíram inteiros (DEL da chave: o corte aproximado do BullMQ deixaria entradas).
    for (const queue of [QueueName.Mail, QueueName.Push, QueueName.Default]) {
      expect(await redis.exists(getQueue(queue).keys.events)).toBe(0);
    }
  });

  it('depois do corte do registro de eventos na exclusão, o worker continua processando e o BullMQ recria o stream: o job seguinte termina e o evento "completed" dele está no registro da fila (revisão E6, LGPD-RESTO-STREAM-EVENTOS)', async () => {
    await obliterateQueues(QUEUE_NAMES);
    const owner = await createUser({ role: RoleName.Owner });
    const erased = await createClient({ name: 'Cliente Sonda Sai' });
    const kept = await createClient({ name: 'Cliente Que Fica' });
    const published = (client: { ulid: string; name: string }) => ({
      template: 'post-published',
      to: ['gestora@agencia.test'],
      data: {
        clientName: client.name,
        account: '@loja',
        scheduledAt: null,
        timezone: 'America/Sao_Paulo',
        permalink: null,
        postUrl: 'http://localhost:3000/painel',
      },
      clientUlid: client.ulid,
    });
    handle = await startWorker({
      processors,
      schedulers: [],
      queues: [QueueName.Mail, QueueName.Default],
    });
    const redis = getRedis();
    await whenRedisReady(redis);
    const completedEvents = async (queue: QueueName) =>
      (await redis.xrange(getQueue(queue).keys.events, '-', '+'))
        .map(([, fields]) => Object.fromEntries(chunk(fields)))
        .filter((event) => event.event === 'completed')
        .map((event) => event.jobId);
    const waitCompleted = async (queue: QueueName, jobId: string) => {
      await vi.waitFor(
        async () => {
          expect(await getQueue(queue).getJobState(jobId)).toBe('completed');
        },
        { timeout: 10_000, interval: 50 },
      );
    };
    const before = await enqueue(JobName.SendMail, published(erased));
    await waitCompleted(QueueName.Mail, String(before.id));
    expect(await completedEvents(QueueName.Mail)).toContain(before.id);

    await eraseClient(erased.id, { causerId: owner.id });
    expect(await redis.exists(getQueue(QueueName.Mail).keys.events)).toBe(0);
    expect(await redis.exists(getQueue(QueueName.Default).keys.events)).toBe(0);

    // O mesmo worker (de pé durante a exclusão) segue: o próximo e-mail sai e o evento volta.
    const after = await enqueue(JobName.SendMail, published(kept));
    const reminder = await enqueue(JobName.RemindPendingApprovals, { hours: 24 });
    await waitCompleted(QueueName.Mail, String(after.id));
    await waitCompleted(QueueName.Default, String(reminder.id));
    expect(await completedEvents(QueueName.Mail)).toEqual([after.id]);
    expect(await completedEvents(QueueName.Default)).toEqual([reminder.id]);
    expect(sentMail().map((message) => message.subject)).toContain(
      'Post publicado — Cliente Que Fica',
    );
  });

  it('o histórico das rotinas que guardam no resultado o nome do cliente, o @ da conta ou o e-mail da conta da nuvem (refresh-social-tokens, refresh-cloud-tokens e send-monthly-reports, concluídos na fila default) sai do Redis na exclusão; os outros concluídos, os falhos e o próximo disparo agendado ficam (revisão E6, LGPD-RESTO-RETURNVALUE)', async () => {
    await obliterateQueues(QUEUE_NAMES);
    // Cada rotina está na fila em que roda (a limpeza olha a fila dela).
    for (const [queue, names] of Object.entries(ROUTINES_WITH_CLIENT_TEXT)) {
      for (const name of names) {
        expect(jobDefinitions[name].queue).toBe(queue);
      }
    }
    const owner = await createUser({ role: RoleName.Owner });
    const erased = await createClient({ name: 'Cliente Sonda Sai' });
    // O worker dos helpers fecha as filas ao parar: cada uso pega a fila de novo.
    const queue = () => getQueue(QueueName.Default);
    const [social, cloud, monthly, cleanup] = await createCompletedJobs([
      {
        name: JobName.RefreshSocialTokens,
        payload: {},
        returns: {
          refreshed: 1,
          lines: ['@loja_sonda (Cliente Sonda Sai): renovado'],
          summary: '1 renovado(s), 0 expirado(s), 0 adiado(s).',
        },
      },
      {
        name: JobName.RefreshCloudTokens,
        payload: {},
        returns: {
          refreshed: 1,
          lines: ['conta.nuvem@cliente-sonda.test (Google Drive): renovado.'],
          summary: '1 renovada(s), 0 expirada(s), 0 adiada(s).',
        },
      },
      {
        name: JobName.SendMonthlyReports,
        payload: {},
        returns: {
          queued: 1,
          lines: ['Cliente Sonda Sai: relatório de novembro de 2026 enfileirado com envio.'],
          summary: '1 relatório(s) enfileirado(s) para novembro de 2026.',
        },
      },
      { name: JobName.CleanupTempMedia, payload: {}, returns: { removed: 0 } },
    ]);
    const [failed] = await createFailedJobs([
      {
        name: JobName.SendMonthlyReports,
        payload: {},
        message: 'Relatório mensal: 1 cliente(s) ficaram de fora do envio de novembro de 2026',
      },
    ]);
    // O próximo disparo da renovação de tokens, como o worker agenda (atrasado, na fila default;
    // depois dos helpers, cujo worker sincroniza os agendamentos com a lista vazia).
    await queue().upsertJobScheduler(
      'renovar-tokens',
      { pattern: '0 3 * * *', tz: 'UTC' },
      { name: JobName.RefreshSocialTokens, data: {} },
    );
    const routineIds = [social?.id, cloud?.id, monthly?.id];
    expect((await queue().getCompleted(0, -1)).map((job) => job.id).sort()).toEqual(
      [...routineIds, cleanup?.id].sort(),
    );
    expect(
      JSON.stringify((await queue().getCompleted(0, -1)).map((job) => job.returnvalue)),
    ).toMatch(/Cliente Sonda Sai.*|@loja_sonda|conta\.nuvem@cliente-sonda\.test/);

    await eraseClient(erased.id, { causerId: owner.id });

    expect((await queue().getCompleted(0, -1)).map((job) => job.id)).toEqual([cleanup?.id]);
    for (const id of routineIds) {
      expect(await queue().getJob(String(id))).toBeUndefined();
    }
    expect((await queue().getFailed(0, -1)).map((job) => job.id)).toEqual([failed?.id]);
    expect((await queue().getJobSchedulers()).map((scheduler) => scheduler.key)).toEqual([
      'renovar-tokens',
    ]);
    expect((await queue().getDelayed(0, -1)).map((job) => job.name)).toEqual([
      JobName.RefreshSocialTokens,
    ]);
    const text = await redisText();
    expect(text).not.toContain('Cliente Sonda Sai');
    expect(text).not.toContain('@loja_sonda');
    expect(text).not.toContain('conta.nuvem@cliente-sonda.test');
  });

  it('a coleta diária de métricas (dispatch-account-metrics, fila metrics) guarda o @ das contas no resultado: o concluído dela e o registro de eventos da fila metrics saem do Redis na exclusão; o próximo disparo agendado e a coleta de cada conta (só ids) ficam (revisão E6, rodada 1, LGPD-RESTO-METRICS)', async () => {
    await obliterateQueues(QUEUE_NAMES);
    const owner = await createUser({ role: RoleName.Owner });
    const erased = await createClient({ name: 'Cliente Sonda Sai' });
    await createSocialAccount({ clientId: erased.id, username: 'loja_sonda_metricas' });
    // O processador real da rotina, no worker; a coleta de cada conta (payload só com ids) não é o
    // que se confere aqui.
    handle = await startWorker({
      processors: {
        [JobName.DispatchAccountMetrics]: processors[JobName.DispatchAccountMetrics],
        [JobName.SyncAccountMetrics]: async () => ({ outcome: 'skipped' }),
      },
      schedulers: [],
      queues: [QueueName.Metrics],
    });
    const dispatch = await enqueue(JobName.DispatchAccountMetrics, {});
    await vi.waitFor(
      async () => {
        expect(await getQueue(QueueName.Metrics).getJobState(String(dispatch.id))).toBe(
          'completed',
        );
        expect(await getQueue(QueueName.Metrics).getCompletedCount()).toBe(2);
      },
      { timeout: 10_000, interval: 50 },
    );
    await handle.stop();
    handle = undefined;
    // O worker fecha as filas ao parar: cada uso pega a fila de novo.
    const queue = () => getQueue(QueueName.Metrics);
    await queue().upsertJobScheduler(
      'coletar-metricas-contas',
      { pattern: '10 4 * * *', tz: 'UTC' },
      { name: JobName.DispatchAccountMetrics, data: {} },
    );
    const redis = getRedis();
    await whenRedisReady(redis);
    // A sonda: o @ está no resultado guardado e no evento "completed" do registro da fila.
    expect(JSON.stringify((await queue().getJob(String(dispatch.id)))?.returnvalue)).toContain(
      '@loja_sonda_metricas: coleta de',
    );
    expect(JSON.stringify(await redis.xrange(queue().keys.events, '-', '+'))).toContain(
      '@loja_sonda_metricas',
    );
    const sync = (await queue().getCompleted(0, -1)).find(
      (job) => job.name === JobName.SyncAccountMetrics,
    );
    const capture = captureLogger();

    await eraseClient(erased.id, { causerId: owner.id, logger: capture.logger });

    expect(await queue().getJob(String(dispatch.id))).toBeUndefined();
    expect((await queue().getCompleted(0, -1)).map((job) => job.id)).toEqual([sync?.id]);
    expect(await redis.exists(queue().keys.events)).toBe(0);
    expect((await queue().getJobSchedulers()).map((scheduler) => scheduler.key)).toEqual([
      'coletar-metricas-contas',
    ]);
    expect((await queue().getDelayed(0, -1)).map((job) => job.name)).toEqual([
      JobName.DispatchAccountMetrics,
    ]);
    expect(await redisText()).not.toContain('loja_sonda_metricas');
    expect(capture.withMessage('Exclusão LGPD: cliente excluído definitivamente')).toMatchObject([
      { historico_da_coleta: 1 },
    ]);
  });

  it('rotina em voo: o envio do dia 1 que rodava quando a exclusão confirmou (o cliente sai logo depois de entrar na fila) termina sem as linhas no resultado guardado; nada do cliente excluído fica no Redis, e as contagens e o resumo ficam (revisão E6, rodada 1, LGPD-ROTINA-EM-VOO)', async () => {
    await obliterateQueues(QUEUE_NAMES);
    const owner = await createUser({ role: RoleName.Owner });
    const make = async (name: string) => {
      const client = await createClient({ name, timezone: 'America/Sao_Paulo' });
      await createSocialAccount({ clientId: client.id });
      return client;
    };
    const erased = await make('Cliente Sonda Sai');
    await make('Cliente Que Fica');
    const reports = getQueue(QueueName.Reports);
    const original = reports.addBulk.bind(reports);
    let calls = 0;
    // Encadeado na chamada (sem relógio): o job do primeiro cliente entra na fila logo depois de a
    // exclusão dele confirmar e limpar o Redis; a rotina segue e grava a linha dele depois.
    vi.spyOn(reports, 'addBulk').mockImplementation(async (list) => {
      calls += 1;
      if (calls === 1) {
        await eraseClient(erased.id, { causerId: owner.id });
      }
      return original(list);
    });
    handle = await startWorker({
      processors: { [JobName.SendMonthlyReports]: processors[JobName.SendMonthlyReports] },
      schedulers: [],
      queues: [QueueName.Default],
    });
    const job = await enqueue(JobName.SendMonthlyReports, {});
    await vi.waitFor(
      async () => {
        expect(await getQueue(QueueName.Default).getJobState(String(job.id))).toBe('completed');
      },
      { timeout: 15_000, interval: 50 },
    );
    await handle.stop();
    handle = undefined;
    expect(calls).toBe(2);
    const done = await getQueue(QueueName.Default).getJob(String(job.id));
    expect(done?.returnvalue).toMatchObject({
      queued: 2,
      lines: [ROUTINE_LINES_OMITTED],
      summary: expect.stringMatching(/^2 relatório\(s\) enfileirado\(s\) para /),
    });
    const text = await redisText();
    expect(text).not.toContain('Cliente Sonda Sai');
    // As linhas do cliente que fica também saem do resultado (a conferência erra para o lado seguro).
    expect(text).not.toContain('Cliente Que Fica');
  });

  it('sem exclusão durante a rotina, o resultado guardado leva as linhas (adaptação 4); exclusão de mais de 1 h antes do início não as tira (revisão E6, rodada 1, LGPD-ROTINA-EM-VOO)', async () => {
    const lines = { queued: 1, lines: ['Cliente A: relatório de 11/2026 enfileirado.'] };
    const startedAt = new Date();
    expect(await withoutLinesIfClientErased(startedAt, lines)).toEqual(lines);
    const owner = await createUser({ role: RoleName.Owner });
    const erased = await createClient({ name: 'Cliente Sonda Sai' });
    await eraseClient(erased.id, { causerId: owner.id });
    expect(await withoutLinesIfClientErased(new Date(), lines)).toEqual({
      queued: 1,
      lines: [ROUTINE_LINES_OMITTED],
    });
    expect(await withoutLinesIfClientErased(new Date(Date.now() + 2 * HOUR), lines)).toEqual(lines);
  });

  it('toda rotina agendada do worker está classificada: as que guardam nome de cliente, @ de conta ou e-mail da conta da nuvem no resultado estão em ROUTINES_WITH_CLIENT_TEXT e passam pelo withoutLinesIfClientErased; as outras, rodadas com um cliente que tem conta com o token vencendo, devolvem um resultado sem o nome e sem o @ (o contrato da limpeza; revisão E6, rodadas 1 e 2, LGPD-RESTO-METRICS e CONTRATO-ROTINAS-HEURISTICA)', async () => {
    // As rotinas cujo resultado guardado só tem contagens, datas e motivos (nunca nome de cliente
    // ou @ de conta). Uma rotina agendada nova entra aqui ou em `ROUTINES_WITH_CLIENT_TEXT`.
    const withoutClientText: readonly JobName[] = [
      JobName.RemindPendingApprovals, // { reminded, notifications }
      JobName.CleanupTempMedia, // { removedTemporary, requeued, orphanFolders }
      JobName.DispatchDuePosts, // { ran, dispatched, skipped }: as linhas vão só para o log
      JobName.CheckContainers, // { ran, requeued, resumed }
      JobName.CleanupLogs, // contagens por tabela
      JobName.Heartbeat, // contagens, alertas por tipo e linhas só com contagens e datas
      JobName.DispatchPostMetrics, // { queued, summary }
      JobName.PurgeExpiredSessions, // { removed }
      JobName.GalleryRoutines, // { ran, reminders, deadlines, expiryNotices, closed, zipsExpired, proofsRequeued }
      JobName.GalleryCleanup, // { ran, proofsPurged, proofFiles, events, folders, zipFiles }
      // Financeiro (F4-5): { ran, today, status, durationMs, summary, generated, recurrences, … }
      JobName.RunFinanceDaily,
      // Comercial (C8): { ran, expired, skipped, failed, durationMs }
      JobName.ExpireQuotes,
      // Comercial (C8): { ran, quoteReminders, contractReminders, linksIssued, skipped, failed, … }
      JobName.RemindCommercial,
      // Cobrança (F4-6): { ran, today, enabled, candidates, queued, notQueued, notDue, skipped, … }
      JobName.DispatchFinanceReminders,
    ];
    const withClientText: readonly string[] = Object.values(ROUTINES_WITH_CLIENT_TEXT).flat();
    const scheduled = [...new Set(schedulers.map((definition) => definition.job))].sort();
    expect(scheduled).toEqual([...withoutClientText, ...withClientText].sort());
    expect(withoutClientText.filter((name) => withClientText.includes(name))).toEqual([]);

    const source = await readFile(path.resolve('src/worker/processors.ts'), 'utf8');
    const blocks = new Map(
      source
        .split(/\n {2}\[JobName\./)
        .slice(1)
        .map((block) => {
          const key = block.slice(0, block.indexOf(']')) as keyof typeof JobName;
          return [JobName[key] as string, block.split(/\n {2}\[JobName\.|\n};/)[0] ?? ''] as const;
        }),
    );
    for (const name of withClientText) {
      expect(blocks.get(name), name).toContain('withoutLinesIfClientErased(');
    }

    // As outras, de verdade: um cliente com nome e @ marcados, o token vencendo (o batimento
    // monta o alerta de tokens com ele) e um post na hora (o despachante escreve "#{id} despachado
    // ({@conta}, v1)"); o resultado de cada uma não os leva.
    await obliterateQueues(QUEUE_NAMES);
    await createUser({ role: RoleName.Owner });
    const client = await createClient({ name: 'Cliente Sonda Rotina' });
    const account = await createSocialAccount({
      clientId: client.id,
      username: 'sonda_rotina',
      tokenExpiresAt: new Date(Date.now() + 2 * 24 * HOUR),
    });
    await createPost({
      clientId: client.id,
      socialAccountId: account.id,
      status: PostStatus.Scheduled,
      scheduledAt: new Date(Date.now() - 5 * 60_000),
      approvalStatus: ApprovalStatus.Approved,
      approvedVersion: 1,
      currentVersion: 1,
    });
    const payloads = new Map(schedulers.map((definition) => [definition.job, definition.payload]));
    const results = new Map<JobName, { result: unknown; log: string }>();
    for (const name of withoutClientText) {
      const processor = processors[name] as
        | ((data: unknown, context: { job: unknown; logger: typeof logger }) => Promise<unknown>)
        | undefined;
      if (processor === undefined) throw new Error(`sem processador: ${name}`);
      const capture = captureLogger();
      const result = await processor(payloads.get(name) ?? {}, {
        job: {},
        logger: capture.logger,
      });
      results.set(name, { result, log: capture.text() });
    }
    expect(results.get(JobName.Heartbeat)?.result).toMatchObject({
      alerts: { tokens_vencendo: 'sent' },
    });
    // O despachante: as linhas (com o @) só no log; o resultado guardado, só as contagens.
    expect(results.get(JobName.DispatchDuePosts)?.result).toEqual({
      ran: true,
      dispatched: 1,
      skipped: 0,
    });
    expect(results.get(JobName.DispatchDuePosts)?.log).toContain('(@sonda_rotina, v1)');
    for (const [name, { result }] of results) {
      const text = JSON.stringify(result);
      expect(text, name).not.toContain('Cliente Sonda Rotina');
      expect(text, name).not.toContain('sonda_rotina');
    }
  });

  it('só o corte do registro de eventos falha (o Redis cai depois de os e-mails saírem da fila mail): a linha do log diz que os jobs saíram e que o registro de eventos ficou, o resumo conta os e-mails que saíram, e as outras filas seguem limpas (revisão E6, rodada 1, LOG-REDIS-FORA-POR-FILA)', async () => {
    await obliterateQueues(QUEUE_NAMES);
    const owner = await createUser({ role: RoleName.Owner });
    const erased = await createClient({ name: 'Cliente Sonda Sai' });
    await enqueue(JobName.SendMail, {
      template: 'post-published',
      to: ['gestora@agencia.test'],
      data: {
        clientName: erased.name,
        account: '@loja',
        scheduledAt: null,
        timezone: 'America/Sao_Paulo',
        permalink: null,
        postUrl: 'http://localhost:3000/painel',
      },
      clientUlid: erased.ulid,
    });
    await enqueue(JobName.RemindPendingApprovals, { hours: 24 });
    expect(await getQueue(QueueName.Mail).getWaitingCount()).toBe(1);
    const redis = getRedis();
    await whenRedisReady(redis);
    const mailEvents = getQueue(QueueName.Mail).keys.events;
    const defaultEvents = getQueue(QueueName.Default).keys.events;
    expect(await redis.exists(mailEvents, defaultEvents)).toBe(2);
    const del = redis.del.bind(redis) as (...keys: string[]) => Promise<number>;
    vi.spyOn(redis, 'del').mockImplementation(((...keys: string[]) =>
      keys.flat().includes(mailEvents)
        ? Promise.reject(new Error('Connection is closed.'))
        : del(...keys.flat())) as unknown as typeof redis.del);
    const capture = captureLogger();

    await eraseClient(erased.id, { causerId: owner.id, logger: capture.logger });

    expect(await getQueue(QueueName.Mail).getWaitingCount()).toBe(0);
    expect(capture.withMessage(ERASE_QUEUE_FAILED_MESSAGES[QueueName.Mail])).toEqual([]);
    expect(
      capture.withMessage(
        'Exclusão LGPD: os jobs que citam o cliente saíram da fila mail, mas o registro de eventos dela (o motivo das falhas e o resultado dos concluídos, que pode citar o cliente) não foi apagado (Redis fora no meio da limpeza); ele sai pela quantidade ou na próxima exclusão. Confira em Configurações → Saúde do sistema se a fila voltou a responder (docker compose ps redis); não há mais nada a fazer',
      ),
    ).toMatchObject([{ client_id: erased.id }]);
    expect(eraseQueueEventsFailedMessage(QueueName.Mail)).not.toContain('não saíram');
    expect(capture.withMessage('Exclusão LGPD: cliente excluído definitivamente')).toMatchObject([
      { emails_da_fila: 1, eventos_da_fila: 0, historico_das_rotinas: 0 },
    ]);
    expect(await redis.exists(defaultEvents)).toBe(0);
    expect(capture.text()).not.toContain('Cliente Sonda Sai');
  });

  it('o cache do resumo de métricas do cliente (com a legenda dos melhores posts, 5 min) e a situação das importações da nuvem dele (com o nome do arquivo, 1 h) saem do Redis na exclusão; os do outro cliente ficam (revisão E6, rodada 1, LGPD-RESTO-CACHE)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const erased = await createClient({ name: 'Cliente Sonda Sai' });
    const kept = await createClient({ name: 'Cliente Que Fica' });
    const redis = getRedis();
    await whenRedisReady(redis);
    const now = new Date('2026-12-01T12:00:00.000Z');
    // O resumo guardado como o painel o guarda (com a legenda do melhor post).
    const summaryOf = (caption: string) => async () =>
      ({ topPosts: [{ caption }] }) as unknown as MetricsSummary;
    for (const period of ['7', '30']) {
      await cachedMetricsSummary(
        metricsSummaryCacheKey(erased.id, period, now),
        summaryOf('Legenda sonda privada'),
        logger,
      );
    }
    await cachedMetricsSummary(
      metricsSummaryCacheKey(kept.id, '30', now),
      summaryOf('Legenda que fica'),
      logger,
    );
    // A situação das importações, como o pedido e o job a gravam (o pedido real, sem rede).
    const gestor = await createUser({
      role: RoleName.Gestor,
      clients: [{ id: erased.id }, { id: kept.id }],
    });
    const ctx = await contextFor(gestor);
    const erasedCloud = await createCloudConnection({ clientId: erased.id, userId: gestor.id });
    const keptCloud = await createCloudConnection({ clientId: kept.id, userId: gestor.id });
    const [erasedImport] = (
      await requestCloudImport(ctx, {
        connectionUlid: erasedCloud.ulid,
        folderUlid: null,
        fileIds: ['arquivo-sai'],
      })
    ).statuses;
    const [keptImport] = (
      await requestCloudImport(ctx, {
        connectionUlid: keptCloud.ulid,
        folderUlid: null,
        fileIds: ['arquivo-fica'],
      })
    ).statuses;
    // O job terminou com o nome do arquivo (a gravação do job, `finish`, leva o mesmo cliente).
    const importKey = (id: string | undefined) =>
      `${getEnv().REDIS_PREFIX}:cloud-import:${id ?? ''}`;
    const stored = JSON.parse((await redis.get(importKey(erasedImport?.id))) ?? '{}');
    expect(stored).toMatchObject({ userId: gestor.id, clientId: erased.id, state: 'pending' });
    await redis.set(
      importKey(erasedImport?.id),
      JSON.stringify({ ...stored, state: 'failed', name: 'contrato-sonda-privado.pdf' }),
      'EX',
      3600,
    );
    expect(await redisText()).toMatch(/Legenda sonda privada[\s\S]*|contrato-sonda-privado\.pdf/);
    const capture = captureLogger();

    await eraseClient(erased.id, { causerId: owner.id, logger: capture.logger });

    for (const period of ['7', '30']) {
      expect(await redis.exists(metricsSummaryCacheKey(erased.id, period, now))).toBe(0);
    }
    expect(await redis.exists(importKey(erasedImport?.id))).toBe(0);
    expect(await redis.exists(metricsSummaryCacheKey(kept.id, '30', now))).toBe(1);
    expect(await redis.exists(importKey(keptImport?.id))).toBe(1);
    const text = await redisText();
    expect(text).not.toContain('Legenda sonda privada');
    expect(text).not.toContain('contrato-sonda-privado.pdf');
    expect(text).toContain('Legenda que fica');
    expect(capture.withMessage('Exclusão LGPD: cliente excluído definitivamente')).toMatchObject([
      { caches: 3 },
    ]);
  });

  it('o alerta de tokens vencendo que cita o cliente pelo nome sai na exclusão (a notificação dos owners e o e-mail na fila), e a trava de 12 h dele também: o batimento seguinte avisa só das contas que ficaram; o alerta que não fala de cliente fica (revisão E6, rodada 1, LGPD-ALERTA-TOKENS)', async () => {
    await obliterateQueues(QUEUE_NAMES);
    const owner = await createUser({ role: RoleName.Owner });
    const erased = await createClient({ name: 'Cliente Sonda Sai' });
    const kept = await createClient({ name: 'Cliente Que Fica' });
    const now = new Date();
    const soon = new Date(now.getTime() + 2 * 24 * HOUR);
    await createSocialAccount({ clientId: erased.id, username: 'sai_vence', tokenExpiresAt: soon });
    await createSocialAccount({ clientId: kept.id, username: 'fica_vence', tokenExpiresAt: soon });
    const alertNow = async () => {
      const outbox = new MailOutbox();
      const accounts = await connectedAccountsExpiringWithin(systemContext(), 3, now);
      const sent = await deliverSystemAlert(outbox, expiringTokensAlert(accounts), now);
      await outbox.flush();
      return sent;
    };
    expect(await alertNow()).toEqual({ sent: true, recipients: 1 });
    const other = new MailOutbox();
    await deliverSystemAlert(other, failedJobsAlert(2), now);
    await other.flush();
    const alertRows = async () =>
      (
        await getDb()
          .select({ data: notifications.data })
          .from(notifications)
          .where(eq(notifications.notifiableId, owner.id))
      ).map((row) => row.data as { alerta: string; mensagem: string; client_ulids?: string[] });
    const [tokens] = (await alertRows()).filter((row) => row.alerta === 'tokens_vencendo');
    expect(tokens?.mensagem).toContain('@sai_vence (Cliente Sonda Sai)');
    expect([...(tokens?.client_ulids ?? [])].sort()).toEqual([erased.ulid, kept.ulid].sort());
    const mailQueue = getQueue(QueueName.Mail);
    const queuedAlerts = async () =>
      (await mailQueue.getJobs(['waiting', 'prioritized', 'delayed', 'failed', 'completed']))
        .filter((job) => job !== undefined)
        .map((job) => (job.data as { data: { title: string } }).data.title)
        .sort();
    expect(await queuedAlerts()).toEqual([
      '2 conta(s) do Instagram param de publicar em breve',
      '2 job(s) da fila falharam',
    ]);
    const cooldown = systemAlertCooldownKey('tokens_vencendo');
    const redis = getRedis();
    await whenRedisReady(redis);
    expect(await redis.exists(cooldown)).toBe(1);

    await eraseClient(erased.id, { causerId: owner.id });

    // A notificação que citava o cliente saiu; a do outro alerta (sem cliente) ficou.
    expect((await alertRows()).map((row) => row.alerta)).toEqual(['jobs_falhados']);
    expect(await queuedAlerts()).toEqual(['2 job(s) da fila falharam']);
    expect(await redis.exists(cooldown)).toBe(0);
    expect(await redis.exists(systemAlertCooldownKey('jobs_falhados'))).toBe(1);
    expect(await redisText()).not.toContain('Cliente Sonda Sai');
    expect(
      JSON.stringify(await getDb().select({ data: notifications.data }).from(notifications)),
    ).not.toContain('Cliente Sonda Sai');

    // O batimento seguinte avisa de novo, só da conta que ficou.
    expect(await alertNow()).toEqual({ sent: true, recipients: 1 });
    const [again] = (await alertRows()).filter((row) => row.alerta === 'tokens_vencendo');
    expect(again?.mensagem).toContain('@fica_vence (Cliente Que Fica)');
    expect(again?.mensagem).not.toContain('sai_vence');
    expect(again?.client_ulids).toEqual([kept.ulid]);
  });

  it('Redis fora no meio da limpeza da fila mail: o e-mail do alerta de tokens vencendo que cita o cliente excluído (pelos ULIDs dos dados, sem o marcador clientUlid) é descartado pelo worker sem enviar, com o job reduzido aos ids; o e-mail do outro cliente sai (revisão E6, rodada 2, LGPD-ALERTA-EMAIL-NAO-DESCARTADO)', async () => {
    await obliterateQueues(QUEUE_NAMES);
    clearSentMail();
    const owner = await createUser({ role: RoleName.Owner });
    const erased = await createClient({ name: 'Cliente Sonda Sai' });
    const kept = await createClient({ name: 'Cliente Que Fica' });
    const now = new Date();
    const soon = new Date(now.getTime() + 2 * 24 * HOUR);
    await createSocialAccount({ clientId: erased.id, username: 'sai_vence', tokenExpiresAt: soon });
    await createSocialAccount({ clientId: kept.id, username: 'fica_vence', tokenExpiresAt: soon });
    const outbox = new MailOutbox();
    const accounts = await connectedAccountsExpiringWithin(systemContext(), 3, now);
    expect(await deliverSystemAlert(outbox, expiringTokensAlert(accounts), now)).toEqual({
      sent: true,
      recipients: 1,
    });
    await outbox.flush();
    const [alertJob] = await getQueue(QueueName.Mail).getWaiting();
    // O alerta não leva o marcador do cliente: só os ULIDs dos citados, nos dados do e-mail.
    expect(alertJob?.data).toMatchObject({
      template: 'system-alert',
      data: { clientUlids: expect.arrayContaining([erased.ulid, kept.ulid]) },
    });
    expect(alertJob?.data.clientUlid).toBeUndefined();
    await enqueue(JobName.SendMail, {
      template: 'post-published',
      to: ['gestora@agencia.test'],
      data: {
        clientName: kept.name,
        account: '@fica_vence',
        scheduledAt: null,
        timezone: 'America/Sao_Paulo',
        permalink: null,
        postUrl: 'http://localhost:3000/painel',
      },
      clientUlid: kept.ulid,
    });
    // A limpeza da fila mail falha (Redis cai no meio): o alerta fica na fila.
    vi.spyOn(getQueue(QueueName.Mail), 'getJobs').mockRejectedValueOnce(
      new Error('Connection is closed.'),
    );
    const capture = captureLogger();
    await eraseClient(erased.id, { causerId: owner.id, logger: capture.logger });
    expect(capture.withMessage(ERASE_QUEUE_FAILED_MESSAGES[QueueName.Mail])).toHaveLength(1);
    expect(await getQueue(QueueName.Mail).getWaitingCount()).toBe(2);

    handle = await startWorker({ processors, schedulers: [], queues: [QueueName.Mail] });
    await vi.waitFor(
      async () => {
        expect(await getQueue(QueueName.Mail).getCompletedCount()).toBe(2);
      },
      { timeout: 15_000, interval: 50 },
    );
    await handle.stop();
    handle = undefined;
    expect(sentMail().map((mail) => mail.subject)).toEqual([
      expect.stringContaining('Post publicado — Cliente Que Fica'),
    ]);
    expect(JSON.stringify(sentMail())).not.toContain('Cliente Sonda Sai');
    const discarded = await getQueue(QueueName.Mail).getJob(String(alertJob?.id));
    expect(discarded?.returnvalue).toEqual({ sent: 0, skipped: 'gone' });
    expect(discarded?.data).toEqual({
      discarded: true,
      template: 'system-alert',
      clientUlid: erased.ulid,
    });
    // A trava do alerta saiu na exclusão: o batimento seguinte avisa só da conta que ficou.
    const redis = getRedis();
    await whenRedisReady(redis);
    expect(await redis.exists(systemAlertCooldownKey('tokens_vencendo'))).toBe(0);
  });

  it('batimento em voo, a exclusão chega depois de o alerta travar os clientes citados: ela espera o alerta confirmar e apaga a notificação dele (e solta a trava); o e-mail não sai com o nome do excluído (a limpeza o tira da fila ou o worker o descarta) (revisão E6, rodada 2, LGPD-ALERTA-TOKENS-EM-VOO)', async () => {
    await obliterateQueues(QUEUE_NAMES);
    clearSentMail();
    const owner = await createUser({ role: RoleName.Owner });
    const erased = await createClient({ name: 'Cliente Sonda Sai' });
    const kept = await createClient({ name: 'Cliente Que Fica' });
    const now = new Date();
    const soon = new Date(now.getTime() + 2 * 24 * HOUR);
    await createSocialAccount({ clientId: erased.id, username: 'sai_vence', tokenExpiresAt: soon });
    await createSocialAccount({ clientId: kept.id, username: 'fica_vence', tokenExpiresAt: soon });
    const redis = getRedis();
    await whenRedisReady(redis);
    const cooldown = systemAlertCooldownKey('tokens_vencendo');
    const set = redis.set.bind(redis) as (...args: unknown[]) => Promise<unknown>;
    let erasing: Promise<unknown> | undefined;
    // Encadeado na trava de 12 h (a transação do alerta aberta, os clientes já conferidos): a
    // exclusão começa agora; com a trava dos clientes citados, ela para esperando este alerta.
    vi.spyOn(redis, 'set').mockImplementation((async (...args: unknown[]) => {
      if (args[0] === cooldown && erasing === undefined) {
        erasing = eraseClient(erased.id, { causerId: owner.id });
        await Promise.race([waitForLockWaiters(1, 5_000), erasing]).catch(() => undefined);
      }
      return set(...args);
    }) as never);
    const capture = captureLogger();
    const outcome = await runHeartbeat({ logger: capture.logger, now });
    await erasing;
    vi.restoreAllMocks();

    expect(outcome.alerts.tokens_vencendo).toBe('sent');
    expect(
      JSON.stringify(await getDb().select({ data: notifications.data }).from(notifications)),
    ).not.toContain('Cliente Sonda Sai');
    expect(await redis.exists(cooldown)).toBe(0);
    handle = await startWorker({ processors, schedulers: [], queues: [QueueName.Mail] });
    await vi.waitFor(
      async () => {
        const mail = getQueue(QueueName.Mail);
        expect(await mail.getWaitingCount()).toBe(0);
        expect(await mail.getActiveCount()).toBe(0);
      },
      { timeout: 15_000, interval: 50 },
    );
    await handle.stop();
    handle = undefined;
    expect(sentMail()).toEqual([]);
    expect(await redisText()).not.toContain('Cliente Sonda Sai');
  });

  it('batimento em voo, a exclusão trava o cliente antes do alerta: o batimento, com as contas lidas antes dela, espera, vê o cliente sumido e não manda o alerta (nada gravado, nenhum e-mail, a trava de 12 h livre, a linha "não enviado" no resultado); o batimento seguinte avisa só da conta que ficou (revisão E6, rodada 2, LGPD-ALERTA-TOKENS-EM-VOO)', async () => {
    await obliterateQueues(QUEUE_NAMES);
    const owner = await createUser({ role: RoleName.Owner });
    const erased = await createClient({ name: 'Cliente Sonda Sai' });
    const kept = await createClient({ name: 'Cliente Que Fica' });
    const now = new Date();
    const soon = new Date(now.getTime() + 2 * 24 * HOUR);
    await createSocialAccount({ clientId: erased.id, username: 'sai_vence', tokenExpiresAt: soon });
    await createSocialAccount({ clientId: kept.id, username: 'fica_vence', tokenExpiresAt: soon });
    // Uma pessoa do portal só deste cliente: segurar a linha dela para a exclusão no meio, depois
    // de travar o cliente (`FOR UPDATE`) e antes de apagá-lo.
    const person = await createUser({ role: RoleName.ClientAdmin, clients: [erased] });
    const stale = expiringTokensAlert(
      await connectedAccountsExpiringWithin(systemContext(), 3, now),
    );
    expect(stale.message).toContain('@sai_vence (Cliente Sonda Sai)');
    const held = await holdLock('select id from users where id = $1 for update', [person.id]);
    let erasing: Promise<unknown> | undefined;
    let beating: ReturnType<typeof runHeartbeat> | undefined;
    try {
      erasing = eraseClient(erased.id, { causerId: owner.id });
      await waitForLockWaiters(1);
      // O batimento lê as contas (o cliente ainda está lá) e para na conferência dos citados.
      beating = runHeartbeat({ logger: captureLogger().logger, now });
      await waitForLockWaiters(2);
    } finally {
      await held.release();
    }
    await erasing;
    const outcome = await beating;
    expect(outcome?.alerts.tokens_vencendo).toBe('stale');
    expect(outcome?.lines).toContain(
      'Alerta "tokens_vencendo" não enviado: um cliente citado foi excluído de vez no meio; o próximo batimento avisa.',
    );
    const tokenAlerts = async () =>
      (await getDb().select({ data: notifications.data }).from(notifications))
        .map((row) => row.data as { alerta: string; mensagem: string })
        .filter((row) => row.alerta === 'tokens_vencendo');
    expect(await tokenAlerts()).toEqual([]);
    expect(await getQueue(QueueName.Mail).getWaitingCount()).toBe(0);
    const redis = getRedis();
    await whenRedisReady(redis);
    expect(await redis.exists(systemAlertCooldownKey('tokens_vencendo'))).toBe(0);
    // A exclusão já confirmada: o alerta montado antes dela também não sai.
    const outbox = new MailOutbox();
    expect(await deliverSystemAlert(outbox, stale, now)).toEqual({
      sent: false,
      reason: 'stale',
    });
    expect(outbox.size).toBe(0);

    const next = await runHeartbeat({
      logger: captureLogger().logger,
      now: new Date(now.getTime() + 5 * 60_000),
    });
    expect(next.alerts.tokens_vencendo).toBe('sent');
    const [again] = await tokenAlerts();
    expect(again?.mensagem).toContain('@fica_vence (Cliente Que Fica)');
    expect(again?.mensagem).not.toContain('sai_vence');
  });

  it('notificações do alerta de tokens vencendo sem client_ulids (as importadas do Laravel, que só guardam o texto) saem na exclusão pelo "(nome do cliente)" ou pelo "@conta (" de uma conta dele; a do webapp que cita uma conta de cliente arquivado ("sem cliente") leva o ULID dele e também sai; as que citam só outro cliente e o outro tipo de alerta ficam (revisão E6, rodada 2, LGPD-ALERTA-TOKENS-IMPORTADO)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const erased = await createClient({ name: 'Cliente Sonda Laravel' });
    await createClient({ name: 'Cliente Que Fica' });
    await createSocialAccount({ clientId: erased.id, username: 'loja_laravel' });
    // Como o importador copia a linha do Laravel (`SystemAlert::toArray`: só o texto).
    const imported = mapNotificationType('App\\Notifications\\SystemAlert');
    expect(imported).toEqual({ type: NotificationType.SystemAlert, known: true });
    const laravelAlert = (alerta: string, mensagem: string) => ({
      type: imported.type,
      notifiableType: MorphType.User,
      notifiableId: owner.id,
      data: {
        tipo: 'alerta_sistema',
        alerta,
        titulo: 'Alerta do Laravel',
        mensagem,
        url: 'http://localhost:3000/painel/configuracoes',
      },
    });
    const message = (list: string) =>
      `A renovação automática não conseguiu estender o acesso de: ${list}. Quando o token vencer, os posts agendados dessas contas falham.`;
    await getDb()
      .insert(notifications)
      .values([
        // Pelo nome e pelo @.
        laravelAlert('tokens_vencendo', message('@loja_laravel (Cliente Sonda Laravel)')),
        // Pelo @, com o cliente arquivado na época.
        laravelAlert(
          'tokens_vencendo',
          message('@outra (Cliente Que Fica), @loja_laravel (sem cliente)'),
        ),
        // Pelo nome (a conta trocou de @ depois).
        laravelAlert('tokens_vencendo', message('@nome_antigo (Cliente Sonda Laravel)')),
        // Só o outro cliente (um @ que começa igual não conta).
        laravelAlert('tokens_vencendo', message('@loja_laravel_2 (Cliente Que Fica)')),
        // Outro tipo de alerta que, por acaso, tem o nome no texto: fica.
        laravelAlert('jobs_falhados', '2 job(s) falharam (Cliente Sonda Laravel).'),
      ]);
    // O alerta do webapp com uma conta do cliente arquivado: sai como "sem cliente", com o ULID.
    const archived = await createClient({ name: 'Cliente Arquivado Sonda' });
    await createSocialAccount({
      clientId: archived.id,
      username: 'arquivada_vence',
      tokenExpiresAt: new Date(Date.now() + 2 * 24 * HOUR),
    });
    await getDb().update(clients).set({ deletedAt: new Date() }).where(eq(clients.id, archived.id));
    const accounts = await connectedAccountsExpiringWithin(systemContext(), 3, new Date());
    const archivedAlert = expiringTokensAlert(accounts);
    expect(archivedAlert.message).toContain('@arquivada_vence (sem cliente)');
    expect(archivedAlert.clientUlids).toEqual([archived.ulid]);
    expect(await deliverSystemAlert(new MailOutbox(), archivedAlert, new Date())).toMatchObject({
      sent: true,
    });
    const messages = async () =>
      (await getDb().select({ data: notifications.data }).from(notifications))
        .map((row) => (row.data as { mensagem: string }).mensagem)
        .sort();

    await eraseClient(erased.id, { causerId: owner.id });

    expect(await messages()).toEqual(
      [
        message('@arquivada_vence (sem cliente)'),
        message('@loja_laravel_2 (Cliente Que Fica)'),
        '2 job(s) falharam (Cliente Sonda Laravel).',
      ].sort(),
    );

    await eraseClient(archived.id, { causerId: owner.id });

    expect(await messages()).toEqual(
      [
        message('@loja_laravel_2 (Cliente Que Fica)'),
        '2 job(s) falharam (Cliente Sonda Laravel).',
      ].sort(),
    );
  });

  it('a trava de 12 h do alerta de tokens vencendo só sai na exclusão se for a do alerta que cita o cliente: com a de um alerta mais novo que não o cita, ela fica, e o mesmo alerta não sai de novo nas 12 h; a notificação antiga que o citava sai (revisão E6, rodada 2, LGPD-ALERTA-TRAVA-DUPLICA)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const erased = await createClient({ name: 'Cliente Sonda Antigo' });
    const kept = await createClient({ name: 'Cliente Que Fica' });
    const redis = getRedis();
    await whenRedisReady(redis);
    const cooldown = systemAlertCooldownKey('tokens_vencendo');
    // O alerta A, de 20 h atrás, citou o cliente; a trava dele venceu.
    const before = new Date(Date.now() - 20 * HOUR);
    expect(
      await deliverSystemAlert(
        new MailOutbox(),
        expiringTokensAlert([
          { handle: '@antigo', clientName: erased.name, clientUlid: erased.ulid },
        ]),
        before,
      ),
    ).toMatchObject({ sent: true });
    await redis.del(cooldown);
    // O alerta B, de agora, cita só o outro cliente e segura a trava.
    const alertB = expiringTokensAlert([
      { handle: '@fica', clientName: kept.name, clientUlid: kept.ulid },
    ]);
    expect(await deliverSystemAlert(new MailOutbox(), alertB, new Date())).toMatchObject({
      sent: true,
    });
    const lock = await redis.get(cooldown);
    expect(lock).not.toBeNull();

    await eraseClient(erased.id, { causerId: owner.id });

    expect(await redis.get(cooldown)).toBe(lock);
    expect(await deliverSystemAlert(new MailOutbox(), alertB, new Date())).toEqual({
      sent: false,
      reason: 'cooldown',
    });
    const tokenAlerts = (await getDb().select({ data: notifications.data }).from(notifications))
      .map((row) => row.data as { alerta: string; mensagem: string })
      .filter((row) => row.alerta === 'tokens_vencendo');
    expect(tokenAlerts.map((row) => row.mensagem)).toEqual([alertB.message]);
  });

  describe('avisos de verdade (Web Push ligado)', () => {
    useVapidKeys();

    it('o aviso que o fluxo de aprovação enfileira para o cliente excluído (ao aprovador que também aprova outro cliente e continua inscrito) sai da fila; os do outro cliente, inclusive ao mesmo aprovador, ficam (revisão E4, LGPD-PUSH-FALHO-REENVIADO)', async () => {
      await obliterateQueues(QUEUE_NAMES);
      const owner = await createUser({ role: RoleName.Owner });
      const s = await approvalScenario({ client: { name: 'Cliente Que Sai' } });
      const other = await approvalScenario({ client: { name: 'Cliente Que Fica' } });
      // O aprovador também aprova o outro cliente: fica depois da exclusão, inscrito no aparelho.
      const approver = s.approver as NonNullable<typeof s.approver>;
      await attachUserToClient(approver, other.client, { role: RoleName.ClientAdmin });
      const otherApprover = other.approver as NonNullable<typeof other.approver>;
      for (const user of [approver, otherApprover, s.gestor]) {
        await subscribeDevice(user);
      }
      const now = new Date();
      const post = await readyPost(s.client.id, s.account.id, { caption: 'Legenda que sai' });
      await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, now);
      const otherPost = await readyPost(other.client.id, other.account.id, {
        caption: 'Legenda que fica',
      });
      await submitPostForApproval(other.ctx.gestor, { postUlid: otherPost.ulid }, now);

      const push = getQueue(QueueName.Push);
      const queued = async () =>
        (await push.getJobs(['waiting', 'delayed', 'prioritized', 'failed'], 0, -1))
          .filter((job) => job !== undefined)
          .map((job) => `${job.data.title} → ${job.data.userId} (${job.data.clientUlid})`)
          .sort();
      // O aprovador em comum recebe o pedido dos dois clientes.
      const aboutKept = [
        `Aprovação pendente — Cliente Que Fica → ${approver.id} (${other.client.ulid})`,
        `Aprovação pendente — Cliente Que Fica → ${otherApprover.id} (${other.client.ulid})`,
      ];
      expect(await queued()).toEqual(
        [
          ...aboutKept,
          `Aprovação pendente — Cliente Que Sai → ${approver.id} (${s.client.ulid})`,
        ].sort(),
      );

      await eraseClient(s.client.id, { causerId: owner.id });

      expect(await queued()).toEqual(aboutKept.sort());
    });
  });

  it('Redis fora na limpeza das filas: a exclusão termina (banco e arquivos) e deixa no log uma linha por fila que não deu para limpar, sem o nome do cliente; com a conexão fora, uma linha só e nenhuma espera por fila (revisão E4)', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const first = await createClient({ name: 'Cliente Que Sai' });
    const capture = captureLogger();
    vi.spyOn(getQueue(QueueName.Push), 'getJobs').mockRejectedValue(
      new Error('Connection is closed.'),
    );
    expect(
      await eraseClient(first.id, { causerId: owner.id, logger: capture.logger }),
    ).toMatchObject({ name: 'Cliente Que Sai' });
    expect(await getDb().select().from(clients).where(eq(clients.id, first.id))).toEqual([]);
    // A linha da fila que falhou diz o que ficou (também os concluídos e o registro de eventos), o
    // que o worker faz com isso e o que fazer, como a linha da conexão fora (revisão E6,
    // LOG-REDIS-FORA-POR-FILA); as outras filas foram limpas.
    expect(
      capture.withMessage(
        'Exclusão LGPD: os avisos no aparelho do cliente (também os concluídos e o registro de eventos da fila push) não saíram do Redis (Redis fora no meio da limpeza). Os avisos dele não serão enviados (o worker os descarta e limpa os dados do job); os falhos e concluídos saem sozinhos em até 14 dias, e o registro de eventos, pela quantidade ou na próxima exclusão. Confira em Configurações → Saúde do sistema se a fila voltou a responder (docker compose ps redis); não há mais nada a fazer',
      ),
    ).toMatchObject([{ client_id: first.id }]);
    expect(capture.text()).not.toMatch(/Exclusão LGPD: os e-mails|Exclusão LGPD: os eventos/);
    for (const message of [
      ERASE_QUEUE_FAILED_MESSAGES[QueueName.Mail],
      ERASE_QUEUE_FAILED_MESSAGES[QueueName.Push],
      ERASE_QUEUE_FAILED_MESSAGES[QueueName.Default],
      ERASE_QUEUES_UNREACHABLE_MESSAGE,
    ]) {
      expect(message).toMatch(/também os concluídos e o registro de eventos d(a fila|as filas)/);
      expect(message).toContain('saem sozinhos em até 14 dias');
    }
    // A coleta de métricas (só o histórico dela sai) e os caches dizem o próprio prazo.
    expect(ERASE_QUEUE_FAILED_MESSAGES[QueueName.Metrics]).toMatch(
      /os concluídos da coleta e o registro de eventos da fila metrics.*o histórico sai sozinho em até 24 h/,
    );
    expect(ERASE_QUEUE_FAILED_MESSAGES.caches).toMatch(
      /o resumo em até 5 minutos, a situação das importações em até 1 hora/,
    );
    for (const message of [
      ...Object.values(ERASE_QUEUE_FAILED_MESSAGES),
      ERASE_QUEUES_UNREACHABLE_MESSAGE,
      eraseQueueEventsFailedMessage(QueueName.Metrics),
    ]) {
      expect(message).toMatch(
        /Confira em Configurações → Saúde do sistema se a fila voltou a responder \(docker compose ps redis\); não há mais nada a fazer$/,
      );
      expect(message).not.toMatch(/Descartar|jobs falhados/);
    }
    expect(capture.withMessage('Exclusão LGPD: cliente excluído definitivamente')[0]).toMatchObject(
      {
        emails_da_fila: 0,
        avisos_da_fila: null,
        eventos_da_fila: 0,
        historico_das_rotinas: 0,
        historico_da_coleta: 0,
        caches: 0,
      },
    );

    // A conexão inteira fora: a exclusão não espera cada fila; uma linha só no log.
    const second = await createClient({ name: 'Outro Cliente Que Sai' });
    const redis = getRedis();
    const status = redis.status;
    Object.defineProperty(redis, 'status', { value: 'end', configurable: true, writable: true });
    try {
      await eraseClient(second.id, { causerId: owner.id, logger: capture.logger });
    } finally {
      redis.status = status;
    }
    expect(await getDb().select().from(clients).where(eq(clients.id, second.id))).toEqual([]);
    // A linha diz tudo o que ficou (e-mails, pedidos de nova senha, avisos, eventos do Instagram,
    // histórico das rotinas e da coleta de métricas, caches e registro de eventos das filas), o que
    // acontece com isso e o que fazer (revisão E5, LOG-REDIS-FORA-TEXTO; revisão E6 e rodada 1).
    expect(
      capture.withMessage(
        'Exclusão LGPD: os e-mails, os pedidos de nova senha, os avisos no aparelho, os eventos do Instagram, o histórico das rotinas e da coleta de métricas e os caches que citam o cliente (também os concluídos e o registro de eventos das filas) não saíram do Redis (Redis fora). Os e-mails e avisos dele não serão enviados (o worker os descarta e limpa os dados do job); os eventos do Instagram são registrados como de conta desconhecida; os falhos e concluídos saem sozinhos em até 14 dias, os caches em até 1 hora, e o registro de eventos das filas, pela quantidade ou na próxima exclusão. Confira em Configurações → Saúde do sistema se a fila voltou a responder (docker compose ps redis); não há mais nada a fazer',
      ),
    ).toMatchObject([{ client_id: second.id }]);
    expect(capture.withMessage('Exclusão LGPD: cliente excluído definitivamente')[1]).toMatchObject(
      {
        emails_da_fila: null,
        avisos_da_fila: null,
        eventos_da_fila: null,
        historico_das_rotinas: null,
        historico_da_coleta: null,
        caches: null,
      },
    );
    expect(capture.text()).not.toContain('Cliente Que Sai');
  });

  it('"Tentar de novo" num job falho de cliente excluído termina limpo: o PDF diz que não é mais necessário e só sai da lista; a miniatura volta à fila e termina sem gravar nada (sem 500, sem laço, sem arquivo ou linha recriados)', async () => {
    await obliterateQueues(QUEUE_NAMES);
    const owner = await createUser({ role: RoleName.Owner });
    const client = await createClient({ name: 'Cliente com Job Falho' });
    await createSocialAccount({ clientId: client.id });
    const month = '2026-11';
    const request = await withTransaction(async (tx) => {
      await lockReportMonth(tx, client.id, month);
      return (
        await openReportRequest(tx, {
          clientId: client.id,
          month,
          requestedBy: null,
          send: false,
          now: new Date(),
        })
      ).request;
    });
    const original = `clients/${client.id}/midia/original.jpg`;
    await mkdir(path.dirname(path.join(storage.root(), original)), { recursive: true });
    await writeFile(path.join(storage.root(), original), await jpeg(320, 400));
    const asset = await createMediaAsset({
      clientId: client.id,
      localPath: original,
      processingStatus: MediaProcessingStatus.Pending,
    });
    const neverRender: PdfRenderer = {
      async render() {
        throw new Error('Chromium caiu');
      },
    };
    const [pdfJob, thumbJob] = await createFailedJobs([
      {
        name: JobName.GenerateMonthlyReport,
        payload: {
          clientId: client.id,
          month,
          send: false,
          requestId: request.id,
          generatedBy: null,
        },
        before: (data, context) =>
          runGenerateMonthlyReport(data as never, {
            logger: context.logger,
            renderer: neverRender,
          }),
      },
      {
        name: JobName.GenerateMediaDerivatives,
        payload: { assetId: asset.id },
        message: 'disco cheio',
      },
    ]);

    await eraseClient(client.id, { causerId: owner.id });

    const ctx = await contextFor(owner);
    const pdfRetry = await retryFailedJob(ctx, { ref: `${QueueName.Reports}:${pdfJob?.id}` });
    expect(pdfRetry.message).toBe(
      `Job generate-monthly-report (${pdfJob?.id}) devolvido à fila reports, mas o PDF desse mês já foi pedido de novo ou não é mais necessário: ele só sai desta lista. Acompanhe o PDF em Relatórios ("Gerar PDF" pede outro).`,
    );
    const thumbRetry = await retryFailedJob(ctx, { ref: `${QueueName.Default}:${thumbJob?.id}` });
    expect(thumbRetry.message).toContain('devolvido à fila default');

    handle = await startWorker({
      processors: {
        [JobName.GenerateMonthlyReport]: (data, context) =>
          runGenerateMonthlyReport(data, { logger: context.logger, renderer: neverRender }),
        [JobName.GenerateMediaDerivatives]: (data, context) =>
          generateMediaDerivatives(data.assetId, context.logger),
      },
      schedulers: [],
      queues: [QueueName.Reports, QueueName.Default],
    });
    await vi.waitFor(
      async () => {
        const reportsJob = await getQueue(QueueName.Reports).getJob(String(pdfJob?.id));
        const defaultJob = await getQueue(QueueName.Default).getJob(String(thumbJob?.id));
        expect(reportsJob?.returnvalue).toBe('skipped');
        expect(defaultJob?.returnvalue).toBe('skipped');
      },
      { timeout: 10_000, interval: 50 },
    );
    expect(await getQueue(QueueName.Reports).getFailedCount()).toBe(0);
    expect(await getQueue(QueueName.Default).getFailedCount()).toBe(0);
    expect(await getDb().select().from(reports).where(eq(reports.clientId, client.id))).toEqual([]);
    expect(await getDb().select().from(mediaAssets).where(eq(mediaAssets.id, asset.id))).toEqual(
      [],
    );
    expect(await filesUnder(`clients/${client.id}`)).toBe(0);
    expect(
      (await getDb().execute(sql`select count(*)::int as n from clients where id = ${client.id}`))
        .rows[0],
    ).toEqual({ n: 0 });
  });
});
