import 'server-only';
import { eq } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { cloudConnectionPolicy } from '@/server/authz/policies/cloud-connection';
import { assertCan } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { cloudConnections } from '@/server/db/schema';
import { CloudApiError, googlePickerSettings } from '@/server/integrations/cloud';
import { NotFoundError } from '@/server/lib/errors';
import { CloudProvider } from '@/shared/enums/cloud-provider';
import { CLOUD_MESSAGES, cloudNeedsReconnection } from '@/shared/rules/cloud';
import { OAUTH_CALLBACK_BUDGET_MS } from '@/shared/rules/integrations';
import { findCloudConnectionByUlid } from './records';
import { type CloudTokenDeps, validCloudAccessToken } from './tokens';

export type PickerTokenResult =
  /** `lost`: a conexão precisa ser refeita (a tela troca o botão pela caixa "Reconectar"). */
  | { kind: 'reconnect'; message: string; lost: boolean }
  | {
      kind: 'token';
      accessToken: string;
      expiresAt: string | null;
      apiKey: string | null;
      appId: string | null;
    };

/**
 * Token para o Google Picker (`CloudOAuthController::token`, MIDIA-077 a MIDIA-080,
 * MIDIA-188, MIDIA-264): o único ponto em que um token sai do servidor, e só para quem tem
 * `view` na conexão (`media.view` no cliente: o criador pode; gestor de outro cliente → 403,
 * antes do 404 de provedor). Conexão a refazer → recusa com o `last_error`; renovação que
 * falha → recusa com a mensagem acionável (perda de autorização já marca `expired` e avisa).
 * A espera pela trava e a renovação cabem num prazo só de 8 s, contado aqui (MIDIA-237).
 */
export async function issuePickerToken(
  ctx: RequestContext,
  input: { connectionUlid: unknown },
  deps: Omit<CloudTokenDeps, 'deadline'> & { budgetMs?: number } = {},
): Promise<PickerTokenResult> {
  const deadline = Date.now() + (deps.budgetMs ?? OAUTH_CALLBACK_BUDGET_MS);
  const connection = await findCloudConnectionByUlid(input.connectionUlid);
  assertCan(ctx, cloudConnectionPolicy, 'view', connection);
  if (connection.provider !== CloudProvider.GoogleDrive) {
    throw new NotFoundError('O seletor do Google só serve para conexões do Google Drive.');
  }
  if (cloudNeedsReconnection(connection.status)) {
    return {
      kind: 'reconnect',
      message: connection.lastError ?? CLOUD_MESSAGES.pickerReconnect,
      lost: true,
    };
  }
  let accessToken: string;
  try {
    accessToken = await validCloudAccessToken(connection, {
      storage: deps.storage,
      now: deps.now,
      logger: deps.logger,
      deadline,
    });
  } catch (error) {
    if (error instanceof CloudApiError) {
      return {
        kind: 'reconnect',
        message: error.actionableMessage(),
        lost: error.isAuthorizationLost(),
      };
    }
    throw error;
  }
  const [fresh] = await getDb()
    .select({ tokenExpiresAt: cloudConnections.tokenExpiresAt })
    .from(cloudConnections)
    .where(eq(cloudConnections.id, connection.id))
    .limit(1);
  const settings = googlePickerSettings();
  return {
    kind: 'token',
    accessToken,
    expiresAt: fresh?.tokenExpiresAt?.toISOString() ?? null,
    apiKey: settings.apiKey,
    appId: settings.appId,
  };
}
