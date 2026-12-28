import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, getPool } from '@/server/db/client';
import { ensureRuntimeRole } from '@/server/db/runtime-role';
import { clientUser, users } from '@/server/db/schema';
import { getEnv, resetEnvCache } from '@/server/lib/env';
import {
  approveAllPending,
  decideByMagicLink,
  decideFromPortal,
} from '@/server/modules/approvals/actions/decide';
import {
  issuePersonApprovalLink,
  reissueApprovalLink,
} from '@/server/modules/approvals/actions/links';
import {
  removeApprovalGuest,
  saveApprovalGuest,
  setMemberApprovalRole,
} from '@/server/modules/approvals/actions/people';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { changeUserRole } from '@/server/modules/users/actions/change-user-role';
import { setUserModules } from '@/server/modules/users/actions/set-user-modules';
import { AppModule, ApprovalRole, ApprovalStatus, PostStatus, RoleName } from '@/shared/enums';
import { APPROVAL_ROLE_MESSAGES } from '@/shared/rules/approval-roles';
import {
  approvalScenario,
  approvalsOf,
  linksOf,
  readyPost,
  reloadPost,
  tokenOf,
} from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { quoteIdent, resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { createApprovalGuest } from '../../helpers/fase5';
import { holdLock, settle, sqlState, waitForLockWaiters } from '../../helpers/locks';
import { useInlineMail } from '../../helpers/mail';

/**
 * Corridas da trilha A1 (ESPEC-FASE-5, A.8 e revisão adversarial): a decisão pelo link e pelo
 * portal contra a troca de papel na aprovação (`setMemberApprovalRole`), a troca do papel da conta
 * (`changeUserRole`) e a troca de módulos (`setUserModules`). A ordem global é posts → users →
 * client_user → approval_guests → approval_links → approvals: ninguém cai em impasse (`40P01`), e
 * quem chega depois já lê o estado novo (a decisão não vale; a troca revoga o link). Por fim, o
 * fluxo inteiro com o papel de runtime do banco (sem superusuário, só DML).
 */

function noDeadlock(label: string, result: { ok: boolean; error?: unknown }): void {
  if (!result.ok) {
    expect(sqlState(result.error), `${label}: ${String(result.error)}`).not.toBe('40P01');
  }
}

async function scenario() {
  const s = await approvalScenario();
  const approver = s.approver;
  if (approver === undefined || s.ctx.approver === null) {
    throw new Error('cenário sem aprovador');
  }
  const owner = await createUser({ role: RoleName.Owner });
  const ownerCtx = await contextFor(owner);
  const post = await readyPost(s.client.id, s.account.id, { caption: 'Post da corrida' });
  const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid });
  const issued = sent.links.find((link) => link.recipientEmail === approver.email);
  const [link] = (await linksOf(post)).filter((row) => row.recipientEmail === approver.email);
  if (issued === undefined || link === undefined) {
    throw new Error('o envio não emitiu o link do aprovador');
  }
  return {
    ...s,
    approver,
    approverCtx: s.ctx.approver,
    owner,
    ownerCtx,
    post,
    link,
    token: tokenOf(issued.url),
  };
}

const withoutApprovals = { mode: 'custom', modules: [AppModule.Conteudo], expected: '*' };

async function approvalRoleOf(clientId: number, userId: number) {
  const [row] = await getDb()
    .select({ approvalRole: clientUser.approvalRole, role: clientUser.role })
    .from(clientUser)
    .where(and(eq(clientUser.clientId, clientId), eq(clientUser.userId, userId)));
  return row;
}

