import 'server-only';
import { desc, eq } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { approvalLinkPolicy, postPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { approvalLinks, users } from '@/server/db/schema';
import { displayTimezone } from '@/server/modules/clients/queries';
import { findPostByUlid } from '@/server/modules/posts/records';
import type { ApprovalLinkRowView, PostApprovalPanel } from '@/shared/approvals-view';
import { ApprovalStatus, DecisionChannel, PostStatus } from '@/shared/enums';
import {
  approvalRoute,
  decisionVerb,
  isApprovalOverdue,
  MAGIC_LINK_REASONS,
  magicLinkUnavailableReason,
} from '@/shared/rules/approvals';
import { formatDateTimeIn } from '@/shared/rules/datetime';
import { approvalsOfPost, approversOf, clientBasics, settingsOfClient } from './records';

/**
 * Seção "Aprovação" da página do post: o pedido pendente da versão atual
 * (desde quando, prazo, atraso), a última decisão (quem, quando, por onde e
 * qual versão — no Laravel nenhuma tela mostrava, APROVACAO-291), o botão de
 * envio que cabe na situação e os links emitidos (destinatário, validade,
 * usos e situação, **sem o token**), com "Revogar" para quem gere os links.
 */

const NO_PERMISSION_NOTE =
  'Seu papel não envia posts para aprovação: quando estiver pronto, avise um gestor.';

function sendLabelFor(
  status: PostStatus,
  internalReview: boolean,
  hasPending: boolean,
  hasApprovers: boolean,
): string | null {
  const route = approvalRoute(status, internalReview);
  if (route.kind === 'refused') {
    return null;
  }
  if (route.kind === 'internal_review') {
    return 'Enviar para revisão interna';
  }
  if (status === PostStatus.InReview) {
    return 'Enviar ao cliente';
  }
  if (status === PostStatus.AwaitingClient && hasPending) {
    return hasApprovers ? 'Reenviar link' : 'Gerar link';
  }
  return 'Enviar para aprovação';
}

export async function getPostApprovalPanel(
  ctx: RequestContext,
  postUlid: string,
  now: Date = new Date(),
): Promise<PostApprovalPanel> {
  const db = getDb();
  const post = await findPostByUlid(postUlid, db);
  assertCan(ctx, postPolicy, 'view', post);
  const client = await clientBasics(post.clientId, db);
  const timeZone = displayTimezone(client.timezone);
  const settings = await settingsOfClient(post.clientId, db);
  const history = await approvalsOfPost(post.id, db);
  const pending =
    history.find(
      (row) => row.status === ApprovalStatus.Pending && row.postVersion === post.currentVersion,
    ) ?? null;
  const decided = history.find((row) => ApprovalStatus.isDecision(row.status)) ?? null;
  const requester =
    pending?.requestedBy == null
      ? null
      : ((
          await db
            .select({ name: users.name })
            .from(users)
            .where(eq(users.id, pending.requestedBy))
            .limit(1)
        )[0]?.name ?? null);
  const canRequest = can(ctx, postPolicy, 'requestApproval', post);
  const hasApprovers = (await approversOf(post.clientId, db)).length > 0;
  const internalReview = settings?.internalReviewRequired === true;

  const linkRows = await db
    .select()
    .from(approvalLinks)
    .where(eq(approvalLinks.postId, post.id))
    .orderBy(desc(approvalLinks.createdAt), desc(approvalLinks.id))
    .limit(30);
  const links: ApprovalLinkRowView[] = linkRows.map((link) => {
    const reason = magicLinkUnavailableReason(link, post.currentVersion, now);
    return {
      ulid: link.ulid,
      recipientLabel: link.recipientName ?? link.recipientEmail ?? 'Link avulso',
      createdAtLabel: formatDateTimeIn(link.createdAt, timeZone),
      expiresAtLabel: formatDateTimeIn(link.expiresAt, timeZone),
      usesLabel: `${link.usedCount}/${link.maxUses} usos`,
      unavailableReason: reason === null ? null : MAGIC_LINK_REASONS[reason],
      canRevoke: reason === null && can(ctx, approvalLinkPolicy, 'revoke', link),
    };
  });

  return {
    postUlid: post.ulid,
    status: post.status,
    version: post.currentVersion,
    approvalStatus: post.approvalStatus,
    pending:
      pending === null
        ? null
        : {
            requestedAtLabel: formatDateTimeIn(pending.requestedAt, timeZone),
            dueAtLabel: pending.dueAt === null ? null : formatDateTimeIn(pending.dueAt, timeZone),
            overdue: isApprovalOverdue(pending, now),
            requestedBy: requester,
          },
    lastDecision:
      decided === null || decided.decidedAt === null
        ? null
        : {
            label: `${decided.decidedByName ?? 'O cliente'} ${
              decided.status === ApprovalStatus.ChangesRequested
                ? `pediu ajustes na versão ${decided.postVersion}`
                : `${decisionVerb(decided.status)} a versão ${decided.postVersion}`
            } em ${formatDateTimeIn(decided.decidedAt, timeZone)}${
              decided.decidedVia === null
                ? ''
                : ` (${DecisionChannel.label(decided.decidedVia).toLowerCase()})`
            }.`,
            note: decided.decisionNote,
          },
    internalReviewRequired: internalReview,
    sendLabel: canRequest
      ? sendLabelFor(post.status, internalReview, pending !== null, hasApprovers)
      : null,
    sendNote: canRequest ? null : NO_PERMISSION_NOTE,
    links,
    canManageLinks: can(ctx, approvalLinkPolicy, 'view', { clientId: post.clientId }),
    hasApprovers,
  };
}
