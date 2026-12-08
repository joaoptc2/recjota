import { beforeEach, describe, expect, it } from 'vitest';
import { getPool } from '@/server/db/client';
import { decideByMagicLink } from '@/server/modules/approvals/actions/decide';
import { reissueApprovalLink } from '@/server/modules/approvals/actions/links';
import { submitPostForApproval } from '@/server/modules/approvals/actions/submit';
import { remindPendingApprovals } from '@/server/modules/approvals/reminders';
import { ApprovalStatus, PostStatus } from '@/shared/enums';
import {
  approvalScenario,
  approvalsOf,
  linksOf,
  readyPost,
  reloadPost,
  tokenOf,
} from '../../helpers/approvals';
import { resetDb, resetRedis } from '../../helpers/db';
import { holdLock, settle, sqlState, waitForLockWaiters } from '../../helpers/locks';
import { mailsTo, useInlineMail } from '../../helpers/mail';

/**
 * Ordem das travas no módulo de aprovação (ARQUITETURA, seção 21): todo caso
 * de uso trava **post → link → pedido**, a ordem da decisão. Cada teste
 * enfileira as transações numa ordem exata (uma conexão à parte segura uma
 * trava; `waitForLockWaiters` espera os casos de uso pararem nela) e confere
 * que nenhum dos dois cai em impasse (`40P01`): antes, o lembrete travava o
 * pedido e depois o post (pela chave estrangeira do link novo), e a
 * reemissão travava o link e depois o post — o Postgres abortava um deles,
 * e a decisão do cliente virava a mensagem genérica de erro.
 */

const NOW = new Date('2026-03-10T15:00:00.000Z');
const HOUR = 60 * 60 * 1000;
/** 30 h depois do envio (prazo de 48 h): o prazo vence em 18 h, dentro da janela do lembrete. */
const LATER = new Date(NOW.getTime() + 30 * HOUR);

async function sentPost() {
  const s = await approvalScenario();
  const post = await readyPost(s.client.id, s.account.id, { caption: 'Post da corrida' });
  const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
  const [link] = await linksOf(post);
  if (link === undefined || sent.links[0] === undefined) {
    throw new Error('o envio não emitiu link');
  }
  return { ...s, post, link, token: tokenOf(sent.links[0].url) };
}

function noDeadlock(result: { ok: boolean; error?: unknown }): void {
  if (!result.ok) {
    expect(sqlState(result.error), String(result.error)).not.toBe('40P01');
  }
}

