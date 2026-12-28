import 'server-only';
import { eq } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy } from '@/server/authz/policies/client';
import { cloudConnectionPolicy } from '@/server/authz/policies/cloud-connection';
import { assertCan } from '@/server/authz/policy';
import { getDb, withTransaction } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import {
  CloudApiError,
  type CloudStorage,
  type CloudStorageFactory,
  getCloudStorage,
} from '@/server/integrations/cloud';
import { NotFoundError } from '@/server/lib/errors';
import { createLogger, type Logger } from '@/server/lib/logger';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { CloudProvider } from '@/shared/enums/cloud-provider';
import { CLOUD_MESSAGES, cloudConnectionLabel, missingEssentialScope } from '@/shared/rules/cloud';
import { OAUTH_CALLBACK_BUDGET_MS } from '@/shared/rules/integrations';
import { stripUnsafeCharacters } from '@/shared/rules/text';
import {
  generateOAuthState,
  storePendingCloudAuthorization,
  takePendingCloudAuthorization,
} from '../oauth-state';
import { persistCloudConnection } from './connect-account';

/**
 * OAuth do Google Drive e do OneDrive (`CloudOAuthController::redirect`/`callback` +
 * `ConnectCloudAccount::fromAuthorizationCode`, MIDIA-057 a MIDIA-068, MIDIA-265, MIDIA-354,
 * MIDIA-356, MIDIA-376). Os route handlers só delegam a estes casos de uso.
 */

export interface CloudOAuthDeps {
  storage?: CloudStorageFactory;
  now?: () => Date;
  logger?: Logger;
}

/** Provedor pelo segmento da URL (`google`/`microsoft`); outro → 404 (MIDIA-057). */
export function providerFromSlug(slug: unknown): CloudProvider {
  const provider = typeof slug === 'string' ? CloudProvider.fromSlug(slug) : null;
  if (provider === null) {
    throw new NotFoundError('Provedor de nuvem desconhecido. Use Google Drive ou OneDrive.');
  }
  return provider;
}

function storageFor(provider: CloudProvider, deps: CloudOAuthDeps): CloudStorage {
  return (deps.storage ?? ((p) => getCloudStorage(p, { logger: deps.logger, now: deps.now })))(
    provider,
  );
}

export type StartCloudResult =
  | { kind: 'redirect'; url: string }
  | { kind: 'not-configured'; clientUlid: string; provider: CloudProvider };

/**
 * "Conectar {provedor}" / "Reconectar" (MIDIA-057 a MIDIA-059): provedor válido; `view` no
 * cliente (por ULID sem escopo: outro cliente → 403, inexistente → 404); `create` em
 * CloudConnection (`integrations.manage`); credenciais; `state` preso ao usuário, à sessão, ao
 * cliente e ao provedor; URL de autorização.
 */
export async function startCloudConnection(
  ctx: RequestContext,
  input: { providerSlug: unknown; clientUlid: string },
  session: { sessionId: number },
  deps: CloudOAuthDeps = {},
): Promise<StartCloudResult> {
  const provider = providerFromSlug(input.providerSlug);
  const client = await findClientByUlid(input.clientUlid);
  assertCan(ctx, clientPolicy, 'view', client);
  assertCan(ctx, cloudConnectionPolicy, 'create');
  const storage = storageFor(provider, deps);
  if (!storage.isConfigured()) {
    return { kind: 'not-configured', clientUlid: client.ulid, provider };
  }
  if (ctx.user === null) {
    throw new Error('Conectar a nuvem exige um usuário logado.');
  }
  const state = generateOAuthState();
  await storePendingCloudAuthorization(
    state,
    { userId: ctx.user.id, sessionId: session.sessionId, clientId: client.id, provider },
    (deps.now ?? (() => new Date()))(),
  );
  return { kind: 'redirect', url: storage.authorizationUrl(state) };
}

