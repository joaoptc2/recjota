import 'server-only';
import { and, count, eq, isNull } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import { clients, cloudConnections, mediaAssets } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { CLOUD_MESSAGES } from '@/shared/rules/cloud';

/** Linha de `cloud_connections` (os tokens só cifrados: `readSecretColumn` para ler). */
export type CloudConnectionRow = typeof cloudConnections.$inferSelect;

/**
 * Conexão por ULID **sem** escopo de tenant (MIDIA-185): a negativa vem da policy (403);
 * inexistente ou ULID malformado → 404. Conexão sem cliente ("da agência", sem uso no
 * Laravel) também é 404: nenhuma tela a alcança.
 */
export async function findCloudConnectionByUlid(
  ulid: unknown,
  db: DbOrTx = getDb(),
): Promise<CloudConnectionRow & { clientId: number }> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(CLOUD_MESSAGES.connectionGone);
  }
  const [row] = await db
    .select()
    .from(cloudConnections)
    .where(eq(cloudConnections.ulid, ulid))
    .limit(1);
  if (row === undefined || row.clientId === null) {
    throw new NotFoundError(CLOUD_MESSAGES.connectionGone);
  }
  return row as CloudConnectionRow & { clientId: number };
}

/**
 * Arquivos que dependem da conexão: mídias **não excluídas** importadas por ela (MIDIA-359:
 * a lixeira não conta, como no Laravel).
 */
export async function countConnectionAssets(
  connectionId: number,
  db: DbOrTx = getDb(),
): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.externalAccountId, connectionId), isNull(mediaAssets.deletedAt)));
  return row?.total ?? 0;
}

/** Cliente da conexão (não excluído); excluído ou inexistente → 404. */
export async function findConnectionClient(
  clientId: number,
  db: DbOrTx = getDb(),
): Promise<typeof clients.$inferSelect> {
  const [client] = await db
    .select()
    .from(clients)
    .where(and(eq(clients.id, clientId), isNull(clients.deletedAt)))
    .limit(1);
  if (client === undefined) {
    throw new NotFoundError(CLOUD_MESSAGES.clientGone);
  }
  return client;
}
