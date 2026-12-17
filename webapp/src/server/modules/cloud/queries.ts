import 'server-only';
import { and, asc, count, eq, isNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy } from '@/server/authz/policies/client';
import { cloudConnectionPolicy } from '@/server/authz/policies/cloud-connection';
import { assertCan, can } from '@/server/authz/policy';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { cloudConnections, mediaAssets } from '@/server/db/schema';
import { formatDate } from '@/server/lib/dates';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { canUploadToClient } from '@/server/modules/media/access';
import type { ClientCloudSection, CloudPickerData, CloudPickerProvider } from '@/shared/cloud-view';
import { CloudProvider } from '@/shared/enums/cloud-provider';
import { ConnectionStatus } from '@/shared/enums/connection-status';
import { CLOUD_ROUTES, cloudConnectionLabel, cloudNeedsReconnection } from '@/shared/rules/cloud';

/**
 * Bloco "Arquivos na nuvem" da página do cliente (MIDIA-205 a MIDIA-208, MIDIA-359, MIDIA-366,
 * CLIENTES-142, CLIENTES-144): `view` no cliente; "Conectar Google Drive" e "Conectar
 * OneDrive" (nessa ordem) sempre para quem tem `create` em CloudConnection; uma linha por
 * conexão, na ordem de criação, com os arquivos importados não excluídos, a data do
 * consentimento no fuso do cliente, o último erro quando precisa reconectar, "Reconectar"
 * (`update`) ou "Desconectar" (`delete`, só na saudável, como a tela do Laravel).
 */
export async function getClientCloudSection(
  ctx: RequestContext,
  clientUlid: string,
): Promise<ClientCloudSection> {
  const client = await findClientByUlid(clientUlid);
  assertCan(ctx, clientPolicy, 'view', client);
  const db = getDb();
  const rows = await db
    .select()
    .from(cloudConnections)
    .where(
      and(tenantScope(ctx, cloudConnections.clientId), eq(cloudConnections.clientId, client.id)),
    )
    .orderBy(asc(cloudConnections.id));
  const counts = await db
    .select({ connectionId: mediaAssets.externalAccountId, total: count() })
    .from(mediaAssets)
    .where(
      and(
        tenantScope(ctx, mediaAssets.clientId),
        eq(mediaAssets.clientId, client.id),
        isNull(mediaAssets.deletedAt),
      ),
    )
    .groupBy(mediaAssets.externalAccountId);
  const byConnection = new Map(counts.map((row) => [row.connectionId, row.total]));
  const canConnect = can(ctx, cloudConnectionPolicy, 'create');
  return {
    canConnect,
    connectLinks: canConnect
      ? CloudProvider.values.map((provider) => ({
          provider,
          label: CloudProvider.label(provider),
          href: CLOUD_ROUTES.connect(provider, client.ulid),
        }))
      : [],
    connections: rows.map((row) => {
      const broken = cloudNeedsReconnection(row.status);
      const target = { clientId: client.id };
      return {
        ulid: row.ulid,
        provider: row.provider,
        providerLabel: CloudProvider.label(row.provider),
        label: cloudConnectionLabel(row),
        assetCount: byConnection.get(row.id) ?? 0,
        authorizedOn:
          row.consentGivenAt === null ? null : formatDate(row.consentGivenAt, client.timezone),
        statusLabel: ConnectionStatus.label(row.status),
        healthy: ConnectionStatus.isHealthy(row.status),
        lastError: broken && row.lastError ? row.lastError : null,
        reconnectHref:
          broken && can(ctx, cloudConnectionPolicy, 'update', target)
            ? CLOUD_ROUTES.connect(row.provider, client.ulid)
            : null,
        canDisconnect: !broken && can(ctx, cloudConnectionPolicy, 'delete', target),
      };
    }),
  };
}

/**
 * Seletor de nuvem da biblioteca (MIDIA-090, MIDIA-186, MIDIA-197): só as conexões do
 * cliente aberto, por provedor e e-mail; por provedor, as contas (com " (reconectar)" nas
 * quebradas) e o link de conectar para quem pode criar conexão. Sem `media.upload` no
 * cliente, nada (`null`): o seletor só aparece para quem envia mídia.
 */
export async function getLibraryCloudPicker(
  ctx: RequestContext,
  clientUlid: string,
  folderUlid: string | null,
): Promise<CloudPickerData | null> {
  const client = await findClientByUlid(clientUlid);
  if (!canUploadToClient(ctx, client.id)) {
    return null;
  }
  const rows = await getDb()
    .select({
      ulid: cloudConnections.ulid,
      provider: cloudConnections.provider,
      accountEmail: cloudConnections.accountEmail,
      accountName: cloudConnections.accountName,
      status: cloudConnections.status,
      lastError: cloudConnections.lastError,
    })
    .from(cloudConnections)
    .where(
      and(tenantScope(ctx, cloudConnections.clientId), eq(cloudConnections.clientId, client.id)),
    )
    .orderBy(
      asc(cloudConnections.provider),
      asc(cloudConnections.accountEmail),
      asc(cloudConnections.id),
    );
  const canConnect = can(ctx, cloudConnectionPolicy, 'create');
  const providers: CloudPickerProvider[] = CloudProvider.values.map((provider) => ({
    provider,
    label: CloudProvider.label(provider),
    connections: rows
      .filter((row) => row.provider === provider)
      .map((row) => ({
        ulid: row.ulid,
        label: cloudConnectionLabel(row),
        needsReconnection: cloudNeedsReconnection(row.status),
        lastError: row.lastError,
      })),
    connectHref: canConnect ? CLOUD_ROUTES.connect(provider, client.ulid) : null,
  }));
  return { clientUlid: client.ulid, folderUlid, providers };
}
