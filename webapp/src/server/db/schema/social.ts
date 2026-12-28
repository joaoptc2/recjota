import { index, integer, jsonb, pgTable, text, unique } from 'drizzle-orm/pg-core';
import { AccountType } from '../../../shared/enums/account-type';
import { ConnectionStatus } from '../../../shared/enums/connection-status';
import { SocialPlatform } from '../../../shared/enums/social-platform';
import { PLATFORM_LIMITS } from '../../../shared/rules/limits';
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
import { users } from './users';

/**
 * Contas sociais (Instagram) e o cache da cota de publicação.
 * Fonte: 2026_09_14_190200_create_social_accounts_table.php e
 * 2026_09_21_100000_add_token_lifecycle_to_social_accounts_table.php.
 */
export const socialAccounts = pgTable(
  'social_accounts',
  {
    id: primaryId(),
    ulid: ulidColumn(),
    clientId: bigintRef('client_id')
      .notNull()
      .references(() => clients.id, { onDelete: 'cascade' }),
    platform: text('platform', { enum: SocialPlatform.values }).notNull(),
    externalId: text('external_id').notNull(),
    username: text('username'),
    displayName: text('display_name'),
    avatarUrl: text('avatar_url'),
    accountType: text('account_type', { enum: AccountType.values })
      .notNull()
      .default(AccountType.Business),
    /** Cifrado (encryptSecret). Nunca em log nem serializado para o navegador. */
    accessToken: text('access_token'),
    /** Cifrado (encryptSecret). */
    refreshToken: text('refresh_token'),
    tokenExpiresAt: timestamptz('token_expires_at'),
    tokenRefreshedAt: timestamptz('token_refreshed_at'),
    scopes: jsonb('scopes').$type<string[]>(),
    connectionStatus: text('connection_status', { enum: ConnectionStatus.values })
      .notNull()
      .default(ConnectionStatus.Connected),
    lastError: text('last_error'),
    lastSyncedAt: timestamptz('last_synced_at'),
    /** Consentimento LGPD: quando e por quem a conexão foi autorizada. */
    consentGivenAt: timestamptz('consent_given_at'),
    consentGivenBy: bigintRef('consent_given_by').references(() => users.id, {
      onDelete: 'set null',
    }),
    ...timestamps(),
    ...softDeletes(),
  },
  (t) => [
    index('social_accounts_token_expires_at_index').on(t.tokenExpiresAt),
    index('social_accounts_connection_status_index').on(t.connectionStatus),
    index('social_accounts_client_id_platform_index').on(t.clientId, t.platform),
    unique('social_accounts_platform_external_id_unique').on(t.platform, t.externalId),
    enumCheck('social_accounts', t.platform, SocialPlatform.values),
    enumCheck('social_accounts', t.accountType, AccountType.values),
    enumCheck('social_accounts', t.connectionStatus, ConnectionStatus.values),
    // Índices das chaves estrangeiras (o InnoDB os criava sozinho; ARQUITETURA §3.1).
    index('social_accounts_consent_given_by_index').on(t.consentGivenBy),
  ],
);

/**
 * Cache local da cota de publicação da plataforma (Seção 7.1.5): consultado
 * antes de cada publicação para reagendar em vez de tentar e falhar.
 */
export const publishingQuotas = pgTable(
  'publishing_quotas',
  {
    id: primaryId(),
    socialAccountId: bigintRef('social_account_id')
      .notNull()
      .references(() => socialAccounts.id, { onDelete: 'cascade' }),
    windowStart: timestamptz('window_start').notNull(),
    usedCount: integer('used_count').notNull().default(0),
    quotaTotal: integer('quota_total').notNull().default(PLATFORM_LIMITS.publishPer24h),
    checkedAt: timestamptz('checked_at'),
    ...timestamps(),
  },
  (t) => [
    unique('publishing_quotas_social_account_id_window_start_unique').on(
      t.socialAccountId,
      t.windowStart,
    ),
  ],
);
