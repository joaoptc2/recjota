import 'server-only';
import { and, asc, eq, isNotNull, isNull, lte, or } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import { systemContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb, withTransaction } from '@/server/db/client';
import { clients, socialAccounts } from '@/server/db/schema';
import { getInstagramClient, InstagramApiError } from '@/server/integrations/instagram';
import type { InstagramApi } from '@/server/integrations/instagram/types';
import { createLogger, type Logger } from '@/server/lib/logger';
import { maskSecret } from '@/server/lib/secret-mask';
import { notifySocialAccountExpired } from '@/server/modules/notifications/integrations';
import { MailOutbox } from '@/server/modules/notifications/outbox';
import { ConnectionStatus } from '@/shared/enums/connection-status';
import { SocialPlatform } from '@/shared/enums/social-platform';
import { TokenRefreshOutcome } from '@/shared/enums/token-refresh-outcome';
import { TOKEN_REFRESH_DEFAULTS } from '@/shared/rules/integrations';
import { accountHandle } from '@/shared/rules/posts';
import { readSecretColumn, secretColumn } from './tokens';

/**
 * Renovação diária dos tokens do Instagram (`tokens:refresh` + `RefreshSocialAccountToken`,
 * INSTAGRAM-046 a INSTAGRAM-052, INSTAGRAM-159, INSTAGRAM-188, INSTAGRAM-384), chamada pelo
 * job `refresh-social-tokens` (agendamento `renovar-tokens`, 03:00 UTC) com o contexto de
 * sistema explícito.
 *
 * Elegível: Instagram, conectada, não desconectada, vence em até 10 dias (inclusive as já
 * vencidas) e o token tem ao menos 24 h (`token_refreshed_at`, ou `updated_at` nas antigas).
 * Por conta:
 * - sucesso → token novo cifrado, validade devolvida (senão 60 dias), `last_error` nulo,
 *   `token_refreshed_at` = agora (auditoria `updated` da validade, sem causador);
 * - erro transitório → nada muda, aviso no log ("adiado");
 * - erro permanente → `expired` com a mensagem acionável, token antigo mantido, e o aviso
 *   "Reconecte o Instagram" (e-mail + linha em `notifications`) aos gestores do cliente, ou
 *   aos owners/admins (§23), na mesma transação; o e-mail sai depois do commit.
 *
 * **Corrida** (reconexão, desconexão ou outra renovação durante a chamada à API, que fica fora
 * da transação): a gravação é um UPDATE condicional — só vale se o token cifrado ainda é o
 * lido e a conta continua conectada e não excluída. Senão a renovação é descartada
 * (`superseded`): um erro 190 que chega depois de alguém reconectar não marca a conta nova
 * como expirada, e duas renovações simultâneas avisam no máximo uma vez.
 * Conta conectada sem token (ou com a cifra ilegível) falha antes de chamar a API, como o
 * código 190 (no Laravel ela ia à API com `access_token=` vazio, INSTAGRAM-384).
 */

export type RefreshResult = TokenRefreshOutcome | 'superseded';

export interface RefreshSummary {
  refreshed: number;
  expired: number;
  deferred: number;
  superseded: number;
  /** "{@conta} ({cliente}): {renovado|expirado|adiado|descartado}" por conta (INSTAGRAM-159). */
  lines: string[];
  /** "{a} renovado(s), {b} expirado(s), {c} adiado(s)." */
  summary: string;
}

interface RefreshOptions {
  now?: Date;
  days?: number;
  minAgeHours?: number;
  api?: InstagramApi;
  logger?: Logger;
}

type Candidate = {
  id: number;
  clientId: number;
  username: string | null;
  displayName: string | null;
  accessToken: string | null;
  clientName: string | null;
};

/** Contas elegíveis, mais perto de vencer primeiro (a consulta de `isTokenRefreshEligible`). */
export async function eligibleAccountsForRefresh(
  now: Date,
  options: { days: number; minAgeHours: number } = TOKEN_REFRESH_DEFAULTS,
): Promise<Candidate[]> {
  const days = Math.max(1, Math.trunc(options.days));
  const minAgeHours = Math.max(1, Math.trunc(options.minAgeHours));
  const expiresBefore = new Date(now.getTime() + days * 86_400_000);
  const ageLimit = new Date(now.getTime() - minAgeHours * 3_600_000);
  // Job sem usuário: o escopo de tenant é o de sistema, explicitamente (INSTAGRAM-171).
  const ctx = systemContext();
  return (
    getDb()
      .select({
        id: socialAccounts.id,
        clientId: socialAccounts.clientId,
        username: socialAccounts.username,
        displayName: socialAccounts.displayName,
        accessToken: socialAccounts.accessToken,
        clientName: clients.name,
      })
      .from(socialAccounts)
      // Cliente arquivado não dá nome à linha ("cliente"), como o `with('client')` do Laravel,
      // que respeita o soft delete (`$conta->client?->name ?? 'cliente'`, INSTAGRAM-159).
      .leftJoin(clients, and(eq(clients.id, socialAccounts.clientId), isNull(clients.deletedAt)))
      .where(
        and(
          tenantScope(ctx, socialAccounts.clientId),
          eq(socialAccounts.platform, SocialPlatform.Instagram),
          eq(socialAccounts.connectionStatus, ConnectionStatus.Connected),
          isNull(socialAccounts.deletedAt),
          isNotNull(socialAccounts.tokenExpiresAt),
          lte(socialAccounts.tokenExpiresAt, expiresBefore),
          or(
            lte(socialAccounts.tokenRefreshedAt, ageLimit),
            and(isNull(socialAccounts.tokenRefreshedAt), lte(socialAccounts.updatedAt, ageLimit)),
          ),
        ),
      )
      .orderBy(asc(socialAccounts.tokenExpiresAt), asc(socialAccounts.id))
  );
}

