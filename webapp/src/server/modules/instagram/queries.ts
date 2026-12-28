import 'server-only';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy } from '@/server/authz/policies/client';
import { publishLogPolicy } from '@/server/authz/policies/publish-log';
import { socialAccountPolicy } from '@/server/authz/policies/social-account';
import { assertCan, can } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { clients, posts, publishingQuotas, publishLogs, socialAccounts } from '@/server/db/schema';
import { formatDate, formatDateTime, formatTime } from '@/server/lib/dates';
import { memoizeOncePerRequest } from '@/server/lib/request-memo';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { AccountType } from '@/shared/enums/account-type';
import { ConnectionStatus } from '@/shared/enums/connection-status';
import { PublishStage } from '@/shared/enums/publish-stage';
import { SocialPlatform } from '@/shared/enums/social-platform';
import {
  type ClientAccountsSection,
  type HealthAccountView,
  INTEGRATION_ROUTES,
  type IntegrationHealthView,
  type PublishLogView,
} from '@/shared/integrations-view';
import { POST_ROUTES } from '@/shared/posts-view';
import {
  daysUntilTokenExpires,
  isTokenExpiringSoon,
  PUBLISH_HISTORY_LIMIT,
  scopeNotices,
  tokenExpiryText,
} from '@/shared/rules/integrations';
import { accountHandle } from '@/shared/rules/posts';
import { findSocialAccountByUlid } from './records';

/**
 * Leituras das telas de integrações (ARQUITETURA, seção 24). Nada de token: as consultas
 * nunca selecionam `access_token`/`refresh_token`.
 */

const ICU = sql.raw('"und-x-icu"');
const DAY_MS = 86_400_000;

function needsReconnection(status: string | null): boolean {
  return status !== ConnectionStatus.Connected;
}

/**
 * Seção "Contas conectadas" da página do cliente (CLIENTES-140, CLIENTES-141, INSTAGRAM-174,
 * INSTAGRAM-183): contas não desconectadas do cliente, com "Reconectar" quando a conta precisa
 * — ou quando as permissões gravadas não têm a de métricas ou a de comentários (o aviso diz para
 * reconectar; decisão registrada, ARQUITETURA §24) — e há `reconnect`, "Desconectar" com `delete`
 * e "Conectar Instagram" com `create`. O cliente já foi autorizado pela página (`view`); aqui ele
 * é conferido de novo.
 */
export async function getClientInstagramSection(
  ctx: RequestContext,
  clientUlid: string,
): Promise<ClientAccountsSection> {
  const client = await findClientByUlid(clientUlid);
  assertCan(ctx, clientPolicy, 'view', client);
  const rows = await getDb()
    .select({
      id: socialAccounts.id,
      ulid: socialAccounts.ulid,
      clientId: socialAccounts.clientId,
      platform: socialAccounts.platform,
      username: socialAccounts.username,
      displayName: socialAccounts.displayName,
      accountType: socialAccounts.accountType,
      connectionStatus: socialAccounts.connectionStatus,
      tokenExpiresAt: socialAccounts.tokenExpiresAt,
      lastError: socialAccounts.lastError,
      scopes: socialAccounts.scopes,
    })
    .from(socialAccounts)
    .where(and(eq(socialAccounts.clientId, client.id), isNull(socialAccounts.deletedAt)))
    .orderBy(asc(socialAccounts.id));
  return {
    canCreate: can(ctx, socialAccountPolicy, 'create'),
    connectHref: INTEGRATION_ROUTES.connect(client.ulid),
    accounts: rows.map((row) => {
      const reconnect = needsReconnection(row.connectionStatus);
      const notices = scopeNotices(row.scopes);
      return {
        ulid: row.ulid,
        handle: accountHandle(row),
        platformLabel: SocialPlatform.label(row.platform),
        accountTypeLabel: AccountType.label(row.accountType),
        validUntil:
          row.tokenExpiresAt === null ? null : formatDate(row.tokenExpiresAt, client.timezone),
        statusLabel: ConnectionStatus.label(row.connectionStatus),
        healthy: ConnectionStatus.isHealthy(row.connectionStatus),
        lastError: reconnect && row.lastError ? row.lastError : null,
        scopeNotices: notices,
        reconnectHref:
          (reconnect || notices.length > 0) &&
          row.platform === SocialPlatform.Instagram &&
          can(ctx, socialAccountPolicy, 'reconnect', row)
            ? INTEGRATION_ROUTES.connect(client.ulid, row.ulid)
            : null,
        canDisconnect: can(ctx, socialAccountPolicy, 'delete', row),
      };
    }),
  };
}

