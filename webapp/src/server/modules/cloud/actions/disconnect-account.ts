import 'server-only';
import { eq } from 'drizzle-orm';
import { auditModelChange, recordActivity } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import { cloudConnectionPolicy } from '@/server/authz/policies/cloud-connection';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { clients, cloudConnections, MorphType } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { instagramEnabled } from '@/server/lib/features';
import { createLogger } from '@/server/lib/logger';
import { ConnectionStatus } from '@/shared/enums/connection-status';
import { CLOUD_MESSAGES, cloudConnectionLabel } from '@/shared/rules/cloud';
import { countConnectionAssets, findCloudConnectionByUlid } from '../records';

/**
 * "Desconectar" uma nuvem (`DisconnectCloudAccount`, MIDIA-074 a MIDIA-076, MIDIA-165,
 * MIDIA-261, MIDIA-359): `delete` na conexão (`integrations.manage` + alcança o cliente; outro
 * cliente → 403 por ULID). Na transação, com a linha travada: apaga access token, refresh
 * token e validade, grava `revoked` com a instrução de reconectar e audita (`updated` +
 * `disconnect` com os arquivos afetados — só os não excluídos). Os arquivos importados
 * continuam na biblioteca, com miniatura, e só publicam depois de reconectar. Não chama o
 * endpoint de revogação do provedor (como no Laravel). Aceita conexão em qualquer situação
 * (MIDIA-261); a tela só oferece "Desconectar" na conexão saudável.
 */
export async function disconnectCloudAccount(
  ctx: RequestContext,
  input: { connectionUlid: unknown },
  now: Date = new Date(),
): Promise<{ message: string; clientUlid: string }> {
  const connection = await findCloudConnectionByUlid(input.connectionUlid);
  assertCan(ctx, cloudConnectionPolicy, 'delete', connection);

  return withTransaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(cloudConnections)
      .where(eq(cloudConnections.id, connection.id))
      .for('update')
      .limit(1);
    if (locked === undefined) {
      throw new NotFoundError(CLOUD_MESSAGES.connectionGone);
    }
    const affected = await countConnectionAssets(locked.id, tx);
    const [after] = await tx
      .update(cloudConnections)
      .set({
        accessToken: null,
        refreshToken: null,
        tokenExpiresAt: null,
        status: ConnectionStatus.Revoked,
        lastError: CLOUD_MESSAGES.disconnectedLastError,
        updatedAt: now,
      })
      .where(eq(cloudConnections.id, locked.id))
      .returning();
    await auditModelChange(
      {
        model: 'CloudConnection',
        event: 'updated',
        subjectId: locked.id,
        before: locked,
        after,
        causer: ctx,
      },
      tx,
    );
    const label = cloudConnectionLabel(locked);
    await recordActivity(
      {
        logName: 'CloudConnection',
        description: 'Conexão de nuvem desfeita',
        event: 'disconnect',
        subject: { type: MorphType.CloudConnection, id: locked.id },
        causerId: ctx.user?.id ?? null,
        properties: { provedor: locked.provider, conta: label, assets_afetados: affected },
      },
      tx,
    );
    const [client] = await tx
      .select({ ulid: clients.ulid })
      .from(clients)
      .where(eq(clients.id, connection.clientId))
      .limit(1);
    createLogger({ module: 'cloud' }).info(
      { provedor: locked.provider, client_id: locked.clientId, conta: label, assets: affected },
      'Nuvem: conta desconectada',
    );
    return {
      message: CLOUD_MESSAGES.disconnected(locked.provider, affected, instagramEnabled()),
      clientUlid: client?.ulid ?? '',
    };
  });
}
