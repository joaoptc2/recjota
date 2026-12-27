import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  unique,
} from 'drizzle-orm/pg-core';
import { ApprovalRole } from '../../../shared/enums/approval-role';
import { ClientStatus } from '../../../shared/enums/client-status';
import { RoleName } from '../../../shared/enums/role-name';
import { APPROVAL_DEFAULTS } from '../../../shared/rules/limits';
import { bigintRef, enumCheck, primaryId, softDeletes, timestamps, ulidColumn } from './_helpers';
import { users } from './users';

/**
 * Clientes (a unidade de tenant), vínculos com usuários e configurações.
 * Fonte: ../database/migrations/2026_09_14_190000_create_clients_table.php.
 */

export interface BrandColors {
  primary?: string;
  [key: string]: unknown;
}

export const clients = pgTable(
  'clients',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    name: text('name').notNull(),
    legalName: text('legal_name'),
    document: text('document'),
    logoPath: text('logo_path'),
    brandColors: jsonb('brand_colors').$type<BrandColors>(),
    timezone: text('timezone').notNull().default('America/Sao_Paulo'),
    /** Data (sem hora), 'AAAA-MM-DD'. */
    contractStart: date('contract_start', { mode: 'string' }),
    status: text('status', { enum: ClientStatus.values }).notNull().default(ClientStatus.Active),
    notes: text('notes'),
    createdBy: bigintRef('created_by').references(() => users.id, { onDelete: 'set null' }),
    ...timestamps(),
    ...softDeletes(),
  },
  (t) => [
    index('clients_status_index').on(t.status),
    enumCheck('clients', t.status, ClientStatus.values),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('clients_created_by_index').on(t.createdBy),
  ],
);

/**
 * Pivot que sustenta o multi-tenancy: um criador atende N clientes, um
 * cliente tem N aprovadores. `role` escolhe destinatários (aprovadores,
 * gestores do cliente); a autorização usa o papel global `users.role`.
 */
export const clientUser = pgTable(
  'client_user',
  {
    id: primaryId(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    userId: bigintRef('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: RoleName.values }).notNull(),
    isPrimaryContact: boolean('is_primary_contact').notNull().default(false),
    /**
     * Papel desta pessoa na aprovação deste cliente (ESPEC-FASE-5, A-D1/A-D2; migration 0017):
     * Decide, Revisa ou Acompanha. Nulo = o papel derivado de hoje (`effectiveApprovalRole`).
     */
    approvalRole: text('approval_role', { enum: ApprovalRole.values }),
    /** Recebe os e-mails da aprovação (A-D3). Nulo = só o `client_admin`, como hoje. */
    approvalEmails: boolean('approval_emails'),
    ...timestamps(),
  },
  (t) => [
    unique('client_user_client_id_user_id_unique').on(t.clientId, t.userId),
    index('client_user_user_id_client_id_index').on(t.userId, t.clientId),
    enumCheck('client_user', t.role, RoleName.values),
    enumCheck('client_user', t.approvalRole, ApprovalRole.values),
  ],
);

export const clientSettings = pgTable(
  'client_settings',
  {
    id: primaryId(),
    clientId: bigintRef('client_id')
      .notNull()
      .unique()
      .references(() => clients.id, { onDelete: 'cascade' }),
    approvalRequired: boolean('approval_required').notNull().default(true),
    internalReviewRequired: boolean('internal_review_required').notNull().default(false),
    approvalDeadlineHours: integer('approval_deadline_hours')
      .notNull()
      .default(APPROVAL_DEFAULTS.deadlineHours),
    autoPublishOnApproval: boolean('auto_publish_on_approval').notNull().default(false),
    minApprovals: integer('min_approvals').notNull().default(APPROVAL_DEFAULTS.minApprovals),
    notifyChannels: jsonb('notify_channels').$type<string[]>(),
    brandGuidelines: text('brand_guidelines'),
    /**
     * Só do webapp (ESPEC-FASE-5, A-D17; migration 0018): post fora de tema aprovado não vai para a
     * aprovação do cliente. Padrão `false`: nada muda para quem não usa a pauta.
     */
    contentPlanRequired: boolean('content_plan_required').notNull().default(false),
    /**
     * Só do webapp (ESPEC-FASE-5, V-D6; migration 0019): rodadas de ajuste combinadas quando não há
     * contrato com o número. Nulo = sem limite combinado aqui.
     */
    revisionRoundsLimit: smallint('revision_rounds_limit'),
    ...timestamps(),
  },
  (t) => [
    // 0 até `QUOTE_LIMITS.revisionRoundsMax` (20, valor literal: o schema não importa regra do
    // comercial; `tests/integration/db/schema.test.ts` confere que os dois andam juntos). O nome da
    // ESPEC (`client_settings_revision_rounds_limit_check`) é o reservado ao CHECK de enum da coluna.
    check(
      'client_settings_revision_rounds_range_check',
      sql`${t.revisionRoundsLimit} is null or ${t.revisionRoundsLimit} between 0 and 20`,
    ),
  ],
);