/**
 * Saúde das integrações (`IntegrationHealth::accounts`, INSTAGRAM-169, INSTAGRAM-176 a
 * INSTAGRAM-180, INSTAGRAM-360, INSTAGRAM-369): contas não desconectadas dos clientes que a
 * pessoa alcança (`tenantScope`); conta de cliente arquivado aparece como "cliente removido"
 * (só para quem enxerga todos os clientes), primeiro na lista. Ordem por nome do cliente e
 * depois `username` em pt-BR (collation ICU, como a lista de clientes), não por bytes como o
 * `sortBy` do PHP (decisão registrada, seção 24). Cota: a janela mais recente da conta, se
 * começou nas últimas 24 h; senão "indisponível" (nunca zero inventado).
 */
export const getIntegrationHealth = memoizeOncePerRequest(
  async (ctx: RequestContext): Promise<IntegrationHealthView> => {
    return loadIntegrationHealth(ctx, new Date());
  },
);

export async function loadIntegrationHealth(
  ctx: RequestContext,
  now: Date,
): Promise<IntegrationHealthView> {
  const db = getDb();
  const rows = await db
    .select({
      id: socialAccounts.id,
      ulid: socialAccounts.ulid,
      clientId: socialAccounts.clientId,
      platform: socialAccounts.platform,
      username: socialAccounts.username,
      displayName: socialAccounts.displayName,
      accountType: socialAccounts.accountType,
      connectionStatus: socialAccounts.connectionStatus,
      tokenExpiresAt: socialAccounts.tokenExpiresAt,
      lastError: socialAccounts.lastError,
      scopes: socialAccounts.scopes,
      clientName: clients.name,
      clientUlid: clients.ulid,
      clientTimezone: clients.timezone,
      clientDeletedAt: clients.deletedAt,
    })
    .from(socialAccounts)
    .innerJoin(clients, eq(clients.id, socialAccounts.clientId))
    .where(and(isNull(socialAccounts.deletedAt), tenantScope(ctx, socialAccounts.clientId)))
    .orderBy(
      sql`(${clients.deletedAt} is not null) desc`,
      sql`${clients.name} collate ${ICU}`,
      sql`${socialAccounts.username} collate ${ICU} nulls first`,
      asc(socialAccounts.id),
    );

  const ids = rows.map((row) => row.id);
  const quotas =
    ids.length === 0
      ? []
      : await db
          .selectDistinctOn([publishingQuotas.socialAccountId], {
            socialAccountId: publishingQuotas.socialAccountId,
            windowStart: publishingQuotas.windowStart,
            usedCount: publishingQuotas.usedCount,
            quotaTotal: publishingQuotas.quotaTotal,
          })
          .from(publishingQuotas)
          .where(inArray(publishingQuotas.socialAccountId, ids))
          .orderBy(publishingQuotas.socialAccountId, desc(publishingQuotas.windowStart));
  const quotaByAccount = new Map(quotas.map((quota) => [quota.socialAccountId, quota]));

  const canViewLogs = can(ctx, publishLogPolicy, 'viewAny');
  let needReconnect = 0;
  let expiringSoon = 0;
  const accounts: HealthAccountView[] = rows.map((row) => {
    const reconnect = needsReconnection(row.connectionStatus);
    const days = daysUntilTokenExpires(row.tokenExpiresAt, now);
    if (reconnect) needReconnect += 1;
    if (isTokenExpiringSoon(days)) expiringSoon += 1;
    const quota = quotaByAccount.get(row.id);
    const currentQuota =
      quota !== undefined && quota.windowStart.getTime() > now.getTime() - DAY_MS ? quota : null;
    const archived = row.clientDeletedAt !== null;
    return {
      ulid: row.ulid,
      handle: accountHandle(row),
      clientLabel: archived ? 'cliente removido' : row.clientName,
      light: ConnectionStatus.trafficLight(row.connectionStatus),
      statusLabel: ConnectionStatus.label(row.connectionStatus),
      platformLabel: SocialPlatform.label(row.platform),
      accountTypeLabel: AccountType.label(row.accountType),
      lastError: row.lastError,
      needsReconnection: reconnect,
      scopeNotices: scopeNotices(row.scopes),
      tokenExpiry: tokenExpiryText(days),
      quota:
        currentQuota === null
          ? null
          : {
              used: currentQuota.usedCount,
              total: currentQuota.quotaTotal,
              since: formatTime(currentQuota.windowStart, row.clientTimezone),
              exhausted: currentQuota.usedCount >= currentQuota.quotaTotal,
            },
      reconnectHref:
        !archived &&
        row.platform === SocialPlatform.Instagram &&
        can(ctx, socialAccountPolicy, 'reconnect', row)
          ? INTEGRATION_ROUTES.connect(row.clientUlid, row.ulid)
          : null,
      canViewLogs,
      canDisconnect: can(ctx, socialAccountPolicy, 'delete', row),
    };
  });
  return {
    stats: {
      total: accounts.length,
      healthy: accounts.length - needReconnect,
      needReconnect,
      expiringSoon,
    },
    accounts,
  };
}

