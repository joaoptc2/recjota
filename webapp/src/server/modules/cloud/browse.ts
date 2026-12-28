import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { cloudConnectionPolicy } from '@/server/authz/policies/cloud-connection';
import { assertCan } from '@/server/authz/policy';
import type { CloudFile } from '@/server/integrations/cloud';
import {
  CloudApiError,
  type CloudStorageFactory,
  getCloudStorage,
} from '@/server/integrations/cloud';
import { NotFoundError } from '@/server/lib/errors';
import { assertCanUploadToClient } from '@/server/modules/media/access';
import type { CloudItemView, CloudListing } from '@/shared/cloud-view';
import {
  CLOUD_MESSAGES,
  cloudNeedsReconnection,
  cloudSizeLabel,
  isCloudMediaMime,
} from '@/shared/rules/cloud';
import { OAUTH_CALLBACK_BUDGET_MS } from '@/shared/rules/integrations';
import { cloudBrowseSchema } from '@/shared/schemas/cloud';
import { findCloudConnectionByUlid, findConnectionClient } from './records';
import { cloudTokenSession } from './tokens';

/** Linha do seletor (MIDIA-204): pasta, imagem, vídeo ou "não é mídia". */
export function cloudItemView(file: CloudFile): CloudItemView {
  const kind = file.isFolder
    ? 'folder'
    : file.mimeType?.startsWith('video/')
      ? 'video'
      : file.mimeType?.startsWith('image/')
        ? 'image'
        : 'other';
  return {
    id: file.id,
    name: file.name,
    kind,
    isMedia: !file.isFolder && isCloudMediaMime(file.mimeType),
    sizeLabel: file.isFolder ? null : cloudSizeLabel(file.sizeBytes),
  };
}

/**
 * Lista uma pasta da conexão no seletor (`CloudPicker::items`, MIDIA-093, MIDIA-094,
 * MIDIA-339, MIDIA-395). **Toda listagem autoriza** (no Laravel só `open` e `import`
 * autorizavam): `view` na conexão e `media.upload` no cliente dela (conexão de outro cliente →
 * 403 por ULID). Conexão a refazer → `broken` com o `last_error`; renovação recusada ou 401
 * da lista confirmado pela renovação (a conexão vira `expired` ali mesmo, com o aviso; ver
 * `cloudTokenSession`) → `broken` com a instrução; outro erro do provedor →
 * `error` com a mensagem acionável, mostrada junto da lista (no Laravel o erro da listagem não
 * aparecia).
 *
 * **Um prazo só por requisição** (8 s, MIDIA-237): começa a contar aqui e cobre a espera pela
 * trava de outra renovação, a renovação do token e a lista — a mesma instância do cliente (o
 * mesmo prazo) vai para as duas chamadas. O que passa vira o erro de rede junto da lista.
 */
export async function listCloudFolder(
  ctx: RequestContext,
  input: unknown,
  deps: { storage?: CloudStorageFactory; budgetMs?: number } = {},
): Promise<CloudListing> {
  const deadline = Date.now() + (deps.budgetMs ?? OAUTH_CALLBACK_BUDGET_MS);
  const parsed = cloudBrowseSchema.safeParse(input);
  if (!parsed.success) {
    throw new NotFoundError(CLOUD_MESSAGES.connectionGone);
  }
  const connection = await findCloudConnectionByUlid(parsed.data.connectionUlid);
  assertCan(ctx, cloudConnectionPolicy, 'view', connection);
  const client = await findConnectionClient(connection.clientId);
  assertCanUploadToClient(ctx, client);
  if (cloudNeedsReconnection(connection.status)) {
    return { kind: 'broken', message: connection.lastError ?? CLOUD_MESSAGES.brokenDefault };
  }
  const storage = (deps.storage ?? ((provider) => getCloudStorage(provider)))(
    connection.provider,
  ).withDeadline(deadline);
  try {
    const session = cloudTokenSession(connection, { storage: () => storage, deadline });
    const files = await session.call((token) => storage.listChildren(token, parsed.data.folderId));
    return { kind: 'items', items: files.map(cloudItemView) };
  } catch (error) {
    // Renovação recusada, ou 401 da lista confirmado pela renovação (a conexão acabou de virar
    // `expired`, com o aviso; MIDIA-262): a tela troca a lista pela caixa "precisa ser refeita"
    // com "Reconectar" (MIDIA-395, MIDIA-199).
    if (error instanceof CloudApiError && error.isAuthorizationLost()) {
      return { kind: 'broken', message: error.actionableMessage() };
    }
    if (error instanceof CloudApiError) {
      return { kind: 'error', message: error.actionableMessage() };
    }
    throw error;
  }
}
