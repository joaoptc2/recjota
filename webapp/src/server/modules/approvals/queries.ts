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
import { ApprovalStatus, DecisionChannel } from '@/shared/enums';
import { approvalSendLabel } from '@/shared/rules/approval-queue';
import {
  APPROVAL_MESSAGES,
  decisionVerb,
  isApprovalOverdue,
  MAGIC_LINK_REASONS,
  magicLinkUnavailableReason,
  recipientStillApproves,
} from '@/shared/rules/approvals';
import { formatDateTimeIn } from '@/shared/rules/datetime';
import { approvalsOfPost, approversOf, clientBasics, settingsOfClient } from './records';

/**
 * Seção "Aprovação" da página do post: o pedido pendente da versão atual
 * (desde quando, prazo, atraso), a última decisão (quem, quando, por onde e
 * qual versão — no Laravel nenhuma tela mostrava, APROVACAO-291), o botão de
 * envio que cabe na situação e os links emitidos (destinatário, validade,
 * usos e situação, **sem o token**), com "Revogar" e "Reemitir" para quem
 * gere os links.
 */

const NO_PERMISSION_NOTE =
  'Seu papel não envia posts para aprovação: quando estiver pronto, avise um gestor.';

const CLIENT_ARCHIVED_NOTE =
  'O cliente deste post foi arquivado, e os posts dele não vão mais para aprovação.';

/** Quantos links a lista "Links enviados" mostra por post (os mais recentes). */
export const LINKS_PER_POST = 30;

/**
 * Linhas de "Links enviados" (página do post e painel da fila da agência):
 * destinatário, validade, usos e situação — **sem o token** —, com
 * "Revogar" (link válido, policy `revoke`) e "Reemitir" (link da versão
 * atual com pedido pendente dessa versão, policy `update`; cliente
 * arquivado, não). O link com e-mail de quem não é mais aprovador do
 * cliente (`approverEmails`, os de `approversOf` em minúsculas) não oferece
 * "Reemitir": a linha diz por quê, e o servidor recusaria (VS-02).
 */
export function toLinkRows(
  ctx: RequestContext,
  rows: ReadonlyArray<typeof approvalLinks.$inferSelect>,
  state: {
    currentVersion: number;
    hasPending: boolean;
    clientArchived: boolean;
    approverEmails: ReadonlySet<string>;
    timeZone: string;
    now: Date;
  },
): ApprovalLinkRowView[] {
  return rows.map((link) => {
    const reason = magicLinkUnavailableReason(link, state.currentVersion, state.now);
    const reissuable =
      state.hasPending &&
      !state.clientArchived &&
      link.boundVersion === state.currentVersion &&
      can(ctx, approvalLinkPolicy, 'update', link);
    const stillApproves = recipientStillApproves(link.recipientEmail, state.approverEmails);
    return {
      ulid: link.ulid,
      recipientLabel: link.recipientName ?? link.recipientEmail ?? 'Link avulso',
      createdAtLabel: formatDateTimeIn(link.createdAt, state.timeZone),
      expiresAtLabel: formatDateTimeIn(link.expiresAt, state.timeZone),
      usesLabel: `${link.usedCount}/${link.maxUses} usos`,
      unavailableReason: reason === null ? null : MAGIC_LINK_REASONS[reason],
      hasRecipient: link.recipientName !== null || link.recipientEmail !== null,
      canRevoke: reason === null && can(ctx, approvalLinkPolicy, 'revoke', link),
      canReissue: reissuable && stillApproves,
      reissueEmails: link.recipientEmail !== null,
      notApproverNote:
        reissuable && !stillApproves ? APPROVAL_MESSAGES.linkRecipientNotApprover : null,
    };
  });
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
  const approvers = await approversOf(post.clientId, db);
  const hasApprovers = approvers.length > 0;
  const internalReview = settings?.internalReviewRequired === true;

  const clientArchived = client.deletedAt !== null;
  // Os links emitidos (destinatário, datas, usos) só são lidos para quem os
  // gere (ApprovalLinkPolicy `view`, AUTH-136), como na fila da agência: o
  // painel inteiro vai ao componente cliente, e esconder só na tela deixava
  // os dados no payload do navegador do criador (B-04).
  const canManageLinks = can(ctx, approvalLinkPolicy, 'view', { clientId: post.clientId });
  const linkRows = canManageLinks
    ? await db
        .select()
        .from(approvalLinks)
        .where(eq(approvalLinks.postId, post.id))
        .orderBy(desc(approvalLinks.createdAt), desc(approvalLinks.id))
        .limit(LINKS_PER_POST)
    : [];
  const links = toLinkRows(ctx, linkRows, {
    currentVersion: post.currentVersion,
    hasPending: pending !== null,
    clientArchived,
    approverEmails: new Set(approvers.map((person) => person.email.toLowerCase())),
    timeZone,
    now,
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
    sendLabel:
      canRequest && !clientArchived
        ? approvalSendLabel(post.status, internalReview, pending !== null, hasApprovers)
        : null,
    sendNote: !canRequest ? NO_PERMISSION_NOTE : clientArchived ? CLIENT_ARCHIVED_NOTE : null,
    links,
    canManageLinks,
    hasApprovers,
  };
}
