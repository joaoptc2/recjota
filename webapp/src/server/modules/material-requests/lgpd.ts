import 'server-only';
import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { materialRequestItems, materialRequests, mediaAssets } from '@/server/db/schema';
import { exportRow } from '@/server/modules/lgpd/export-rows';

/**
 * `pedidos_de_material.json` da exportação LGPD (ESPEC-FASE-5, FA.7; a trilha X1 põe no .zip): cada
 * pedido do cliente com os itens dentro (`itens`) e, em cada item, os arquivos que o cliente mandou
 * (`arquivos`: ULID e nome; o arquivo em si vai pela biblioteca, `midias/`). Colunas em snake_case,
 * como as outras tabelas (`exportRow`). Na transação (ou conexão) de quem exporta, sem trava.
 */
export async function exportMaterialRequestRows(
  db: DbOrTx,
  clientId: number,
): Promise<Record<string, unknown>[]> {
  const requests = await db
    .select()
    .from(materialRequests)
    .where(eq(materialRequests.clientId, clientId))
    .orderBy(asc(materialRequests.id));
  if (requests.length === 0) {
    return [];
  }
  const items = await db
    .select()
    .from(materialRequestItems)
    .where(eq(materialRequestItems.clientId, clientId))
    .orderBy(
      asc(materialRequestItems.requestId),
      asc(materialRequestItems.position),
      asc(materialRequestItems.id),
    );
  const files = await db
    .select({
      itemId: mediaAssets.materialRequestItemId,
      ulid: mediaAssets.ulid,
      filename: mediaAssets.filename,
    })
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.clientId, clientId),
        isNotNull(mediaAssets.materialRequestItemId),
        isNull(mediaAssets.deletedAt),
      ),
    )
    .orderBy(asc(mediaAssets.id));

  const filesByItem = new Map<number, Array<{ ulid: string; nome: string }>>();
  for (const file of files) {
    if (file.itemId === null) continue;
    const list = filesByItem.get(file.itemId) ?? [];
    list.push({ ulid: file.ulid, nome: file.filename });
    filesByItem.set(file.itemId, list);
  }
  const itemsByRequest = new Map<number, Record<string, unknown>[]>();
  for (const item of items) {
    const list = itemsByRequest.get(item.requestId) ?? [];
    list.push({
      ...exportRow(materialRequestItems, item),
      arquivos: filesByItem.get(item.id) ?? [],
    });
    itemsByRequest.set(item.requestId, list);
  }
  return requests.map((request) => ({
    ...exportRow(materialRequests, request),
    itens: itemsByRequest.get(request.id) ?? [],
  }));
}
