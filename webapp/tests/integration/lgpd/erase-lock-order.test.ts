import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { approvals, clients, posts } from '@/server/db/schema';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { eraseClient } from '@/server/modules/lgpd/erase';
import { approvalScenario, readyPost } from '../../helpers/approvals';
import { resetDb, resetRedis } from '../../helpers/db';
import { holdLock, settle, sqlState, waitForLockWaiters } from '../../helpers/locks';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';

/**
 * Ordem das travas da exclusão definitiva (ARQUITETURA §30 e §21): as linhas do cliente que os
 * casos de uso travam (o post primeiro) antes da linha do cliente. Cada teste enfileira as
 * transações numa ordem exata — uma conexão à parte segura uma trava e `waitForLockWaiters` espera
 * os casos de uso pararem nela — e confere que nenhum cai em impasse (`40P01`).
 */

setupTemporaryStorage('rj-erase-locks-');

describe('exclusão definitiva: ordem das travas', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('exclusão × "Enviar para aprovação" do mesmo cliente ao mesmo tempo: sem impasse; o cliente sai e o envio que chegou depois recebe "não existe" (o post antes do cliente, a ordem dos casos de uso)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id, { caption: 'Post da corrida' });
    if (s.approver === undefined) {
      throw new Error('cenário sem aprovador');
    }
    // Segura o aprovador (usuário do portal só deste cliente): a exclusão para nele, já com o
    // que travou antes; o envio chega e trava o post, depois grava o pedido (que aponta para o
    // cliente).
    const hold = await holdLock('select id from users where id = $1 for update', [s.approver.id]);
    const erase = settle(eraseClient(s.client.id, { causerId: null }));
    await waitForLockWaiters(1);
    const submit = settle(
      submitPostForApproval(
        s.ctx.gestor,
        { postUlid: post.ulid },
        new Date('2026-03-10T15:00:00Z'),
      ),
    );
    await waitForLockWaiters(2);
    await hold.release();
    const [erased, submitted] = await Promise.all([erase, submit]);

    for (const result of [erased, submitted]) {
      if (!result.ok) {
        expect(sqlState(result.error), String(result.error)).not.toBe('40P01');
      }
    }
    expect(erased.ok, String(!erased.ok && erased.error)).toBe(true);
    expect(submitted).toMatchObject({ ok: false, error: { status: 404 } });
    const db = getDb();
    expect(await db.select().from(clients).where(eq(clients.id, s.client.id))).toEqual([]);
    expect(await db.select().from(posts).where(eq(posts.id, post.id))).toEqual([]);
    expect(await db.select().from(approvals)).toEqual([]);
  });
});
