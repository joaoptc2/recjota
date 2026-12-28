import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  type ExtraConfigColumn,
  index,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { type AppModule, AppModule as AppModuleEnum } from '../../../shared/enums/app-module';
import { RoleName } from '../../../shared/enums/role-name';
import { UserType } from '../../../shared/enums/user-type';
import {
  bigintRef,
  enumCheck,
  primaryId,
  softDeletes,
  timestamps,
  timestamptz,
  ulidColumn,
} from './_helpers';
import { clients } from './clients';

function sqlList(values: readonly string[]) {
  return sql.raw(
    `ARRAY[${values.map((value) => `'${value.replaceAll("'", "''")}'`).join(', ')}]::text[]`,
  );
}

/** Módulos que o portal tem (o mesmo `MODULE_AUDIENCE.client` de `src/shared/rules/modules.ts`). */
const PORTAL_MODULES = [
  'conteudo',
  'aprovacoes',
  'galerias',
  'comercial',
  'financeiro',
  'relatorios',
  'briefings',
] as const satisfies readonly AppModule[];

/**
 * Os três CHECKs dos módulos (ESPEC-FASE-5, P.3; migration 0017), iguais em `users` e
 * `invitations`: catálogo, não vazio e dependências; usuário do cliente só com módulos do portal;
 * proprietário nunca restrito. Nulo = todos os módulos que o papel permite.
 */
function moduleChecks(
  table: 'users' | 'invitations',
  t: { modules: ExtraConfigColumn; type: ExtraConfigColumn; role: ExtraConfigColumn },
) {
  return [
    check(
      `${table}_modules_valid_check`,
      sql`${t.modules} IS NULL OR (cardinality(${t.modules}) >= 1 AND ${t.modules} <@ ${sqlList(AppModuleEnum.values)} AND (NOT ('aprovacoes' = ANY(${t.modules})) OR 'conteudo' = ANY(${t.modules})) AND (NOT ('campanhas' = ANY(${t.modules})) OR 'conteudo' = ANY(${t.modules})))`,
    ),
    check(
      `${table}_modules_audience_check`,
      sql`${t.modules} IS NULL OR ${t.type} = 'agency' OR ${t.modules} <@ ${sqlList(PORTAL_MODULES)}`,
    ),
    check(
      `${table}_modules_owner_check`,
      sql`${t.role} IS DISTINCT FROM 'owner' OR ${t.modules} IS NULL`,
    ),
  ];
}

/**
 * Usuários, sessões, redefinição de senha e convites.
 * Fonte: ../database/migrations/0001_01_01_000000_create_users_table.php,
 * 2026_09_14_191000_create_invitations_table.php e ../app/Models/User.php.
 *
 * Diferenças registradas em docs/ARQUITETURA.md (seção 3):
 * - `role` é novo: o papel global que no Laravel ficava no spatie/permission.
 * - e-mail único sem diferenciar maiúsculas (índice em `lower(email)`), como
 *   a collation do MySQL fazia.
 * - `sessions` é a sessão própria do webapp (só o SHA-256 do token).
 */
export const users = pgTable(
  'users',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    emailVerifiedAt: timestamptz('email_verified_at'),
    /** Hash argon2id (bcrypt `$2y$` só nos importados do Laravel). */
    password: text('password').notNull(),
    phone: text('phone'),
    avatarPath: text('avatar_path'),
    type: text('type', { enum: UserType.values }).notNull().default(UserType.Agency),
    /** Papel global (um por usuário). Nulo = sem permissão nenhuma, como no Laravel. */
    role: text('role', { enum: RoleName.values }),
    timezone: text('timezone').notNull().default('America/Sao_Paulo'),
    locale: text('locale').notNull().default('pt_BR'),
    lastLoginAt: timestamptz('last_login_at'),
    /** Cifrado (encryptSecret). Sem uso por enquanto, mantido do Laravel. */
    twoFactorSecret: text('two_factor_secret'),
    /** Cifrado (encryptSecret). Sem uso por enquanto, mantido do Laravel. */
    twoFactorRecoveryCodes: text('two_factor_recovery_codes'),
    twoFactorConfirmedAt: timestamptz('two_factor_confirmed_at'),
    isActive: boolean('is_active').notNull().default(true),
    notificationPreferences: jsonb('notification_preferences').$type<Record<string, unknown>>(),
    /**
     * Módulos que a pessoa abre (ESPEC-FASE-5, P-D7). Nulo = todos os que o papel permite (todo
     * usuário existente e o proprietário, sempre). Gravado normalizado (ordem do catálogo).
     */
    modules: text('modules').array().$type<AppModule[]>(),
    /** Legado do "lembrar-me" do Laravel; o webapp usa `sessions`. */
    rememberToken: text('remember_token'),
    ...timestamps(),
    ...softDeletes(),
  },
  (t) => [
    uniqueIndex('users_email_unique').on(sql`lower(${t.email})`),
    index('users_type_index').on(t.type),
    index('users_is_active_index').on(t.isActive),
    enumCheck('users', t.type, UserType.values),
    enumCheck('users', t.role, RoleName.values),
    ...moduleChecks('users', t),
  ],
);

/**
 * Sessão de login (cookie `rj_session`). O token em claro só existe no
 * cookie; aqui fica o SHA-256. Expira por inatividade (`expires_at`).
 */
export const sessions = pgTable(
  'sessions',
  {
    id: primaryId(),
    tokenHash: text('token_hash').notNull().unique(),
    userId: bigintRef('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    ip: text('ip'),
    userAgent: text('user_agent'),
    lastSeenAt: timestamptz('last_seen_at').notNull().defaultNow(),
    expiresAt: timestamptz('expires_at').notNull(),
    ...timestamps(),
  },
  (t) => [
    index('sessions_user_id_index').on(t.userId),
    index('sessions_expires_at_index').on(t.expiresAt),
  ],
);

/**
 * Pedido de redefinição de senha: uma linha por e-mail (um pedido novo
 * substitui o anterior), `token` = SHA-256 do token enviado por e-mail,
 * validade contada a partir de `created_at` (mesma forma do Laravel).
 */
export const passwordResetTokens = pgTable('password_reset_tokens', {
  email: text('email').primaryKey(),
  token: text('token').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
});

/** Convite (o registro público não existe). `token` = SHA-256 do token do e-mail. */
export const invitations = pgTable(
  'invitations',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    token: text('token').notNull().unique(),
    email: text('email').notNull(),
    name: text('name'),
    type: text('type', { enum: UserType.values }).notNull(),
    role: text('role', { enum: RoleName.values }).notNull(),
    clientId: bigintRef('client_id').references(() => clients.id, { onDelete: 'cascade' }),
    invitedBy: bigintRef('invited_by').references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamptz('expires_at').notNull(),
    acceptedAt: timestamptz('accepted_at'),
    acceptedUserId: bigintRef('accepted_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    revokedAt: timestamptz('revoked_at'),
    /** Módulos do convite (P-D10): o aceite copia para `users.modules`. Nulo = o padrão do papel. */
    modules: text('modules').array().$type<AppModule[]>(),
    ...timestamps(),
  },
  (t) => [
    index('invitations_email_accepted_at_index').on(t.email, t.acceptedAt),
    enumCheck('invitations', t.type, UserType.values),
    enumCheck('invitations', t.role, RoleName.values),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('invitations_accepted_user_id_index').on(t.acceptedUserId),
    index('invitations_client_id_index').on(t.clientId),
    index('invitations_invited_by_index').on(t.invitedBy),
    ...moduleChecks('invitations', t),
  ],
);
