import { access, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { excluirCliente } from '@/app/_actions/clients';
import { getDb, getPool, withTransaction } from '@/server/db/client';
import {
  activityLog,
  clients,
  clientUser,
  invitations,
  MorphType,
  mediaAssets,
  notifications,
  passwordResetTokens,
  posts,
  pushSubscriptions,
  reports,
  sessions,
  users,
} from '@/server/db/schema';
import {
  getQueue,
  getRedis,
  JobName,
  QUEUE_NAMES,
  QueueName,
  whenRedisReady,
} from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import { ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { takeFlash } from '@/server/lib/flash';
import { logger } from '@/server/lib/logger';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { remindPendingApprovals } from '@/server/modules/approvals/reminders';
import { deleteClientData } from '@/server/modules/lgpd/actions/delete-client-data';
import { eraseClient, sweepOrphanClientFolders } from '@/server/modules/lgpd/erase';
import { deleteClientDataAction } from '@/server/modules/lgpd/form-actions';
import { cleanupTemporaryMedia, generateMediaDerivatives } from '@/server/modules/media/jobs';
import { runGenerateMonthlyReport } from '@/server/modules/reports/generation';
import { dispatchMonthlyReports } from '@/server/modules/reports/monthly';
import type { PdfRenderer } from '@/server/modules/reports/pdf';
import { lockReportMonth, openReportRequest } from '@/server/modules/reports/records';
import {
  FailedJobGoneError,
  retryFailedJob,
} from '@/server/modules/system/actions/retry-failed-job';
import { inviteUser } from '@/server/modules/users/actions/invite-user';
import { localStorage } from '@/server/storage';
import { MediaProcessingStatus, RoleName, UserType } from '@/shared/enums';
import { CLIENT_ROUTES, withPanelNotice } from '@/shared/panel-notices';
import { clientErasedMessage, LGPD_MESSAGES } from '@/shared/rules/lgpd';
import { startWorker, type WorkerHandle } from '@/worker/main';
import { approvalScenario, readyPost } from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import {
  attachUserToClient,
  createApproval,
  createClient,
  createInvitation,
  createMediaAsset,
  createPost,
  createSocialAccount,
  createUser,
} from '../../helpers/factories';
import { createCompletedJobs, createFailedJobs, obliterateQueues } from '../../helpers/failed-jobs';
import { seedClientWithEverything } from '../../helpers/lgpd';
import { captureLogger } from '../../helpers/log-capture';
import { jpeg, setupTemporaryStorage, signIn } from '../../helpers/media';
import { redirectTarget, resetFakeRequest } from '../../helpers/next';
import { subscribeDevice, useVapidKeys } from '../../helpers/push';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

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

async function eraseEvents() {
  return getDb().select().from(activityLog).where(eq(activityLog.event, 'erase'));
}

describe('exclusão definitiva do cliente (LGPD)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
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
    expect(result.lines).toContain(
      'Cliente B: cliente excluído ou arquivado durante o envio; nada a enviar.',
    );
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

  it('jobs concluídos do cliente excluído (aviso no aparelho, e-mail e evento do Instagram, que o histórico guarda até 24 h com o nome e a legenda) saem do Redis junto; os do outro cliente ficam (revisão E5, LGPD-RESTO-NA-FILA)', async () => {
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
    // Concluídos, os jobs continuam no Redis com o payload (o histórico padrão guarda 24 h).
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
    expect(
      capture.withMessage(
        'Exclusão LGPD: os avisos no aparelho do cliente não saíram da fila (Redis fora); confira os jobs falhados na Saúde do sistema',
      ),
    ).toHaveLength(1);
    expect(capture.withMessage('Exclusão LGPD: cliente excluído definitivamente')[0]).toMatchObject(
      { emails_da_fila: 0, avisos_da_fila: null, eventos_da_fila: 0 },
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
    // A linha diz tudo o que ficou (e-mails, pedidos de nova senha, avisos e eventos do
    // Instagram), o que acontece com isso e o que fazer (revisão E5, LOG-REDIS-FORA-TEXTO).
    expect(
      capture.withMessage(
        'Exclusão LGPD: os e-mails, os pedidos de nova senha, os avisos no aparelho e os eventos do Instagram do cliente não saíram do Redis (Redis fora). Os e-mails e avisos dele não serão enviados (o worker os descarta e limpa os dados do job); os eventos do Instagram são registrados como de conta desconhecida; os falhos e concluídos saem sozinhos em até 14 dias. Confira em Configurações → Saúde do sistema se a fila voltou a responder (docker compose ps redis); não há mais nada a fazer',
      ),
    ).toMatchObject([{ client_id: second.id }]);
    expect(capture.withMessage('Exclusão LGPD: cliente excluído definitivamente')[1]).toMatchObject(
      { emails_da_fila: null, avisos_da_fila: null, eventos_da_fila: null },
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
