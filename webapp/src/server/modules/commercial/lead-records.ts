import 'server-only';
import { eq } from 'drizzle-orm';
import type { CommercialLeadRecord } from '@/server/authz/policies/records';
import { type DbOrTx, getDb } from '@/server/db/client';
import { clients, commercialLeads, serviceCatalogItems } from '@/server/db/schema';
import { ConflictError, NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';

/**
 * Carga sem escopo, por ULID, do contato e do serviço do catálogo (ESPEC-FASES-2-4, G.5): ULID
 * malformado ou inexistente → 404; a negativa de acesso vem da policy (403), como no resto do
 * webapp. A versão `forUpdate` trava a linha na transação do caso de uso (ordem global de G.5:
 * o contato antes dos orçamentos dele).
 */

export type LeadRow = typeof commercialLeads.$inferSelect;
export type CatalogItemRow = typeof serviceCatalogItems.$inferSelect;

const CATALOG_NOT_FOUND =
  'Não encontramos este serviço. Ele pode ter sido apagado. Volte para o catálogo.';

export async function findLeadByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
  options: { forUpdate?: boolean } = {},
): Promise<LeadRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(COMMERCIAL_SCREEN_MESSAGES.leads.notFound);
  }
  const query = db.select().from(commercialLeads).where(eq(commercialLeads.ulid, ulid)).limit(1);
  const [lead] = options.forUpdate ? await query.for('update') : await query;
  if (lead === undefined) {
    throw new NotFoundError(COMMERCIAL_SCREEN_MESSAGES.leads.notFound);
  }
  return lead;
}

export function leadRecord(lead: LeadRow): CommercialLeadRecord {
  return { ownerUserId: lead.ownerUserId, createdBy: lead.createdBy, status: lead.status };
}

/** 409 "Este contato já virou cliente (Clínica Sol)." com o nome do cliente em que ele virou. */
export async function convertedLeadConflict(db: DbOrTx, lead: LeadRow): Promise<ConflictError> {
  const [client] =
    lead.convertedClientId === null
      ? []
      : await db
          .select({ name: clients.name })
          .from(clients)
          .where(eq(clients.id, lead.convertedClientId))
          .limit(1);
  return new ConflictError(COMMERCIAL_MESSAGES.leads.alreadyConverted(client?.name ?? 'excluído'));
}

export async function findCatalogItemByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
  options: { forUpdate?: boolean } = {},
): Promise<CatalogItemRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(CATALOG_NOT_FOUND);
  }
  const query = db
    .select()
    .from(serviceCatalogItems)
    .where(eq(serviceCatalogItems.ulid, ulid))
    .limit(1);
  const [item] = options.forUpdate ? await query.for('update') : await query;
  if (item === undefined) {
    throw new NotFoundError(CATALOG_NOT_FOUND);
  }
  return item;
}
