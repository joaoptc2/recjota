import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import { campaigns, clients } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { CAMPAIGN_MESSAGES } from '@/shared/rules/campaigns';

export type CampaignRow = typeof campaigns.$inferSelect;

/**
 * Campanha por ULID com o cliente, **sem** escopo de tenant (quem chama
 * autoriza pela policy: 403 para campanha de cliente alheio) e sem as
 * excluídas: ULID malformado, inexistente ou excluída → 404; de cliente
 * arquivado → 404 (as telas não mostram esses clientes).
 */
export async function findCampaignByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
  options: { forUpdate?: boolean } = {},
): Promise<{ campaign: CampaignRow; client: typeof clients.$inferSelect | null }> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(CAMPAIGN_MESSAGES.campaignNotFound);
  }
  const query = db
    .select({ campaign: campaigns, client: clients })
    .from(campaigns)
    .leftJoin(clients, and(eq(clients.id, campaigns.clientId), isNull(clients.deletedAt)))
    .where(and(eq(campaigns.ulid, ulid), isNull(campaigns.deletedAt)))
    .limit(1);
  const [row] = options.forUpdate ? await query.for('update', { of: campaigns }) : await query;
  if (row === undefined) {
    throw new NotFoundError(CAMPAIGN_MESSAGES.campaignNotFound);
  }
  return row;
}