describe('decisão × troca de papel e de módulos, sem impasse (A.8)', () => {
  useInlineMail();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('a decisão chega primeiro e segura as pessoas: changeUserRole e setUserModules esperam, ninguém cai em 40P01, e depois o link cai', async () => {
    const s = await scenario();
    // A decisão trava o post e as pessoas (FOR SHARE) e para no link, seguro por fora.
    const hold = await holdLock('select id from approval_links where id = $1 for update', [
      s.link.id,
    ]);
    const deciding = settle(
      decideByMagicLink(s.token, { postUlid: s.post.ulid, decision: ApprovalStatus.Approved }),
    );
    await waitForLockWaiters(1);
    const roleChange = settle(
      changeUserRole(s.ownerCtx, s.approver.ulid, { role: RoleName.ClientViewer }),
    );
    await waitForLockWaiters(2);
    const modulesChange = settle(setUserModules(s.ownerCtx, s.approver.ulid, withoutApprovals));
    await waitForLockWaiters(3);
    await hold.release();
    const [decided, role, modules] = await Promise.all([deciding, roleChange, modulesChange]);
    noDeadlock('decisão', decided);
    noDeadlock('changeUserRole', role);
    noDeadlock('setUserModules', modules);
    expect(decided.ok).toBe(true);
    expect(role.ok).toBe(true);
    expect(modules.ok).toBe(true);
    expect((await reloadPost(s.post)).status).toBe(PostStatus.Approved);
    expect((await approvalRoleOf(s.client.id, s.approver.id))?.role).toBe(RoleName.ClientViewer);
    const [account] = await getDb().select().from(users).where(eq(users.id, s.approver.id));
    expect(account?.modules).toEqual([AppModule.Conteudo]);
  });

  it('a troca chega primeiro (a decisão espera o post): a decisão lê o papel novo e não vale', async () => {
    const s = await scenario();
    const hold = await holdLock('select id from posts where id = $1 for update', [s.post.id]);
    const deciding = settle(
      decideByMagicLink(s.token, { postUlid: s.post.ulid, decision: ApprovalStatus.Approved }),
    );
    await waitForLockWaiters(1);
    await changeUserRole(s.ownerCtx, s.approver.ulid, { role: RoleName.ClientViewer });
    await setUserModules(s.ownerCtx, s.approver.ulid, withoutApprovals);
    await hold.release();
    const decided = await deciding;
    noDeadlock('decisão', decided);
    expect(decided.ok).toBe(false);
    expect([403, 410]).toContain((decided as { error: { status?: number } }).error.status);
    expect((await approvalsOf(s.post)).map((row) => row.status)).toEqual([ApprovalStatus.Pending]);
  });

  it('decisão × setMemberApprovalRole: nas duas ordens, sem 40P01; quem chega depois lê o estado novo', async () => {
    // 1) A decisão segura as pessoas; o rebaixamento espera e revoga depois.
    const first = await scenario();
    const hold = await holdLock('select id from approval_links where id = $1 for update', [
      first.link.id,
    ]);
    const deciding = settle(
      decideByMagicLink(first.token, {
        postUlid: first.post.ulid,
        decision: ApprovalStatus.Approved,
      }),
    );
    await waitForLockWaiters(1);
    const demoting = settle(
      setMemberApprovalRole(first.ownerCtx, {
        clientUlid: first.client.ulid,
        userUlid: first.approver.ulid,
        role: ApprovalRole.Reviewer,
        receivesEmail: 'default',
      }),
    );
    await waitForLockWaiters(2);
    await hold.release();
    const [decided, demoted] = await Promise.all([deciding, demoting]);
    noDeadlock('decisão', decided);
    noDeadlock('rebaixamento', demoted);
    expect(decided.ok && demoted.ok).toBe(true);
    expect((await reloadPost(first.post)).status).toBe(PostStatus.Approved);

    // 2) O rebaixamento chega antes (a decisão espera o post): a decisão é recusada.
    await resetDb();
    const second = await scenario();
    const holdPost = await holdLock('select id from posts where id = $1 for update', [
      second.post.id,
    ]);
    const late = settle(
      decideByMagicLink(second.token, {
        postUlid: second.post.ulid,
        decision: ApprovalStatus.Approved,
      }),
    );
    await waitForLockWaiters(1);
    await setMemberApprovalRole(second.ownerCtx, {
      clientUlid: second.client.ulid,
      userUlid: second.approver.ulid,
      role: ApprovalRole.Follower,
      receivesEmail: 'default',
    });
    await holdPost.release();
    const refused = await late;
    noDeadlock('decisão', refused);
    expect(refused.ok).toBe(false);
    expect((await reloadPost(second.post)).status).toBe(PostStatus.AwaitingClient);
  });

  it('remover a pessoa sem conta × "Gerar link para ela": quem chega depois não emite link que valha', async () => {
    const s = await scenario();
    const guest = await createApprovalGuest({
      clientId: s.client.id,
      name: 'Dra. Helena',
      email: 'helena@clinica.test',
    });
    // A remoção trava a linha da pessoa; o link da pessoa espera nas pessoas (FOR SHARE).
    const holdGuest = await holdLock([
      ['select id from approval_guests where id = $1 for update', [guest.id]],
    ]);
    const issuing = settle(
      issuePersonApprovalLink(s.ctx.gestor, { postUlid: s.post.ulid, personUlid: guest.ulid }),
    );
    await waitForLockWaiters(1);
    await holdGuest.release();
    const issued = await issuing;
    noDeadlock('link da pessoa', issued);
    expect(issued.ok).toBe(true);
    // A remoção que vem depois revoga o link que acabou de sair.
    const removed = await removeApprovalGuest(s.ownerCtx, { guestUlid: guest.ulid });
    expect(removed.revoked).toBeGreaterThanOrEqual(1);
    if (!issued.ok) throw new Error('sem link');
    await expect(
      decideByMagicLink(tokenOf(issued.value.link.url), {
        postUlid: s.post.ulid,
        decision: ApprovalStatus.Approved,
      }),
    ).rejects.toMatchObject({ status: 410 });
  });

  it('reemitir × rebaixar ao mesmo tempo: sem 40P01 e o link novo não decide', async () => {
    const s = await scenario();
    const hold = await holdLock('select id from posts where id = $1 for update', [s.post.id]);
    const reissuing = settle(reissueApprovalLink(s.ctx.gestor, { linkUlid: s.link.ulid }));
    await waitForLockWaiters(1);
    const demoting = settle(
      setMemberApprovalRole(s.ownerCtx, {
        clientUlid: s.client.ulid,
        userUlid: s.approver.ulid,
        role: ApprovalRole.Reviewer,
        receivesEmail: 'default',
      }),
    );
    const demoted = await demoting;
    await hold.release();
    const reissued = await reissuing;
    noDeadlock('reemissão', reissued);
    noDeadlock('rebaixamento', demoted);
    expect(demoted.ok).toBe(true);
    if (reissued.ok) {
      // A reemissão leu o papel novo: o link sai só para comentar.
      expect(reissued.value.link.accessLabel).toBe('Só comenta');
    }
    expect((await reloadPost(s.post)).status).toBe(PostStatus.AwaitingClient);
  });
});

