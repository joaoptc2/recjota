import { beforeEach, describe, expect, it } from 'vitest';
import { systemContext } from '@/server/authz/context';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { reapplyRevocations } from '@/server/modules/publishing/restore-guard';
import { changeUserRole } from '@/server/modules/users/actions/change-user-role';
import { unlinkUserFromClient } from '@/server/modules/users/actions/client-membership';

import { RoleName } from '@/shared/enums';
import { membershipKey, NO_REVOKED_ACCESS } from '@/shared/rules/restore-guard';
import { approvalScenario, linksOf, readyPost } from '../../helpers/approvals';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { holdLock, settle, sqlState, waitForLockWaiters } from '../../helpers/locks';
import { useInlineMail } from '../../helpers/mail';

/**
 * Ordem das travas do `posts:after-restore` (ARQUITETURA §21 e §32): a trava dos proprietários, as
 * pessoas, os acessos a cliente e só então os links — a ordem do "Remover acesso" e do "Desativar",
 * que travam a pessoa ou o acesso antes de revogar os links dela. Cada teste enfileira as transações
 * numa ordem exata (uma conexão à parte segura uma trava; `waitForLockWaiters` espera as duas
 * pararem nela) e confere que nenhuma cai em impasse (`40P01`) — o web ligado antes da hora, com
 * alguém mexendo na equipe enquanto a lista é aplicada.
 */

const NOW = new Date('2026-12-05T10:00:00Z');
const LATER = new Date('2026-12-05T10:05:00Z');

async function sentToApprover() {
  const s = await approvalScenario();
  if (s.approver === undefined) {
    throw new Error('cenário sem aprovador');
  }
  const owner = await createUser({ name: 'Olga Dona', role: RoleName.Owner });
  const post = await readyPost(s.client.id, s.account.id, { caption: 'Post da corrida' });
  await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
  const link = (await linksOf(post)).find((row) => row.recipientEmail === s.approver?.email);
  if (link === undefined) {
    throw new Error('o envio não emitiu o link do aprovador');
  }
  return { ...s, approver: s.approver, owner, ownerCtx: await contextFor(owner), link };
}

function noDeadlock(result: { ok: boolean; error?: unknown }): void {
  if (!result.ok) {
    expect(sqlState(result.error), String(result.error)).not.toBe('40P01');
  }
}

describe('posts:after-restore: ordem das travas (pessoas e acessos antes dos links)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('after-restore × "Remover acesso" do mesmo aprovador ao mesmo tempo: sem impasse; os dois terminam e o link fica revogado', async () => {
    const s = await sentToApprover();
    const revoked = {
      ...NO_REVOKED_ACCESS,
      approvalLinks: [s.link.ulid],
      memberships: [membershipKey(s.approver.ulid, s.client.ulid)],
    };
    // Segura o acesso do aprovador ao cliente: o "Remover acesso" para nele; o after-restore
    // chega depois.
    const hold = await holdLock(
      'select id from client_user where client_id = $1 and user_id = $2 for update',
      [s.client.id, s.approver.id],
    );
    const unlink = settle(unlinkUserFromClient(s.ownerCtx, s.client.ulid, s.approver.ulid, LATER));
    await waitForLockWaiters(1);
    const reapply = settle(reapplyRevocations(systemContext(), revoked, LATER));
    await waitForLockWaiters(2);
    await hold.release();
    const [unlinked, reapplied] = await Promise.all([unlink, reapply]);

    noDeadlock(unlinked);
    noDeadlock(reapplied);
    expect(unlinked.ok, String(!unlinked.ok && unlinked.error)).toBe(true);
    expect(reapplied.ok, String(!reapplied.ok && reapplied.error)).toBe(true);
    const link = (await linksOf({ id: s.link.postId ?? 0 })).find((row) => row.id === s.link.id);
    expect(link?.revokedAt).not.toBeNull();
  });

  it('after-restore × "Mudar papel" do mesmo aprovador ao mesmo tempo: sem impasse (a trava dos proprietários, do "Desativar" e do "Mudar papel", vem antes de tudo)', async () => {
    const s = await sentToApprover();
    const revoked = {
      ...NO_REVOKED_ACCESS,
      approvalLinks: [s.link.ulid],
      people: [s.approver.ulid],
    };
    // Segura o aprovador: o "Mudar papel" para nele (já com a trava dos proprietários); o
    // after-restore chega depois.
    const hold = await holdLock('select id from users where id = $1 for update', [s.approver.id]);
    const change = settle(
      changeUserRole(s.ownerCtx, s.approver.ulid, { role: RoleName.ClientViewer }, LATER),
    );
    await waitForLockWaiters(1);
    const reapply = settle(reapplyRevocations(systemContext(), revoked, LATER));
    await waitForLockWaiters(2);
    await hold.release();
    const [changed, reapplied] = await Promise.all([change, reapply]);

    noDeadlock(changed);
    noDeadlock(reapplied);
    expect(changed.ok, String(!changed.ok && changed.error)).toBe(true);
    expect(reapplied.ok, String(!reapplied.ok && reapplied.error)).toBe(true);
  });
});
