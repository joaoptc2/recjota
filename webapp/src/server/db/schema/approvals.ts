import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { ApprovalLinkAccess } from '../../../shared/enums/approval-link-access';
import { ApprovalLinkScope } from '../../../shared/enums/approval-link-scope';
import { ApprovalRole } from '../../../shared/enums/approval-role';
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
    /**
     * Só do webapp (ESPEC-FASE-5, V-D8; migration 0019): rodada de ajuste que a agência marcou para
     * "Não contar" (motivo até 500, Zod). Só vale em "Ajustes solicitados" ou "Reprovado".
     */
    roundExcludedAt: timestamptz('round_excluded_at'),
    roundExcludedBy: bigintRef('round_excluded_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    roundExcludedReason: text('round_excluded_reason'),
    /**
     * Só do webapp (ESPEC-FASE-5, CFM-D16; migration 0020): texto da declaração de responsabilidade
     * que o decisor da clínica aceitou ao aprovar (foto do texto do momento).
     */
    declarationText: text('declaration_text'),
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
    index('approvals_round_excluded_by_index').on(t.roundExcludedBy),
    check(
      'approvals_round_excluded_check',
      sql`(${t.roundExcludedAt} is null) = (${t.roundExcludedReason} is null) and (${t.roundExcludedAt} is null or ${t.status} in ('changes_requested', 'rejected'))`,
    ),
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
    /**
     * Só do webapp (ESPEC-FASE-5, A-D6; migration 0018): o que o link deixa fazer, gravado na
     * emissão. Links de antes e importados ficam `decide` (o link de hoje).
     */
    access: text('access', { enum: ApprovalLinkAccess.values })
      .notNull()
      .default(ApprovalLinkAccess.Decide),
    ...timestamps(),
  },
  (t) => [
    index('approval_links_expires_at_index').on(t.expiresAt),
    enumCheck('approval_links', t.scope, ApprovalLinkScope.values),
    enumCheck('approval_links', t.access, ApprovalLinkAccess.values),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('approval_links_client_id_index').on(t.clientId),
    index('approval_links_created_by_index').on(t.createdBy),
    index('approval_links_post_id_index').on(t.postId),
  ],
);

/**
 * Pessoa da aprovação SEM conta (ESPEC-FASE-5, frente A, A-D1 a A-D5; migration 0018). Quem tem conta
 * mora em `client_user.approval_role`. Recebe e decide só pelo link mágico (com o `access` do papel).
 * Sai por `removed_at` (o histórico de quem decidiu fica no texto `decided_by_name`). Só do webapp.
 * Ordem de travas: `users` → `client_user` → `approval_guests` (A.8). Os casos de uso são da trilha A1.
 */
export const approvalGuests = pgTable(
  'approval_guests',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    /** 1 a 80 caracteres (Zod, `cleanSingleLineText`). */
    name: text('name').notNull(),
    /** Sempre em minúsculas (o caso de uso normaliza). */
    email: text('email').notNull(),
    /** Só dígitos, 10 a 13 (Zod). */
    phone: text('phone'),
    role: text('role', { enum: ApprovalRole.values }).notNull(),
    receivesEmail: boolean('receives_email').notNull().default(true),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    removedBy: bigintRef('removed_by').references(() => users.id, { onDelete: 'set null' }),
    removedAt: timestamptz('removed_at'),
    ...timestamps(),
  },
  (t) => [
    // Uma pessoa ativa por e-mail em cada cliente; a removida não conta (pode voltar).
    uniqueIndex('approval_guests_client_email_active_unique')
      .on(t.clientId, sql`lower(${t.email})`)
      .where(sql`${t.removedAt} is null`),
    // Revogação por e-mail (`revokePublicLinksOfEmail`) e busca do papel pelo e-mail do link.
    index('approval_guests_email_lower_index').on(sql`lower(${t.email})`),
    enumCheck('approval_guests', t.role, ApprovalRole.values),
    index('approval_guests_client_id_index').on(t.clientId),
    index('approval_guests_created_by_index').on(t.createdBy),
    index('approval_guests_removed_by_index').on(t.removedBy),
  ],
);