describe('portal e fila: o papel de agora vale (A.6)', () => {
  useInlineMail();
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('rebaixado com a tela aberta: decidir pelo portal é 403 com o que fazer, nada gravado', async () => {
    const s = await scenario();
    const staleCtx = s.approverCtx;
    await setMemberApprovalRole(s.ownerCtx, {
      clientUlid: s.client.ulid,
      userUlid: s.approver.ulid,
      role: ApprovalRole.Reviewer,
      receivesEmail: 'default',
    });
    await expect(
      decideFromPortal(staleCtx, {
        postUlid: s.post.ulid,
        decision: ApprovalStatus.Approved,
        expectedVersion: s.post.currentVersion,
      }),
    ).rejects.toMatchObject({ status: 403, message: APPROVAL_ROLE_MESSAGES.portalNoLongerDecides });
    expect((await approvalsOf(s.post)).map((row) => row.status)).toEqual([ApprovalStatus.Pending]);
  });

  it('"Aprovar todos" de quem acompanha não aprova nada (com a tela velha ou nova)', async () => {
    const s = await scenario();
    const staleCtx = s.approverCtx;
    await setMemberApprovalRole(s.ownerCtx, {
      clientUlid: s.client.ulid,
      userUlid: s.approver.ulid,
      role: ApprovalRole.Follower,
      receivesEmail: 'default',
    });
    const stale = await approveAllPending(staleCtx, {
      items: [{ postUlid: s.post.ulid, version: s.post.currentVersion }],
    });
    expect(stale.approved).toBe(0);
    const [account] = await getDb().select().from(users).where(eq(users.id, s.approver.id));
    if (account === undefined) throw new Error('sem conta');
    const fresh = await approveAllPending(await contextFor(account), {});
    expect(fresh.approved).toBe(0);
    expect((await reloadPost(s.post)).status).toBe(PostStatus.AwaitingClient);
  });

  it('owner e admin continuam decidindo pela fila (cliente não médico)', async () => {
    const s = await scenario();
    const admin = await createUser({ role: RoleName.Admin });
    await decideFromPortal(await contextFor(admin), {
      postUlid: s.post.ulid,
      decision: ApprovalStatus.ChangesRequested,
      note: 'Troque a foto',
      expectedVersion: s.post.currentVersion,
    });
    expect((await reloadPost(s.post)).status).toBe(PostStatus.ChangesRequested);
    const other = await readyPost(s.client.id, s.account.id, { caption: 'Segundo' });
    await submitPostForApproval(s.ctx.gestor, { postUlid: other.ulid });
    const result = await approveAllPending(s.ownerCtx, {});
    expect(result.approved).toBe(1);
    expect((await reloadPost(other)).status).toBe(PostStatus.Approved);
  });

  it('agência sem o módulo Aprovações (lista de módulos) não decide pela fila nem aprova todos', async () => {
    const s = await scenario();
    const admin = await createUser({
      role: RoleName.Admin,
      modules: [AppModule.Clientes, AppModule.Conteudo],
    });
    const ctx = await contextFor(admin);
    await expect(
      decideFromPortal(ctx, { postUlid: s.post.ulid, decision: ApprovalStatus.Approved }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(approveAllPending(ctx, {})).rejects.toMatchObject({ status: 403 });
  });
});

describe('papel de runtime do banco (sem superusuário, só DML)', () => {
  useInlineMail();
  const tag = `${process.pid}_${randomBytes(3).toString('hex')}`;
  const createdRoles: string[] = [];

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  afterAll(async () => {
    for (const role of createdRoles) {
      await getPool()
        .query(`drop role if exists ${quoteIdent(role)}`)
        .catch(() => undefined);
    }
  });

  it('pessoas sem conta, troca de papel (com revogação e auditoria), envio por papel e decisão com as travas FOR SHARE', async () => {
    const s = await scenario();
    const user = `rjt_a1_${tag}`;
    createdRoles.push(user);
    const url = new URL(getEnv().DATABASE_URL);
    url.username = encodeURIComponent(user);
    url.password = encodeURIComponent(randomBytes(12).toString('hex'));
    const runtimeUrl = url.toString();
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);

    vi.stubEnv('DATABASE_URL', runtimeUrl);
    resetEnvCache();
    try {
      const [{ current_user: current } = { current_user: '' }] = (
        await getPool().query<{ current_user: string }>('select current_user')
      ).rows;
      expect(current).toBe(user);

      const added = await saveApprovalGuest(s.ownerCtx, {
        clientUlid: s.client.ulid,
        name: 'Dra. Helena',
        email: 'helena@clinica.test',
        role: ApprovalRole.Decider,
        receivesEmail: true,
      });
      await saveApprovalGuest(s.ownerCtx, {
        clientUlid: s.client.ulid,
        guestUlid: added.guestUlid,
        name: 'Dra. Helena',
        email: 'helena@clinica.test',
        role: ApprovalRole.Decider,
        receivesEmail: true,
        phone: '81999990000',
      });
      const demoted = await setMemberApprovalRole(s.ownerCtx, {
        clientUlid: s.client.ulid,
        userUlid: s.approver.ulid,
        role: ApprovalRole.Reviewer,
        receivesEmail: 'default',
      });
      expect(demoted.revoked).toBe(1);

      const post = await readyPost(s.client.id, s.account.id, { caption: 'Pelo papel do app' });
      const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid });
      const helena = sent.links.find((link) => link.recipientEmail === 'helena@clinica.test');
      if (helena === undefined) throw new Error('sem link da Dra. Helena');
      const person = await issuePersonApprovalLink(s.ctx.gestor, {
        postUlid: post.ulid,
        personUlid: added.guestUlid,
      });
      await decideByMagicLink(tokenOf(person.link.url), {
        postUlid: post.ulid,
        decision: ApprovalStatus.Approved,
      });
      const removed = await removeApprovalGuest(s.ownerCtx, { guestUlid: added.guestUlid });
      expect(removed.message).toBe(APPROVAL_ROLE_MESSAGES.guestRemoved('Dra. Helena'));
      expect((await reloadPost(post)).status).toBe(PostStatus.Approved);
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
    }
    expect((await approvalRoleOf(s.client.id, s.approver.id))?.approvalRole).toBe(
      ApprovalRole.Reviewer,
    );
  });
});