/**
 * "Histórico de publicação" de uma conta (`IntegrationHealth::toggleLogs`/`logs`,
 * INSTAGRAM-170, INSTAGRAM-181, INSTAGRAM-358, INSTAGRAM-391): a conta por ULID **sem**
 * escopo + `view` nela e `viewAny` em `publish_logs` a cada chamada (outro cliente → 403;
 * inexistente ou desconectada → 404); as 20 chamadas mais recentes dos posts **atuais** da
 * conta (`posts.social_account_id`), no escopo de tenant e sem post excluído. O texto do erro
 * é o técnico de `publish_logs.error` (a tela é só da agência, INSTAGRAM-390).
 */
export async function getAccountPublishLogs(
  ctx: RequestContext,
  accountUlid: unknown,
): Promise<PublishLogView[]> {
  const account = await findSocialAccountByUlid(accountUlid);
  assertCan(ctx, socialAccountPolicy, 'view', account);
  assertCan(ctx, publishLogPolicy, 'viewAny');
  const db = getDb();
  const [client] = await db
    .select({ timezone: clients.timezone })
    .from(clients)
    .where(eq(clients.id, account.clientId))
    .limit(1);
  const rows = await db
    .select({
      succeeded: publishLogs.succeeded,
      stage: publishLogs.stage,
      attempt: publishLogs.attempt,
      createdAt: publishLogs.createdAt,
      error: publishLogs.error,
      postUlid: posts.ulid,
    })
    .from(publishLogs)
    .innerJoin(posts, eq(posts.id, publishLogs.postId))
    .where(
      and(
        eq(posts.socialAccountId, account.id),
        isNull(posts.deletedAt),
        tenantScope(ctx, posts.clientId),
      ),
    )
    .orderBy(desc(publishLogs.createdAt), desc(publishLogs.id))
    .limit(PUBLISH_HISTORY_LIMIT);
  return rows.map((row) => ({
    succeeded: row.succeeded,
    stageLabel: PublishStage.label(row.stage),
    attempt: row.attempt,
    createdAt: formatDateTime(row.createdAt, client?.timezone),
    postHref: POST_ROUTES.show(row.postUlid),
    error: row.error,
  }));
}