describe('ordem das travas: post → link → pedido', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('reemitir × decidir pelo mesmo link: sem impasse; quem chega depois vê a decisão', async () => {
    const s = await sentPost();
    // Segura o post: a decisão para nele; a reemissão chega depois.
    const hold = await holdLock('select id from posts where id = $1 for update', [s.post.id]);
    const decision = settle(
      decideByMagicLink(s.token, { postUlid: s.post.ulid, decision: 'approved' }, LATER),
    );
    await waitForLockWaiters(1);
    const reissue = settle(reissueApprovalLink(s.ctx.gestor, { linkUlid: s.link.ulid }, LATER));
    await waitForLockWaiters(2);
    await hold.release();
    const [decided, reissued] = await Promise.all([decision, reissue]);

    noDeadlock(decided);
    noDeadlock(reissued);
    expect(decided.ok, String(!decided.ok && decided.error)).toBe(true);
    // A decisão passou na frente: não há mais pedido pendente para reemitir.
    expect(reissued).toMatchObject({ ok: false, error: { status: 409 } });
    expect((await reloadPost(s.post)).status).toBe(PostStatus.Approved);
    // A reemissão recusada não revogou o link usado na decisão.
    expect((await linksOf(s.post)).map((link) => link.revokedAt)).toEqual([null]);
  });

  it('lembrete × decidir, o lembrete na frente: sem impasse; o lembrete sai e a decisão vale', async () => {
    const s = await sentPost();
    // O lembrete para depois de travar o que trava (a configuração do cliente fica presa).
    const hold = await holdLock('lock table client_settings in access exclusive mode');
    const reminder = settle(remindPendingApprovals({ now: LATER }));
    await waitForLockWaiters(1);
    const decision = settle(
      decideByMagicLink(s.token, { postUlid: s.post.ulid, decision: 'approved' }, LATER),
    );
    await waitForLockWaiters(2);
    await hold.release();
    const [reminded, decided] = await Promise.all([reminder, decision]);

    noDeadlock(reminded);
    noDeadlock(decided);
    expect(reminded).toEqual({ ok: true, value: { reminded: 1, notifications: 1 } });
    expect(decided.ok, String(!decided.ok && decided.error)).toBe(true);
    const [approval] = await approvalsOf(s.post);
    expect(approval).toMatchObject({ status: ApprovalStatus.Approved, remindedAt: LATER });
  });

  it('lembrete × decidir, a decisão na frente: sem impasse; o lembrete vê a decisão e não manda nada', async () => {
    const s = await sentPost();
    // A decisão trava o post e para no link; o lembrete chega depois.
    const hold = await holdLock('select id from approval_links where id = $1 for update', [
      s.link.id,
    ]);
    const decision = settle(
      decideByMagicLink(s.token, { postUlid: s.post.ulid, decision: 'approved' }, LATER),
    );
    await waitForLockWaiters(1);
    const reminder = settle(remindPendingApprovals({ now: LATER }));
    await waitForLockWaiters(2);
    await hold.release();
    const [decided, reminded] = await Promise.all([decision, reminder]);

    noDeadlock(decided);
    noDeadlock(reminded);
    expect(decided.ok, String(!decided.ok && decided.error)).toBe(true);
    expect(reminded).toEqual({ ok: true, value: { reminded: 0, notifications: 0 } });
    const [approval] = await approvalsOf(s.post);
    expect(approval).toMatchObject({ status: ApprovalStatus.Approved, remindedAt: null });
    expect(
      mailsTo(s.approver?.email ?? '').filter((mail) => mail.subject.startsWith('Faltam')),
    ).toHaveLength(0);
  });

  it('lembrete × edição que confirma no meio: o post é relido travado e o link da versão morta não sai', async () => {
    const s = await sentPost();
    // A "edição" trava o post e grava a versão 2 (como o composer, que trava o post).
    const editor = await getPool().connect();
    try {
      await editor.query('begin');
      await editor.query('select id from posts where id = $1 for update', [s.post.id]);
      await editor.query('update posts set current_version = current_version + 1 where id = $1', [
        s.post.id,
      ]);
      const reminder = settle(remindPendingApprovals({ now: LATER }));
      await waitForLockWaiters(1);
      await editor.query('commit');
      expect(await reminder).toEqual({ ok: true, value: { reminded: 0, notifications: 0 } });
    } finally {
      editor.release();
    }
    expect(await linksOf(s.post)).toHaveLength(1);
    expect((await approvalsOf(s.post))[0]?.remindedAt).toBeNull();
  });

  it('um pedido que falha no lembrete não impede os outros daquela hora', async () => {
    const first = await sentPost();
    const second = await sentPost();
    // Falha forçada só na emissão do link do primeiro post (a ordem é pelo prazo: ele vem antes).
    const pool = getPool();
    await pool.query(`create or replace function rj_test_fail_link() returns trigger as $$
      begin raise exception 'falha forçada no teste'; end $$ language plpgsql`);
    await pool.query(
      `create trigger rj_test_fail_link before insert on approval_links for each row
       when (new.post_id = ${Number(first.post.id)}) execute function rj_test_fail_link()`,
    );
    try {
      expect(await remindPendingApprovals({ now: LATER })).toEqual({
        reminded: 1,
        notifications: 1,
      });
    } finally {
      await pool.query('drop trigger if exists rj_test_fail_link on approval_links');
      await pool.query('drop function if exists rj_test_fail_link()');
    }
    expect((await approvalsOf(first.post))[0]?.remindedAt).toBeNull();
    expect((await approvalsOf(second.post))[0]?.remindedAt).toEqual(LATER);
  });
});
