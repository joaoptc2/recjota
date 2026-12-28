import 'server-only';
import { and, count, eq, isNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { clientPolicy, mediaAssetPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { type Transaction, withTransaction } from '@/server/db/client';
import { mediaAssets, postMedia, posts } from '@/server/db/schema';
import { DomainError, ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { galleryUsingMedia } from '@/server/modules/galleries/media-guard';
import { getStorage } from '@/server/storage';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';
import { mediaSelectionSchema } from '@/shared/schemas/media';
import { assertAgencyLibrary } from '../access';
import { findMediaAssetByUlid, type MediaAssetRow } from '../queries';
import { MEDIA_MESSAGES } from '../rules';

/**
 * Exclusão de mídia (`DeleteMediaAsset`, MIDIA-035, MIDIA-036):
 *
 * - carrega por ULID sem escopo: inexistente → 404; de cliente fora do
 *   alcance ou sem `media.delete` → 403 pela policy (no Laravel, 404 por
 *   carregar com escopo, MIDIA-255); de outro cliente que a pessoa alcança,
 *   mas não o aberto na biblioteca → recusada (a ação confere o cliente);
 * - numa transação com a linha travada: conta os posts **não excluídos** que
 *   a usam (`post_media`, qualquer status, MIDIA-252, MIDIA-398); com algum,
 *   recusa com a mensagem do Laravel (MIDIA-127); foto ou editada de uma galeria também é
 *   recusada (409 "Esta foto está na galeria…", ESPEC-FASES-2-4 F.9); senão faz o soft delete;
 * - depois do commit apaga do disco o original, a miniatura e o preview (no
 *   Laravel, antes do soft delete: uma falha no banco deixava o registro
 *   apontando para arquivos apagados).
 *
 * `apagarArquivos = false` (MIDIA-362) não existe aqui: nenhum chamador o
 * usava. Mídia não é auditada (MIDIA-344).
 */
export async function deleteMediaAsset(
  ctx: RequestContext,
  assetUlid: string,
  options: { clientId?: number } = {},
): Promise<{ filename: string; message: string }> {
  assertAgencyLibrary(ctx);
  const asset = await findMediaAssetByUlid(assetUlid);
  assertCan(ctx, mediaAssetPolicy, 'delete', asset);
  if (options.clientId !== undefined && asset.clientId !== options.clientId) {
    throw new NotFoundError(MEDIA_MESSAGES.assetNotInLibrary);
  }

  const removed = await withTransaction((tx) => softDeleteMediaInTx(tx, asset.id));

  await deleteAssetFiles(removed);
  return { filename: removed.filename, message: MEDIA_MESSAGES.deleted(removed.filename) };
}

/**
 * Núcleo da exclusão (revisão adversarial da Fase 5: extraído para `removeMaterialFile`, trilha A2),
 * **sem** `assertAgencyLibrary` nem a policy de `media.delete`: quem chama autoriza antes, com a
 * própria regra, e abre a transação (que pode já ter travado outras linhas na ordem global, A.8:
 * pedido → item → mídia). Trava a mídia (`FOR UPDATE`), recusa a que está num post não excluído
 * (409 `media_in_use`) ou numa galeria (409 `media_in_gallery`) e faz o soft delete. Devolve a linha
 * travada: os arquivos saem do disco só **depois do commit** (`deleteAssetFiles`).
 */
export async function softDeleteMediaInTx(
  tx: Transaction,
  assetId: number,
): Promise<MediaAssetRow> {
  const [locked] = await tx
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.id, assetId), isNull(mediaAssets.deletedAt)))
    .for('update')
    .limit(1);
  if (locked === undefined) {
    throw new NotFoundError(MEDIA_MESSAGES.assetNotFound);
  }
  const [{ inUse } = { inUse: 0 }] = await tx
    .select({ inUse: count() })
    .from(postMedia)
    .innerJoin(posts, eq(posts.id, postMedia.postId))
    .where(and(eq(postMedia.mediaAssetId, assetId), isNull(posts.deletedAt)));
  if (inUse > 0) {
    throw new DomainError(MEDIA_MESSAGES.inUse(inUse), {
      code: 'media_in_use',
      status: 409,
      details: { posts: inUse },
    });
  }
  // Foto ou editada de uma galeria (G4): a galeria mostra a prova feita dela e a entrega o
  // original; sair da biblioteca deixaria a galeria sem o arquivo. A transação que põe a foto
  // na galeria trava a mídia FOR SHARE: com a trava desta (FOR UPDATE), uma espera a outra.
  const galleryTitle = await galleryUsingMedia(assetId, tx);
  if (galleryTitle !== null) {
    throw new DomainError(GALLERY_MESSAGES.assetInGallery(galleryTitle), {
      code: 'media_in_gallery',
      status: 409,
    });
  }
  await tx.update(mediaAssets).set({ deletedAt: new Date() }).where(eq(mediaAssets.id, assetId));
  return locked;
}

/** Apaga do disco o original, a miniatura e o preview (depois do commit da exclusão). */
export async function deleteAssetFiles(asset: MediaAssetRow): Promise<void> {
  const storage = getStorage();
  for (const relative of [asset.localPath, asset.localThumbPath, asset.localPreviewPath]) {
    await storage.delete(relative);
  }
}

export interface BulkDeleteResult {
  deleted: string[];
  failures: Array<{ ulid: string; message: string }>;
  message: string;
}

/**
 * "Excluir" (uma ou várias mídias selecionadas) na biblioteca do cliente.
 * Cada mídia segue as regras acima; a recusa de uma não impede as outras e
 * o resultado diz quantas saíram e por que as outras ficaram.
 */
export async function deleteMediaAssets(
  ctx: RequestContext,
  input: { clientUlid: string; assetUlids: unknown },
): Promise<BulkDeleteResult> {
  assertAgencyLibrary(ctx);
  const client = await findClientByUlid(input.clientUlid);
  assertCan(ctx, clientPolicy, 'view', client);
  // Sem `media.delete` no cliente, a ação inteira é recusada (403), não item a item.
  assertCan(ctx, mediaAssetPolicy, 'delete', { clientId: client.id });
  const { assetUlids } = parseInput(mediaSelectionSchema, { assetUlids: input.assetUlids });

  const deleted: string[] = [];
  const names: string[] = [];
  const failures: BulkDeleteResult['failures'] = [];
  for (const ulid of [...new Set(assetUlids)]) {
    try {
      const result = await deleteMediaAsset(ctx, ulid, { clientId: client.id });
      deleted.push(ulid);
      names.push(result.filename);
    } catch (error) {
      if (!(error instanceof DomainError) || error instanceof ForbiddenError) {
        throw error;
      }
      failures.push({ ulid, message: error.message });
    }
  }

  let message: string;
  if (failures.length === 0) {
    message =
      deleted.length === 1 && names[0] !== undefined
        ? MEDIA_MESSAGES.deleted(names[0])
        : MEDIA_MESSAGES.deletedMany(deleted.length);
  } else if (deleted.length === 0 && failures.length === 1) {
    message = failures[0]?.message ?? MEDIA_MESSAGES.assetNotFound;
  } else {
    const kept =
      failures.length === 1
        ? '1 não pôde ser excluída'
        : `${failures.length} não puderam ser excluídas`;
    message =
      `${MEDIA_MESSAGES.deletedMany(deleted.length)} ${kept}: ${failures[0]?.message ?? ''}`.trim();
  }
  return { deleted, failures, message };
}
