import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy } from '@/server/authz/policies/client';
import { socialAccountPolicy } from '@/server/authz/policies/social-account';
import { assertCan } from '@/server/authz/policy';
import { getInstagramClient } from '@/server/integrations/instagram';
import type { InstagramApi } from '@/server/integrations/instagram/types';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { generateOAuthState, storePendingAuthorization } from '../oauth-state';
import { findAccountToReconnect } from '../records';

/**
 * "Conectar Instagram" / "Reconectar" (`InstagramOAuthController::redirect`, INSTAGRAM-025 a
 * INSTAGRAM-029, INSTAGRAM-164, INSTAGRAM-165).
 *
 * Ordem do Laravel: (1) `view` no cliente, carregado por ULID sem escopo (outro cliente → 403,
 * inexistente ou arquivado → 404); (2) com `?conta=`, a conta deste cliente e do Instagram
 * (senão 404) e `reconnect` nela; sem `?conta=` (ou vazio), `create` em conta social (criador
 * → 403); (3) integração sem as credenciais → volta à página do cliente com o erro; (4) o
 * `state` amarrado ao usuário, à **sessão** e ao cliente, e a URL de autorização.
 */

export interface StartConnectionInput {
  clientUlid: string;
  /** `?conta=` (ULID da conta a reconectar); ausente, vazio ou não texto = conta nova. */
  accountUlid?: unknown;
}

export type StartConnectionResult =
  | { kind: 'redirect'; url: string }
  | { kind: 'not-configured'; clientUlid: string };

export async function startInstagramConnection(
  ctx: RequestContext,
  input: StartConnectionInput,
  session: { sessionId: number },
  deps: { api?: InstagramApi; now?: Date } = {},
): Promise<StartConnectionResult> {
  const client = await findClientByUlid(input.clientUlid);
  assertCan(ctx, clientPolicy, 'view', client);

  const accountUlid = typeof input.accountUlid === 'string' ? input.accountUlid : '';
  const account = accountUlid === '' ? null : await findAccountToReconnect(client.id, accountUlid);
  if (account !== null) {
    assertCan(ctx, socialAccountPolicy, 'reconnect', account);
  } else {
    assertCan(ctx, socialAccountPolicy, 'create');
  }

  const api = deps.api ?? getInstagramClient();
  if (!api.isConfigured()) {
    return { kind: 'not-configured', clientUlid: client.ulid };
  }
  const userId = ctx.user?.id;
  if (userId === undefined) {
    throw new Error('Conectar o Instagram exige um usuário logado.');
  }
  const state = generateOAuthState();
  await storePendingAuthorization(
    state,
    {
      userId,
      sessionId: session.sessionId,
      clientId: client.id,
      socialAccountId: account?.id ?? null,
    },
    deps.now ?? new Date(),
  );
  return { kind: 'redirect', url: api.authorizationUrl(state) };
}
