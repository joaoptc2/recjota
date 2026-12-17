import { sql } from 'drizzle-orm';
import { index, integer, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { ApprovalLinkScope } from '../../../shared/enums/approval-link-scope';
import { ApprovalStatus } from '../../../shared/enums/approval-status';
import { DecisionChannel } from '../../../shared/enums/decision-channel';
import { bigintRef, enumCheck, primaryId, timestamps, timestamptz, ulidColumn } from './_helpers';
import { clients } from './clients';
import { posts } from './posts';
import { users } from './users';

/**
 * Pedidos/decisões de aprovação e links mágicos.
 * Fonte: 2026_09_14_190500_create_approvals_table.php.
 */
export const approvals = pgTable(
  'approvals',
  {
    id: primaryId(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    postId: bigintRef('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** A decisão vale para UMA versão do post. Editar depois invalida. */
    postVersion: integer('post_version').notNull(),
    requestedBy: bigintRef('requested_by').references(() => users.id, { onDelete: 'set null' }),
    requestedAt: timestamptz('requested_at').notNull(),
    dueAt: timestamptz('due_at'),
    status: text('status', { enum: ApprovalStatus.values })
      .notNull()
      .default(ApprovalStatus.Pending),
    decidedBy: bigintRef('decided_by').references(() => users.id, { onDelete: 'set null' }),
    decidedByName: text('decided_by_name'),
    decidedAt: timestamptz('decided_at'),
    decisionNote: text('decision_note'),
    decidedVia: text('decided_via', { enum: DecisionChannel.values }),
    remindedAt: timestamptz('reminded_at'),
    ...timestamps(),
  },
  (t) => [
    index('approvals_due_at_index').on(t.dueAt),
    index('approvals_status_index').on(t.status),
    index('approvals_post_id_post_version_index').on(t.postId, t.postVersion),
    // Um pedido pendente por versão do post: dois envios simultâneos não abrem
    // dois pedidos (no Laravel a checagem era só na aplicação, APROVACAO-307).
    uniqueIndex('approvals_pending_post_version_unique')
      .on(t.postId, t.postVersion)
      .where(sql`status = 'pending'`),
    enumCheck('approvals', t.status, ApprovalStatus.values),
    enumCheck('approvals', t.decidedVia, DecisionChannel.values),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('approvals_client_id_index').on(t.clientId),
    index('approvals_decided_by_index').on(t.decidedBy),
    index('approvals_requested_by_index').on(t.requestedBy),
  ],
);

/**
 * Link mágico: caminho primário de aprovação (Seção 6.6). `token` é o SHA-256
 * do token de 64 caracteres; o valor em claro só existe no e-mail.
 */
export const approvalLinks = pgTable(
  'approval_links',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    token: text('token').notNull().unique(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    postId: bigintRef('post_id').references(() => posts.id, { onDelete: 'cascade' }),
    scope: text('scope', { enum: ApprovalLinkScope.values })
      .notNull()
      .default(ApprovalLinkScope.SinglePost),
    periodStart: timestamptz('period_start'),
    periodEnd: timestamptz('period_end'),
    expiresAt: timestamptz('expires_at').notNull(),
    maxUses: integer('max_uses').notNull().default(20),
    usedCount: integer('used_count').notNull().default(0),
    recipientEmail: text('recipient_email'),
    recipientName: text('recipient_name'),
    /** Versão do post para a qual o link foi emitido; editar o post invalida. */
    boundVersion: integer('bound_version'),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    lastUsedAt: timestamptz('last_used_at'),
    revokedAt: timestamptz('revoked_at'),
    ...timestamps(),
  },
  (t) => [
    index('approval_links_expires_at_index').on(t.expiresAt),
    enumCheck('approval_links', t.scope, ApprovalLinkScope.values),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('approval_links_client_id_index').on(t.clientId),
    index('approval_links_created_by_index').on(t.createdBy),
    index('approval_links_post_id_index').on(t.postId),
  ],
);
