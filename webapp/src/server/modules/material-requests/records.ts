import 'server-only';
import { and, asc, count, eq, inArray, isNull, sql, sum } from 'drizzle-orm';
import { type DbOrTx, getDb, type Transaction } from '@/server/db/client';
import { clients, materialRequestItems, materialRequests, mediaAssets } from '@/server/db/schema';
import { NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { MATERIAL_MESSAGES } from '@/shared/rules/material-requests';

/**
 * Leituras e travas dos pedidos de material (ESPEC-FASE-5, A-D19 a A-D26; trilha A2). Carga por
 * ULID **sem** escopo de tenant: quem chama autoriza pela policy (registro de outro cliente → 403,
 * ULID malformado ou inexistente → 404). Ordem global das travas (A.8): `material_requests` →
 * `material_request_items` → `media_folders` → `media_assets`.
 */

export type MaterialRequestRow = typeof materialRequests.$inferSelect;
export type MaterialRequestItemRow = typeof materialRequestItems.$inferSelect;

export interface RequestWithClient {
  request: MaterialRequestRow;
  client: { id: number; ulid: string; name: string; timezone: string | null; active: boolean };
}

/** Pedido por ULID com o cliente (arquivado: `active = false`). */
export async function findMaterialRequestByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<RequestWithClient> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(MATERIAL_MESSAGES.requestNotFound);
  }
  const [row] = await db
    .select({
      request: materialRequests,
      clientId: clients.id,
      clientUlid: clients.ulid,
      clientName: clients.name,
      clientTimezone: clients.timezone,
      clientDeletedAt: clients.deletedAt,
    })
    .from(materialRequests)
    .innerJoin(clients, eq(clients.id, materialRequests.clientId))
    .where(eq(materialRequests.ulid, ulid))
    .limit(1);
  if (row === undefined) {
    throw new NotFoundError(MATERIAL_MESSAGES.requestNotFound);
  }
  return {
    request: row.request,
    client: {
      id: row.clientId,
      ulid: row.clientUlid,
      name: row.clientName,
      timezone: row.clientTimezone,
      active: row.clientDeletedAt === null,
    },
  };
}

export interface ItemWithRequest extends RequestWithClient {
  item: MaterialRequestItemRow;
}

/** Item por ULID, com o pedido e o cliente. */
export async function findMaterialItemByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
): Promise<ItemWithRequest> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(MATERIAL_MESSAGES.itemNotFound);
  }
  const [row] = await db
    .select({
      item: materialRequestItems,
      request: materialRequests,
      clientId: clients.id,
      clientUlid: clients.ulid,
      clientName: clients.name,
      clientTimezone: clients.timezone,
      clientDeletedAt: clients.deletedAt,
    })
    .from(materialRequestItems)
    .innerJoin(materialRequests, eq(materialRequests.id, materialRequestItems.requestId))
    .innerJoin(clients, eq(clients.id, materialRequests.clientId))
    .where(eq(materialRequestItems.ulid, ulid))
    .limit(1);
  if (row === undefined) {
    throw new NotFoundError(MATERIAL_MESSAGES.itemNotFound);
  }
  return {
    item: row.item,
    request: row.request,
    client: {
      id: row.clientId,
      ulid: row.clientUlid,
      name: row.clientName,
      timezone: row.clientTimezone,
      active: row.clientDeletedAt === null,
    },
  };
}

/** Trava o pedido (`FOR UPDATE` para mudar a situação; `FOR SHARE` para conferir que segue igual). */
export async function lockMaterialRequest(
  tx: Transaction,
  requestId: number,
  mode: 'update' | 'share' = 'update',
): Promise<MaterialRequestRow> {
  const [row] = await tx
    .select()
    .from(materialRequests)
    .where(eq(materialRequests.id, requestId))
    .for(mode)
    .limit(1);
  if (row === undefined) {
    throw new NotFoundError(MATERIAL_MESSAGES.requestNotFound);
  }
  return row;
}

/** Trava um item (depois do pedido). */
export async function lockMaterialItem(
  tx: Transaction,
  itemId: number,
): Promise<MaterialRequestItemRow> {
  const [row] = await tx
    .select()
    .from(materialRequestItems)
    .where(eq(materialRequestItems.id, itemId))
    .for('update')
    .limit(1);
  if (row === undefined) {
    throw new NotFoundError(MATERIAL_MESSAGES.itemNotFound);
  }
  return row;
}

/** Todos os itens do pedido, na ordem do checklist (sem trava). */
export async function itemsOfRequest(
  db: DbOrTx,
  requestId: number,
): Promise<MaterialRequestItemRow[]> {
  return db
    .select()
    .from(materialRequestItems)
    .where(eq(materialRequestItems.requestId, requestId))
    .orderBy(asc(materialRequestItems.position), asc(materialRequestItems.id));
}

/** Arquivos (não excluídos) de um item. */
export async function filesOfItem(db: DbOrTx, itemId: number): Promise<number> {
  const [row] = await db
    .select({ files: count() })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.materialRequestItemId, itemId), isNull(mediaAssets.deletedAt)));
  return Number(row?.files ?? 0);
}

/** Arquivos e bytes (não excluídos) de um pedido inteiro. */
export async function filesOfRequest(
  db: DbOrTx,
  requestId: number,
): Promise<{ files: number; bytes: number }> {
  const [row] = await db
    .select({ files: count(), bytes: sum(mediaAssets.sizeBytes) })
    .from(mediaAssets)
    .innerJoin(materialRequestItems, eq(materialRequestItems.id, mediaAssets.materialRequestItemId))
    .where(and(eq(materialRequestItems.requestId, requestId), isNull(mediaAssets.deletedAt)));
  return { files: Number(row?.files ?? 0), bytes: Number(row?.bytes ?? 0) };
}

/** Quantos arquivos (não excluídos) tem cada item, por id. */
export async function fileCountsByItem(
  db: DbOrTx,
  itemIds: readonly number[],
): Promise<Map<number, number>> {
  if (itemIds.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({ itemId: mediaAssets.materialRequestItemId, files: count() })
    .from(mediaAssets)
    .where(
      and(inArray(mediaAssets.materialRequestItemId, [...itemIds]), isNull(mediaAssets.deletedAt)),
    )
    .groupBy(mediaAssets.materialRequestItemId);
  const map = new Map<number, number>();
  for (const row of rows) {
    if (row.itemId !== null) {
      map.set(row.itemId, Number(row.files));
    }
  }
  return map;
}

/** Trava consultiva por pedido: dois envios ao mesmo pedido contam os limites em fila. */
export async function lockRequestUploads(tx: Transaction, requestId: number): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`material-upload:${requestId}`}, 0))`,
  );
}
