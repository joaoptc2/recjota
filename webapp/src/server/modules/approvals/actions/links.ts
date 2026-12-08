import 'server-only';
import { eq } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { approvalLinkPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { approvalLinks } from '@/server/db/schema';
import { DomainError, NotFoundError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { displayTimezone } from '@/server/modules/clients/queries';
import { lockPostById } from '@/server/modules/posts/records';
import type { IssuedLink } from '@/shared/approvals-view';
import { APPROVAL_MESSAGES, deadlineHoursOf } from '@/shared/rules/approvals';
import { approvalLinkRefSchema } from '@/shared/schemas/approvals';
import { issueBatchLink, issuePostLink, toIssuedLink } from '../links';
import { MailOutbox, notifyApprovalRequested } from '../notify';
import {
  approversOf,
  clientBasics,
  findLinkByUlid,
  findPendingApproval,
  lockLinkById,
  settingsOfClient,
} from '../records';

/**
 * Gestão dos links emitidos (no Laravel, a policy `revoke` existia sem tela
 * nem ação, APROVACAO-034): revogar e reemitir, com `approvals.request` no
 * cliente do link (ApprovalLinkPolicy, APROVACAO-092). Link de cliente
 * alheio → 403 pela policy; inexistente ou malformado → 404.
 */

export async function revokeApprovalLink(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ revoked: boolean; message: string }> {
  const data = parseInput(approvalLinkRefSchema, input);
  return withTransaction(async (tx) => {
    const link = await findLinkByUlid(data.linkUlid, tx, { forUpdate: true });
    assertCan(ctx, approvalLinkPolicy, 'revoke', link);
    if (link.revokedAt !== null) {
      return { revoked: false, message: APPROVAL_MESSAGES.linkAlreadyRevoked };
    }
    await tx.update(approvalLinks).set({ revokedAt: now }).where(eq(approvalLinks.id, link.id));
    return { revoked: true, message: APPROVAL_MESSAGES.linkRevoked };
  });
}

/**
 * Reemite o link para o mesmo destinatário (o antigo é revogado): para quem
 * perdeu o e-mail ou recebeu um link vencido. Trava o post e só então o link
 * (a ordem da decisão; ARQUITETURA, seção 21) e confere tudo de novo com as
 * travas: uma decisão que chegou antes já está gravada e a reemissão recebe
 * 409, sem impasse. Link de post exige pedido
 * pendente da versão atual; o e-mail "Aprovação pendente" sai de novo só se
 * o destinatário ainda for aprovador ativo do cliente (quem perdeu o acesso
 * não recebe link novo por e-mail; o link volta para a agência mandar à mão).
 */
export async function reissueApprovalLink(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ link: IssuedLink; emailed: boolean }> {
  const data = parseInput(approvalLinkRefSchema, input);
  const outbox = new MailOutbox();
  const result = await withTransaction(async (tx) => {
    const found = await findLinkByUlid(data.linkUlid, tx);
    assertCan(ctx, approvalLinkPolicy, 'update', found);
    // Ordem das travas do módulo, a mesma da decisão: post → link → pedido.
    // Travar o link antes do post fazia impasse com a decisão pelo mesmo link.
    const lockedPost = found.postId === null ? null : await lockPostById(found.postId, tx);
    const old = await lockLinkById(found.id, tx);
    const client = await clientBasics(old.clientId, tx);
    if (client.deletedAt !== null) {
      throw new NotFoundError(APPROVAL_MESSAGES.linkNotFound);
    }
    const settings = await settingsOfClient(old.clientId, tx);
    const deadlineHours = deadlineHoursOf(settings);
    const timeZone = displayTimezone(client.timezone);
    const recipient =
      old.recipientEmail === null
        ? null
        : { email: old.recipientEmail, name: old.recipientName ?? old.recipientEmail };
    if (old.revokedAt === null) {
      await tx.update(approvalLinks).set({ revokedAt: now }).where(eq(approvalLinks.id, old.id));
    }

    if (old.postId === null) {
      const issued = await issueBatchLink(tx, {
        clientId: old.clientId,
        recipient,
        createdBy: ctx.user?.id ?? null,
        deadlineHours,
        now,
      });
      return {
        link: toIssuedLink(issued, { clientName: client.name, scheduledAt: null, timeZone }),
        emailed: false,
      };
    }

    const post = lockedPost;
    if (post === null || post.deletedAt !== null) {
      throw new NotFoundError(APPROVAL_MESSAGES.linkNotFound);
    }
    const approval = await findPendingApproval(post.id, post.currentVersion, tx);
    if (approval === null) {
      throw new DomainError(
        `${APPROVAL_MESSAGES.notAwaiting} Envie o post para aprovação de novo para gerar links.`,
        { code: 'approval_not_pending', status: 409 },
      );
    }
    const issued = await issuePostLink(tx, {
      post,
      recipient,
      createdBy: ctx.user?.id ?? null,
      deadlineHours,
      now,
    });
    const approver =
      recipient === null
        ? undefined
        : (await approversOf(post.clientId, tx)).find(
            (person) => person.email.toLowerCase() === recipient.email.toLowerCase(),
          );
    if (approver !== undefined) {
      await notifyApprovalRequested(tx, outbox, {
        approver,
        post,
        client: { name: client.name, timezone: timeZone },
        dueAt: approval.dueAt,
        url: issued.url,
        linkExpiresAt: issued.link.expiresAt,
      });
    }
    return {
      link: toIssuedLink(issued, {
        clientName: client.name,
        scheduledAt: post.scheduledAt,
        timeZone,
      }),
      emailed: approver !== undefined,
    };
  });
  await outbox.flush();
  return result;
}
