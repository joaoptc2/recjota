import { and, asc, eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { activityLog, clientSettings, MorphType } from '@/server/db/schema';
import { clearSentMail } from '@/server/mail/transport';
import { decideByMagicLink, decideFromPortal } from '@/server/modules/approvals/actions/decide';
import {
  saveAndSubmitForApproval,
  submitPostForApproval,
} from '@/server/modules/approvals/actions/submit';
import { openMagicLinkPost } from '@/server/modules/approvals/magic-link';
import { getPostApprovalPanel } from '@/server/modules/approvals/queries';
import { remindPendingApprovals } from '@/server/modules/approvals/reminders';
import { ApprovalStatus, ClientStatus, DecisionChannel, PostStatus } from '@/shared/enums';
import {
  approvalScenario,
  approvalsOf,
  linksOf,
  mediaUlidsOf,
  readyPost,
  reloadPost,
  tokenOf,
} from '../../helpers/approvals';
import { resetDb, resetRedis } from '../../helpers/db';
import { mailsTo, useInlineMail } from '../../helpers/mail';

/**
 * Regras do Laravel que o passo D1 mantém (ou muda de propósito) e que
 * pediam teste próprio: reenviar depois de "Ajustes solicitados" sem editar
 * (APROVACAO-288), prazo só informativo (APROVACAO-326), status do cliente
 * que não interfere (APROVACAO-330) e as linhas de auditoria do post no
 * envio e na decisão (APROVACAO-332).
 */

const NOW = new Date('2026-03-10T15:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const later = (hours: number) => new Date(NOW.getTime() + hours * HOUR);
const IP = '203.0.113.77';

async function postAudit(postId: number) {
  return getDb()
    .select({
      event: activityLog.event,
      causerType: activityLog.causerType,
      causerId: activityLog.causerId,
      properties: activityLog.properties,
    })
    .from(activityLog)
    .where(and(eq(activityLog.subjectType, MorphType.Post), eq(activityLog.subjectId, postId)))
    .orderBy(asc(activityLog.id));
}

describe('paridade do fluxo de aprovação (D1)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('reenviar depois de "Ajustes solicitados" sem editar abre um pedido novo da mesma versão; o link antigo decide o pedido novo (APROVACAO-288)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id);
    const first = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    const oldToken = tokenOf(first.links[0]?.url ?? '');
    await decideByMagicLink(
      oldToken,
      { postUlid: post.ulid, decision: 'changes_requested', note: 'Trocar a foto' },
      later(1),
    );
    expect((await reloadPost(post)).status).toBe(PostStatus.ChangesRequested);

    const again = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, later(2));
    expect(again.approvalCreated).toBe(true);
    // O reenvio também emite um link novo para o aprovador (o antigo continua valendo).
    expect(again.links).toHaveLength(1);
    expect(tokenOf(again.links[0]?.url ?? '')).not.toBe(oldToken);
    const saved = await reloadPost(post);
    expect(saved).toMatchObject({
      status: PostStatus.AwaitingClient,
      approvalStatus: ApprovalStatus.Pending,
      currentVersion: 1,
    });
    expect((await approvalsOf(post)).map((row) => [row.postVersion, row.status])).toEqual([
      [1, ApprovalStatus.ChangesRequested],
      [1, ApprovalStatus.Pending],
    ]);
    // O link já enviado (mesma versão, não revogado) volta a decidir, somando usos.
    await decideByMagicLink(oldToken, { postUlid: post.ulid, decision: 'approved' }, later(3));
    expect((await approvalsOf(post)).map((row) => row.status)).toEqual([
      ApprovalStatus.ChangesRequested,
      ApprovalStatus.Approved,
    ]);
    const [oldLink] = await linksOf(post);
    expect(oldLink?.usedCount).toBe(2);
    expect((await reloadPost(post)).approvedVersion).toBe(1);
  });

  it('o prazo é só informativo: vencido, nada muda sozinho; o link mostra o prazo e a decisão continua aceita pelo link e pelo portal (APROVACAO-326)', async () => {
    const s = await approvalScenario();
    const byLink = await readyPost(s.client.id, s.account.id);
    const byPortal = await readyPost(s.client.id, s.account.id);
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: byLink.ulid }, NOW);
    await submitPostForApproval(s.ctx.gestor, { postUlid: byPortal.ulid }, NOW);
    // 60 h depois: o prazo de 48 h venceu, o link (até 144 h) ainda vale.
    const overdue = later(60);
    expect(await remindPendingApprovals({ now: overdue })).toEqual({
      reminded: 0,
      notifications: 0,
    });
    expect((await reloadPost(byLink)).status).toBe(PostStatus.AwaitingClient);
    expect((await approvalsOf(byLink))[0]?.status).toBe(ApprovalStatus.Pending);

    const view = await openMagicLinkPost(tokenOf(sent.links[0]?.url ?? ''), {
      ip: IP,
      now: overdue,
    });
    expect(view).toMatchObject({ kind: 'post', pending: { dueLabel: '12/03/2026 12:00' } });
    expect((await getPostApprovalPanel(s.ctx.gestor, byLink.ulid, overdue)).pending?.overdue).toBe(
      true,
    );

    await decideByMagicLink(
      tokenOf(sent.links[0]?.url ?? ''),
      { postUlid: byLink.ulid, decision: 'approved' },
      overdue,
    );
    await decideFromPortal(
      s.ctx.approver ?? s.ctx.gestor,
      { postUlid: byPortal.ulid, decision: 'approved' },
      overdue,
    );
    expect((await reloadPost(byLink)).status).toBe(PostStatus.Approved);
    expect((await reloadPost(byPortal)).status).toBe(PostStatus.Approved);
  });

  it('cliente Pausado ou Encerrado: envio, lembrete, link, decisão e publicação automática funcionam igual; notify_channels não é lido (APROVACAO-330)', async () => {
    for (const status of [ClientStatus.Paused, ClientStatus.Churned]) {
      await resetDb();
      clearSentMail();
      const s = await approvalScenario({
        client: { status, settings: { autoPublishOnApproval: true } },
      });
      // Canais vazios: o Laravel não os lia (CLIENTES-020); o e-mail sai assim mesmo.
      await getDb()
        .update(clientSettings)
        .set({ notifyChannels: [] })
        .where(eq(clientSettings.clientId, s.client.id));
      const post = await readyPost(s.client.id, s.account.id);
      const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
      expect(sent.emails, status).toBe(1);
      expect(await remindPendingApprovals({ now: later(30) }), status).toEqual({
        reminded: 1,
        notifications: 1,
      });
      expect(mailsTo(s.approver?.email ?? '').map((mail) => mail.subject)).toEqual([
        `Aprovação pendente — ${s.client.name}`,
        `Faltam poucas horas — ${s.client.name}`,
      ]);
      const token = tokenOf(sent.links[0]?.url ?? '');
      expect((await openMagicLinkPost(token, { ip: IP, now: later(31) })).kind, status).toBe(
        'post',
      );
      await decideByMagicLink(token, { postUlid: post.ulid, decision: 'approved' }, later(31));
      expect((await reloadPost(post)).status, status).toBe(PostStatus.Scheduled);

      const other = await readyPost(s.client.id, s.account.id);
      await submitPostForApproval(s.ctx.gestor, { postUlid: other.ulid }, NOW);
      await decideFromPortal(
        s.ctx.approver ?? s.ctx.gestor,
        { postUlid: other.ulid, decision: 'approved' },
        later(31),
      );
      expect((await reloadPost(other)).status, status).toBe(PostStatus.Scheduled);
    }
  });

  it('auditoria do "Enviar para aprovação" do composer com conteúdo alterado: exatamente duas linhas "updated", o salvamento e depois o envio, como no Laravel (APROVACAO-332, B-16)', async () => {
    const s = await approvalScenario();
    const post = await readyPost(s.client.id, s.account.id, {
      caption: 'Antes',
      scheduledAt: new Date('2026-03-15T21:00:00.000Z'),
    });
    await saveAndSubmitForApproval(
      s.ctx.gestor,
      {
        postUlid: post.ulid,
        expectedVersion: '1',
        expectedStatus: PostStatus.Draft,
        type: 'feed_image',
        caption: 'Depois #cafe',
        socialAccount: s.account.ulid,
        // O mesmo instante já gravado (18:00 em São Paulo): só a legenda muda.
        scheduledAt: '2026-03-15T18:00',
        media: await mediaUlidsOf(post),
      },
      NOW,
    );
    expect(await postAudit(post.id)).toEqual([
      // 1) O salvamento (`updatePostRecord`): o conteúdo e a versão nova.
      {
        event: 'updated',
        causerType: MorphType.User,
        causerId: s.gestor.id,
        properties: {
          attributes: { caption: 'Depois #cafe', current_version: 2 },
          old: { caption: 'Antes', current_version: 1 },
        },
      },
      // 2) O envio (`submitLockedPost`): a situação.
      {
        event: 'updated',
        causerType: MorphType.User,
        causerId: s.gestor.id,
        properties: {
          attributes: { status: PostStatus.AwaitingClient },
          old: { status: PostStatus.Draft },
        },
      },
    ]);
  });

  it('auditoria do post: uma linha por envio e por decisão; pelo link sem causador, pelo portal com quem decidiu; pedidos, links e comentários não são auditados (APROVACAO-332)', async () => {
    const s = await approvalScenario({ client: { settings: { autoPublishOnApproval: true } } });
    const post = await readyPost(s.client.id, s.account.id, { scheduledAt: null });
    const sent = await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, NOW);
    let audit = await postAudit(post.id);
    expect(audit).toEqual([
      {
        event: 'updated',
        causerType: MorphType.User,
        causerId: s.gestor.id,
        properties: {
          attributes: { status: PostStatus.AwaitingClient },
          old: { status: PostStatus.Draft },
        },
      },
    ]);

    // Ajustes pelo link: sem causador; reenviar (approval_status muda junto) é uma linha só.
    await decideByMagicLink(
      tokenOf(sent.links[0]?.url ?? ''),
      { postUlid: post.ulid, decision: 'changes_requested', note: 'Outra foto' },
      later(1),
    );
    await submitPostForApproval(s.ctx.gestor, { postUlid: post.ulid }, later(2));
    audit = await postAudit(post.id);
    expect(audit.slice(1)).toEqual([
      {
        event: 'updated',
        causerType: null,
        causerId: null,
        properties: {
          attributes: {
            status: PostStatus.ChangesRequested,
            approval_status: ApprovalStatus.ChangesRequested,
          },
          old: { status: PostStatus.AwaitingClient, approval_status: ApprovalStatus.Pending },
        },
      },
      {
        event: 'updated',
        causerType: MorphType.User,
        causerId: s.gestor.id,
        properties: {
          attributes: {
            status: PostStatus.AwaitingClient,
            approval_status: ApprovalStatus.Pending,
          },
          old: {
            status: PostStatus.ChangesRequested,
            approval_status: ApprovalStatus.ChangesRequested,
          },
        },
      },
    ]);

    // Aprovar pelo portal com publicação automática: uma linha com a decisão e o agendamento.
    await decideFromPortal(
      s.ctx.approver ?? s.ctx.gestor,
      { postUlid: post.ulid, decision: 'approved' },
      later(3),
    );
    audit = await postAudit(post.id);
    expect(audit).toHaveLength(4);
    expect(audit[3]).toEqual({
      event: 'updated',
      causerType: MorphType.User,
      causerId: s.approver?.id,
      properties: {
        attributes: {
          status: PostStatus.Scheduled,
          approval_status: ApprovalStatus.Approved,
          approved_version: 1,
          scheduled_at: later(3).toISOString(),
        },
        old: {
          status: PostStatus.AwaitingClient,
          approval_status: ApprovalStatus.Pending,
          approved_version: null,
          scheduled_at: null,
        },
      },
    });
    const decided = await approvalsOf(post);
    expect(decided.at(-1)).toMatchObject({
      decidedVia: DecisionChannel.Portal,
      decidedBy: s.approver?.id,
    });
    const others = await getDb()
      .select({ subjectType: activityLog.subjectType })
      .from(activityLog)
      .where(inArray(activityLog.subjectType, ['approval', 'approval_link', 'comment'] as never));
    expect(others).toEqual([]);
  });
});