const RESULT_LABELS: Record<RefreshResult, string> = {
  refreshed: TokenRefreshOutcome.label(TokenRefreshOutcome.Refreshed),
  expired: TokenRefreshOutcome.label(TokenRefreshOutcome.Expired),
  deferred: TokenRefreshOutcome.label(TokenRefreshOutcome.Deferred),
  superseded: 'descartado (a conta mudou durante a renovação)',
};

/** Roda a renovação de todas as contas elegíveis e devolve as contagens. */
export async function refreshInstagramTokens(
  options: RefreshOptions = {},
): Promise<RefreshSummary> {
  const now = options.now ?? new Date();
  const log = options.logger ?? createLogger({ job: 'refresh-social-tokens' });
  const api = options.api ?? getInstagramClient({ logger: log, now: () => now });
  const accounts = await eligibleAccountsForRefresh(now, {
    days: options.days ?? TOKEN_REFRESH_DEFAULTS.days,
    minAgeHours: options.minAgeHours ?? TOKEN_REFRESH_DEFAULTS.minAgeHours,
  });
  const counts: Record<RefreshResult, number> = {
    refreshed: 0,
    expired: 0,
    deferred: 0,
    superseded: 0,
  };
  const lines: string[] = [];
  for (const account of accounts) {
    const result = await refreshSocialAccountToken(account, { api, now, logger: log });
    counts[result] += 1;
    lines.push(
      `${accountHandle(account)} (${account.clientName ?? 'cliente'}): ${RESULT_LABELS[result]}`,
    );
  }
  const summary = `${counts.refreshed} renovado(s), ${counts.expired} expirado(s), ${counts.deferred} adiado(s).`;
  log.info({ ...counts, contas: lines }, summary);
  return { ...counts, lines, summary };
}

/** Renova o token de UMA conta (a linha lida em `eligibleAccountsForRefresh`). */
export async function refreshSocialAccountToken(
  account: Candidate,
  deps: { api: InstagramApi; now: Date; logger: Logger },
): Promise<RefreshResult> {
  const { api, now, logger: log } = deps;
  const handle = accountHandle(account);
  const token = readSecretColumn(account.accessToken);
  let failure: InstagramApiError | null = null;
  let renewed: Awaited<ReturnType<InstagramApi['refreshLongLived']>> | null = null;
  if (token === null) {
    failure = new InstagramApiError(`A conta ${handle} não tem token de acesso: reconecte-a.`, {
      apiCode: 190,
    });
  } else {
    try {
      renewed = await api.refreshLongLived(token);
    } catch (error) {
      if (!(error instanceof InstagramApiError)) {
        throw error;
      }
      failure = error;
    }
  }

  if (renewed !== null) {
    const tokens = renewed;
    const changed = await withTransaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(socialAccounts)
        .where(eq(socialAccounts.id, account.id))
        .for('update')
        .limit(1);
      if (
        before === undefined ||
        before.accessToken !== account.accessToken ||
        before.connectionStatus !== ConnectionStatus.Connected ||
        before.deletedAt !== null
      ) {
        return false;
      }
      const [after] = await tx
        .update(socialAccounts)
        .set({
          accessToken: secretColumn(tokens.accessToken),
          tokenExpiresAt: tokens.expiresAt ?? api.defaultExpiry(),
          lastError: null,
          tokenRefreshedAt: now,
          updatedAt: now,
        })
        .where(eq(socialAccounts.id, account.id))
        .returning();
      await auditModelChange(
        { model: 'SocialAccount', event: 'updated', subjectId: account.id, before, after },
        tx,
      );
      return true;
    });
    if (!changed) {
      log.warn(
        { conta: handle, client_id: account.clientId },
        'Instagram: renovação descartada; a conta mudou durante a chamada',
      );
      return 'superseded';
    }
    log.info(
      {
        conta: handle,
        client_id: account.clientId,
        token_mascarado: maskSecret(tokens.accessToken),
        expira_em: tokens.expiresAt.toISOString(),
      },
      'Instagram: token renovado',
    );
    return TokenRefreshOutcome.Refreshed;
  }

  const error = failure as InstagramApiError;
  if (!error.isPermanent()) {
    log.warn(
      { conta: handle, client_id: account.clientId, erro: error.message },
      'Instagram: renovação de token adiada',
    );
    return TokenRefreshOutcome.Deferred;
  }

  const outbox = new MailOutbox();
  const reason = error.actionableMessage();
  const marked = await withTransaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(socialAccounts)
      .where(eq(socialAccounts.id, account.id))
      .for('update')
      .limit(1);
    if (
      before === undefined ||
      before.accessToken !== account.accessToken ||
      before.connectionStatus !== ConnectionStatus.Connected ||
      before.deletedAt !== null
    ) {
      return false;
    }
    const [after] = await tx
      .update(socialAccounts)
      .set({ connectionStatus: ConnectionStatus.Expired, lastError: reason, updatedAt: now })
      .where(eq(socialAccounts.id, account.id))
      .returning();
    await auditModelChange(
      { model: 'SocialAccount', event: 'updated', subjectId: account.id, before, after },
      tx,
    );
    await notifySocialAccountExpired(tx, outbox, { socialAccountId: account.id, reason });
    return true;
  });
  if (!marked) {
    log.warn(
      { conta: handle, client_id: account.clientId },
      'Instagram: renovação descartada; a conta mudou durante a chamada',
    );
    return 'superseded';
  }
  log.error(
    { conta: handle, client_id: account.clientId, codigo: error.apiCode, erro: error.message },
    'Instagram: token não pôde ser renovado; conta marcada como expirada',
  );
  await outbox.flush();
  return TokenRefreshOutcome.Expired;
}
