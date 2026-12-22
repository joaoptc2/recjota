import 'server-only';
import { and, eq } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy } from '@/server/authz/policies/client';
import { socialAccountPolicy } from '@/server/authz/policies/social-account';
import { assertCan } from '@/server/authz/policy';
import { getDb, withTransaction } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import { getInstagramClient, InstagramApiError } from '@/server/integrations/instagram';
import type { InstagramApi } from '@/server/integrations/instagram/types';
import { formatDate } from '@/server/lib/dates';
import { NotFoundError } from '@/server/lib/errors';
import { createLogger, type Logger } from '@/server/lib/logger';
import {
  accountConnectedMessage,
  COMMENTS_SCOPE,
  COMMENTS_SCOPE_WARNING,
  failedWhileDisconnectedNotice,
  INSIGHTS_SCOPE,
  INSIGHTS_SCOPE_WARNING,
  INSTAGRAM_CONNECTION_MESSAGES,
  missingRequiredScopes,
  missingScopesMessage,
  OAUTH_CALLBACK_BUDGET_MS,
  oauthCancelledMessage,
} from '@/shared/rules/integrations';
import { accountHandle } from '@/shared/rules/posts';
import { stripUnsafeCharacters } from '@/shared/rules/text';
import { takePendingAuthorization } from '../oauth-state';
import { SocialAccountAlreadyLinkedError } from '../records';
import { persistInstagramConnection } from './connect-account';

/**
 * Callback do OAuth do Instagram (`InstagramOAuthController::callback` +
 * `ConnectInstagramAccount::fromAuthorizationCode`, INSTAGRAM-030 a INSTAGRAM-045,
 * INSTAGRAM-166, INSTAGRAM-371, INSTAGRAM-380, INSTAGRAM-382).
 *
 * Ordem (INSTAGRAM-371): (1) retira o pedido pelo `state` (uso único, mesmo que falhe
 * adiante); (2) confere usuário, **sessão** e validade → `invalid-state` (403, sem chamar a
 * API); (3) carrega o cliente do pedido sem escopo (arquivado ou excluído → 404) e autoriza
 * `view` + `create` (403); (4) `error` (cancelou no Instagram); (5) `code` ausente; (6) troca
 * code → token curto → token longo → `/me`, com orçamento total de 8 s; (7) grava. Erro da API
 * (inclusive rede e orçamento esgotado) vira a mensagem acionável: o callback nunca responde
 * 500 por erro da API.
 */

export interface CompleteConnectionInput {
  state: unknown;
  code: unknown;
  error: unknown;
  errorDescription: unknown;
}

export type CompleteConnectionResult =
  | { kind: 'invalid-state' }
  | {
      kind: 'back';
      clientUlid: string;
      tone: 'success' | 'error';
      message: string;
      accountUlid?: string;
    };

/** Motivo do cancelamento vindo da URL: sem controles e com tamanho limitado. */
const REASON_MAX = 300;

function urlText(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return stripUnsafeCharacters(value).trim();
}

export async function completeInstagramConnection(
  ctx: RequestContext,
  input: CompleteConnectionInput,
  session: { sessionId: number },
  deps: { api?: InstagramApi; now?: () => Date; logger?: Logger } = {},
): Promise<CompleteConnectionResult> {
  const now = deps.now ?? (() => new Date());
  const log = deps.logger ?? createLogger({ module: 'instagram', action: 'oauth-callback' });

  const pending = await takePendingAuthorization(input.state);
  if (
    pending === null ||
    ctx.user === null ||
    pending.userId !== ctx.user.id ||
    pending.sessionId !== session.sessionId ||
    pending.expiresAt < now().getTime()
  ) {
    return { kind: 'invalid-state' };
  }

  const [client] = await getDb()
    .select()
    .from(clients)
    .where(and(eq(clients.id, pending.clientId)))
    .limit(1);
  if (client === undefined || client.deletedAt !== null) {
    throw new NotFoundError(INSTAGRAM_CONNECTION_MESSAGES.clientGone);
  }
  assertCan(ctx, clientPolicy, 'view', client);
  assertCan(ctx, socialAccountPolicy, 'create');

  const back = (tone: 'success' | 'error', message: string, accountUlid?: string) =>
    ({ kind: 'back', clientUlid: client.ulid, tone, message, accountUlid }) as const;

  const error = urlText(input.error);
  if (error !== '') {
    const reason = urlText(input.errorDescription) || error;
    return back('error', oauthCancelledMessage(Array.from(reason).slice(0, REASON_MAX).join('')));
  }
  const code = typeof input.code === 'string' ? input.code : '';
  if (code === '') {
    return back('error', INSTAGRAM_CONNECTION_MESSAGES.noCode);
  }

  const base = deps.api ?? getInstagramClient({ logger: log, now });
  const api = base.withTimeBudget(OAUTH_CALLBACK_BUDGET_MS);
  let resolved: Awaited<ReturnType<typeof exchange>>;
  try {
    resolved = await exchange(api, code);
  } catch (caught) {
    if (caught instanceof InstagramApiError) {
      return back('error', caught.actionableMessage());
    }
    throw caught;
  }

  const scopes = resolved.short.permissions.length > 0 ? resolved.short.permissions : base.scopes();
  const missing = missingRequiredScopes(scopes);
  if (missing.length > 0) {
    log.warn(
      { client_id: client.id, escopos: scopes },
      'Instagram: autorização sem as permissões obrigatórias',
    );
    return back('error', missingScopesMessage(missing));
  }

  try {
    const { account, failedWhileDisconnected } = await withTransaction((tx) =>
      persistInstagramConnection(
        tx,
        ctx,
        {
          clientId: client.id,
          profile: resolved.profile,
          tokens: resolved.long,
          scopes,
          defaultExpiry: base.defaultExpiry(),
        },
        now(),
        log,
      ),
    );
    const validUntil = formatDate(account.tokenExpiresAt, client.timezone);
    // Escopos que não são obrigatórios: a conexão segue, com um aviso por escopo negado (os dois
    // podem aparecer juntos). Sem o de métricas, a coleta não chama os insights da conta (só
    // confere o token pelo snapshot, ARQUITETURA §27).
    const warnings =
      (scopes.includes(COMMENTS_SCOPE) ? '' : COMMENTS_SCOPE_WARNING) +
      (scopes.includes(INSIGHTS_SCOPE) ? '' : INSIGHTS_SCOPE_WARNING);
    if (!scopes.includes(INSIGHTS_SCOPE)) {
      log.warn(
        { client_id: client.id, conta: accountHandle(account), escopos: scopes },
        'Instagram: conta conectada sem a permissão de métricas; os relatórios dela ficam indisponíveis até reconectar aceitando todas as permissões',
      );
    }
    return back(
      'success',
      accountConnectedMessage(accountHandle(account), client.name, validUntil) +
        warnings +
        failedWhileDisconnectedNotice(failedWhileDisconnected),
      account.ulid,
    );
  } catch (caught) {
    if (caught instanceof SocialAccountAlreadyLinkedError) {
      return back('error', caught.message);
    }
    throw caught;
  }
}

async function exchange(api: InstagramApi, code: string) {
  const short = await api.exchangeCode(code);
  const long = await api.exchangeForLongLived(short.accessToken);
  const profile = await api.me(long.accessToken);
  return { short, long, profile };
}