export interface CompleteCloudInput {
  providerSlug: unknown;
  state: unknown;
  code: unknown;
  error: unknown;
  errorDescription: unknown;
}

export type CompleteCloudResult =
  | { kind: 'invalid-state'; provider: CloudProvider }
  | { kind: 'back'; clientUlid: string; tone: 'success' | 'error'; message: string };

function urlText(value: unknown): string {
  return typeof value === 'string' ? stripUnsafeCharacters(value).trim() : '';
}

/**
 * Callback (MIDIA-060 a MIDIA-068): (1) retira o pedido pelo `state` (uso único, mesmo que
 * falhe adiante, MIDIA-265); (2) usuário, sessão, provedor e validade → senão `invalid-state`
 * (403, sem chamar a API); (3) cliente do pedido sem escopo (excluído → 404, MIDIA-376) e
 * `view` + `create` de novo; (4) `error` (cancelou: motivo com até 160 caracteres, MIDIA-062);
 * (5) sem `code`; (6) troca do code e perfil no orçamento de 8 s; (7) escopo essencial
 * (MIDIA-356); (8) grava. Erro da API vira a mensagem acionável, nunca 500 (MIDIA-063).
 */
export async function completeCloudConnection(
  ctx: RequestContext,
  input: CompleteCloudInput,
  session: { sessionId: number },
  deps: CloudOAuthDeps = {},
): Promise<CompleteCloudResult> {
  const provider = providerFromSlug(input.providerSlug);
  const now = deps.now ?? (() => new Date());
  const log = deps.logger ?? createLogger({ module: 'cloud', action: 'oauth-callback' });
  const pending = await takePendingCloudAuthorization(input.state);
  if (
    pending === null ||
    ctx.user === null ||
    pending.userId !== ctx.user.id ||
    pending.sessionId !== session.sessionId ||
    pending.provider !== provider ||
    pending.expiresAt < now().getTime()
  ) {
    return { kind: 'invalid-state', provider };
  }
  const [client] = await getDb()
    .select()
    .from(clients)
    .where(eq(clients.id, pending.clientId))
    .limit(1);
  if (client === undefined || client.deletedAt !== null) {
    throw new NotFoundError(CLOUD_MESSAGES.clientGone);
  }
  assertCan(ctx, clientPolicy, 'view', client);
  assertCan(ctx, cloudConnectionPolicy, 'create');
  const back = (tone: 'success' | 'error', message: string) =>
    ({ kind: 'back', clientUlid: client.ulid, tone, message }) as const;

  const error = urlText(input.error);
  if (error !== '') {
    return back(
      'error',
      CLOUD_MESSAGES.cancelled(provider, urlText(input.errorDescription) || error),
    );
  }
  const code = typeof input.code === 'string' ? input.code : '';
  if (code === '') {
    return back('error', CLOUD_MESSAGES.noCode(provider));
  }

  const storage = storageFor(provider, deps).withTimeBudget(OAUTH_CALLBACK_BUDGET_MS);
  let tokens: Awaited<ReturnType<CloudStorage['exchangeCode']>>;
  let profile: Awaited<ReturnType<CloudStorage['profile']>>;
  try {
    tokens = await storage.exchangeCode(code);
    if (missingEssentialScope(provider, tokens.scopes)) {
      log.warn(
        { client_id: client.id, provedor: provider, escopos: tokens.scopes },
        'Nuvem: autorização sem a permissão essencial',
      );
      return back('error', CLOUD_MESSAGES.missingScope(provider));
    }
    profile = await storage.profile(tokens.accessToken);
  } catch (caught) {
    if (caught instanceof CloudApiError) {
      return back('error', caught.actionableMessage());
    }
    throw caught;
  }
  const connection = await withTransaction((tx) =>
    persistCloudConnection(tx, ctx, { clientId: client.id, provider, tokens, profile }, now(), log),
  );
  return back(
    'success',
    CLOUD_MESSAGES.connected(provider, client.name, cloudConnectionLabel(connection)),
  );
}
