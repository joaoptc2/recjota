import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { approvals, clients, posts } from '@/server/db/schema';
import { getQueue, JobName, parseJobPayload, QueueName } from '@/server/jobs/queues';
import { schedulers, syncSchedulers } from '@/server/jobs/schedulers';
import { remindPendingApprovals } from '@/server/modules/approvals/reminders';
import { ApprovalStatus, RoleName } from '@/shared/enums';
import { processors } from '@/worker/processors';
import {
  approvalScenario,
  approvalsOf,
  linksOf,
  notificationsOf,
  readyPost,
} from '../../helpers/approvals';
import { resetDb, resetRedis } from '../../helpers/db';
import { createApproval, createUser } from '../../helpers/factories';
import { linkIn, mailsTo, useInlineMail } from '../../helpers/mail';

/**
 * Lembrete de prazo (`approvals:remind`, ApprovalFlowTest: lembrete único e
 * prazo distante; APROVACAO-061 a 064, 148, 156 a 158, 192 a 194, 293, 309).
 */

const NOW = new Date('2026-03-10T15:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

async function pending(dueInHours: number, options: { approvers?: number } = {}) {
  const s = await approvalScenario(options);
  const post = await readyPost(s.client.id, s.account.id, {
    state: 'awaitingClient',
    caption: 'Post do lembrete',
  });
  const approval = await createApproval({ post, dueAt: at(dueInHours) });
  return { ...s, post, approval };
}

describe('lembrete de prazo', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('prazo em 6 h: um lembrete com link novo; a segunda execução não repete (APROVACAO-224, 063)', async () => {
    const s = await pending(6);
    const first = await remindPendingApprovals({ now: NOW });
    expect(first).toEqual({ reminded: 1, notifications: 1 });
    const [mail] = mailsTo(s.approver?.email ?? '');
    expect(mail?.subject).toBe('Faltam poucas horas — Acme Café');
    // 21:00 UTC = 18:00 em São Paulo.
    expect(mail?.text).toContain('termina em 10/03/2026 18:00');
    expect(mail?.text).toContain('Post do lembrete');
    expect(mail?.text).toContain('fale com a equipe da agência');
    expect(mail?.text).not.toContain('responda este e-mail');
    const [link] = await linksOf(s.post);
    expect(link).toMatchObject({
      recipientEmail: s.approver?.email,
      createdBy: null,
      boundVersion: 1,
    });
    expect(linkIn(mail as NonNullable<typeof mail>, '/aprovar/').pathname).toMatch(
      /^\/aprovar\/\w{64}$/,
    );
    const [row] = await notificationsOf(s.approver?.id ?? 0);
    expect(row?.type).toBe('ApprovalDeadlineApproaching');
    expect(row?.data).toEqual({
      tipo: 'prazo_de_aprovacao',
      post_id: s.post.id,
      post_ulid: s.post.ulid,
      prazo: '2026-03-10T21:00:00+00:00',
    });
    expect((await approvalsOf(s.post))[0]?.remindedAt).toEqual(NOW);

    expect(await remindPendingApprovals({ now: at(1) })).toEqual({ reminded: 0, notifications: 0 });
    expect(mailsTo(s.approver?.email ?? '')).toHaveLength(1);
  });

  it('duas execuções simultâneas lembram uma vez só (idempotente)', async () => {
    const s = await pending(6, { approvers: 2 });
    const results = await Promise.all([
      remindPendingApprovals({ now: NOW }),
      remindPendingApprovals({ now: NOW }),
    ]);
    expect(results.reduce((sum, result) => sum + result.notifications, 0)).toBe(2);
    expect(mailsTo(s.approvers[0]?.email ?? '')).toHaveLength(1);
    expect(mailsTo(s.approvers[1]?.email ?? '')).toHaveLength(1);
    expect(await linksOf(s.post)).toHaveLength(2);
  });

  it('prazo distante (5 dias) ou vencido não recebe lembrete (APROVACAO-225, APROVACAO-062)', async () => {
    const far = await pending(5 * 24);
    expect(await remindPendingApprovals({ now: NOW })).toEqual({ reminded: 0, notifications: 0 });
    await getDb()
      .update(approvals)
      .set({ dueAt: at(-1) })
      .where(eq(approvals.id, far.approval.id));
    expect(await remindPendingApprovals({ now: NOW })).toEqual({ reminded: 0, notifications: 0 });
    expect(mailsTo(far.approver?.email ?? '')).toHaveLength(0);
  });

  it('janela do payload: 24 h por padrão, configurável; prazo de 24 h já nasce na janela (APROVACAO-309, APROVACAO-193)', async () => {
    const s = await pending(24);
    expect(await remindPendingApprovals({ now: NOW, hours: 12 })).toEqual({
      reminded: 0,
      notifications: 0,
    });
    expect(await remindPendingApprovals({ now: NOW })).toEqual({ reminded: 1, notifications: 1 });
    expect(mailsTo(s.approver?.email ?? '')).toHaveLength(1);
    expect(parseJobPayload(JobName.RemindPendingApprovals, {})).toEqual({ hours: 24 });
    expect(() => parseJobPayload(JobName.RemindPendingApprovals, { hours: 0 })).toThrow();
  });

  it('sem aprovador: marca o pedido e não envia nada (APROVACAO-063)', async () => {
    const s = await pending(6, { approvers: 0 });
    expect(await remindPendingApprovals({ now: NOW })).toEqual({ reminded: 1, notifications: 0 });
    expect((await approvalsOf(s.post))[0]?.remindedAt).toEqual(NOW);
  });

  it('decidido, post excluído, cliente arquivado ou versão antiga: pula sem marcar (APROVACAO-194, 293, 192)', async () => {
    const decided = await pending(6);
    await getDb()
      .update(approvals)
      .set({ status: ApprovalStatus.Approved })
      .where(eq(approvals.id, decided.approval.id));
    const deleted = await pending(6);
    await getDb().update(posts).set({ deletedAt: NOW }).where(eq(posts.id, deleted.post.id));
    const archived = await pending(6);
    await getDb().update(clients).set({ deletedAt: NOW }).where(eq(clients.id, archived.client.id));
    const stale = await pending(6);
    await getDb().update(posts).set({ currentVersion: 2 }).where(eq(posts.id, stale.post.id));
    expect(await remindPendingApprovals({ now: NOW })).toEqual({ reminded: 0, notifications: 0 });
    for (const scenario of [deleted, archived, stale]) {
      expect((await approvalsOf(scenario.post))[0]?.remindedAt).toBeNull();
    }
  });

  it('só os aprovadores recebem; a equipe não (APROVACAO-107, APROVACAO-309)', async () => {
    const s = await pending(6);
    await createUser({ role: RoleName.ClientAdmin, clients: [s.client], isActive: false });
    await remindPendingApprovals({ now: NOW });
    expect(mailsTo(s.gestor.email)).toHaveLength(0);
    expect(mailsTo(s.viewer.email)).toHaveLength(0);
  });

  it('agendador "lembrar-aprovacoes" de hora em hora no worker, com o processador registrado (APROVACAO-148)', async () => {
    const definition = schedulers.find((item) => item.id === 'lembrar-aprovacoes');
    expect(definition).toMatchObject({
      job: JobName.RemindPendingApprovals,
      pattern: '0 * * * *',
      payload: { hours: 24 },
    });
    expect(processors[JobName.RemindPendingApprovals]).toBeTypeOf('function');
    await syncSchedulers();
    const registered = await getQueue(QueueName.Default).getJobSchedulers();
    expect(registered.map((item) => item.key)).toContain('lembrar-aprovacoes');
  });
});
