import 'server-only';
import { and, count, eq, isNull, or } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { Permission } from '@/server/authz/permissions';
import { materialRequestItemPolicy } from '@/server/authz/policies';
import { allows, can, isAgency } from '@/server/authz/policy';
import { type DbOrTx, getDb, type Transaction, withTransaction } from '@/server/db/client';
import {
  galleryItems,
  imageConsentMedia,
  materialRequestItems,
  mediaAssets,
  mediaFolders,
  postMedia,
  posts,
} from '@/server/db/schema';
import {
  ConflictError,
  DomainError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { parseInput } from '@/server/lib/validation';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { deleteAssetFiles, softDeleteMediaInTx } from '@/server/modules/media/actions/delete-media';
import type { UploadTarget } from '@/server/modules/media/actions/upload-media';
import { findMediaAssetByUlid, type MediaAssetRow } from '@/server/modules/media/queries';
import {
  AppModule,
  MaterialItemKind,
  MaterialItemStatus,
  MaterialRequestStatus,
} from '@/shared/enums';
import {
  clientCanChangeItem,
  MATERIAL_MESSAGES,
  MATERIAL_UPLOAD_LIMITS,
} from '@/shared/rules/material-requests';
import { materialFileRefSchema } from '@/shared/schemas/material-requests';
import {
  filesOfItem,
  filesOfRequest,
  findMaterialItemByUlid,
  type ItemWithRequest,
  lockMaterialItem,
  lockMaterialRequest,
  lockRequestUploads,
} from '../records';
import { itemRecord } from './items';
import { ensureRequestFolderInTx } from './requests';

/**
 * Arquivos dos itens de pedido (ESPEC-FASE-5, A-D22 e FA.4 com a revisão adversarial; trilha A2).
 *
 * - O portal não vira biblioteca: o usuário do cliente só envia pelo item (`?pedido=<ULID do
 *   item>`), com `briefs.create` + `media.upload` na área `briefings` (`materialRequestItemPolicy.upload`).
 *   A agência envia pelo mesmo caminho para "Registrar em nome do cliente" (`review` + `media.upload`
 *   na área `briefings`). O arquivo cai na pasta "Pedidos de material/{título}".
 * - Limites (proteção do disco): 30 arquivos por item, 200 arquivos e 5 GB por pedido, conferidos
 *   antes de ler o corpo e de novo, com a trava do pedido, ao ligar o arquivo ao item.
 * - Remover: só quem enviou (ou a agência com `media.delete`), item não aceito, pedido não
 *   cancelado, mídia sem uso em post, galeria ou termo; apaga pelo núcleo de `deleteMediaAsset`.
 */

const FILE_STATUS_ALLOWED = new Set<MaterialItemStatus>([
  MaterialItemStatus.Pending,
  MaterialItemStatus.Sent,
  MaterialItemStatus.Unavailable,
]);

class MaterialLimitError extends DomainError {
  constructor(message: string) {
    super(message, { code: 'material_limit', status: 413 });
  }
}

/** Pode enviar arquivo a este item? Cliente pela policy; agência para registrar em nome. */
export function canUploadToItem(ctx: RequestContext, found: ItemWithRequest): boolean {
  const record = itemRecord(found);
  if (can(ctx, materialRequestItemPolicy, 'upload', record)) {
    return true;
  }
  return (
    isAgency(ctx) &&
    can(ctx, materialRequestItemPolicy, 'review', record) &&
    allows(ctx, Permission.MediaUpload, found.request.clientId, AppModule.Briefings)
  );
}

function assertItemAcceptsFiles(
  found: Pick<ItemWithRequest, 'item' | 'request'>,
  agency: boolean,
): void {
  const { request, item } = found;
  if (request.status === MaterialRequestStatus.Canceled) {
    throw new ConflictError(agency ? MATERIAL_MESSAGES.canceledAgency : MATERIAL_MESSAGES.canceled);
  }
  if (request.status === MaterialRequestStatus.Completed) {
    throw new ConflictError(
      agency ? MATERIAL_MESSAGES.completedAgency : MATERIAL_MESSAGES.completed,
    );
  }
  if (request.status !== MaterialRequestStatus.Open) {
    throw new NotFoundError(MATERIAL_MESSAGES.requestNotFound);
  }
  if (item.kind !== MaterialItemKind.Media) {
    throw new ValidationError(
      { arquivo: [MATERIAL_MESSAGES.textItemNoUpload] },
      MATERIAL_MESSAGES.textItemNoUpload,
    );
  }
  if (item.status === MaterialItemStatus.Accepted) {
    throw new ConflictError(
      agency ? MATERIAL_MESSAGES.itemClosedAgency : MATERIAL_MESSAGES.itemAccepted,
    );
  }
  if (!FILE_STATUS_ALLOWED.has(item.status)) {
    throw new ConflictError(
      agency ? MATERIAL_MESSAGES.itemClosedAgency : MATERIAL_MESSAGES.itemDismissed,
    );
  }
}

async function assertWithinLimits(
  db: DbOrTx,
  found: Pick<ItemWithRequest, 'item' | 'request'>,
  incomingBytes: number,
): Promise<void> {
  if ((await filesOfItem(db, found.item.id)) >= MATERIAL_UPLOAD_LIMITS.filesPerItem) {
    throw new MaterialLimitError(MATERIAL_MESSAGES.filesPerItem);
  }
  const totals = await filesOfRequest(db, found.request.id);
  if (
    totals.files >= MATERIAL_UPLOAD_LIMITS.filesPerRequest ||
    totals.bytes + incomingBytes > MATERIAL_UPLOAD_LIMITS.bytesPerRequest
  ) {
    throw new MaterialLimitError(MATERIAL_MESSAGES.requestFull);
  }
}

export interface MaterialUploadPlan {
  found: ItemWithRequest;
  target: UploadTarget;
  agency: boolean;
}

/**
 * Tudo o que se confere **antes** de ler o corpo do envio por pedido: item por ULID (malformado ou
 * inexistente → 404), quem pode enviar (403), situação do pedido e do item (409), tipo do item (422),
 * limites (413, com o tamanho declarado) e a pasta do pedido (criada de novo se a agência a apagou).
 */
export async function prepareMaterialUpload(
  ctx: RequestContext,
  input: { itemUlid: string; clientUlid: string | null; declaredBytes: number },
): Promise<MaterialUploadPlan> {
  const found = await findMaterialItemByUlid(input.itemUlid);
  if (
    input.clientUlid !== null &&
    input.clientUlid !== '' &&
    input.clientUlid !== found.client.ulid
  ) {
    throw new NotFoundError(MATERIAL_MESSAGES.itemNotFound);
  }
  if (!found.client.active) {
    throw new NotFoundError(MATERIAL_MESSAGES.clientArchived);
  }
  if (!can(ctx, materialRequestItemPolicy, 'view', itemRecord(found)) && !isAgency(ctx)) {
    throw new ForbiddenError();
  }
  const agency = isAgency(ctx);
  assertItemAcceptsFiles(found, agency);
  if (!canUploadToItem(ctx, found)) {
    throw new ForbiddenError();
  }
  await assertWithinLimits(getDb(), found, Math.max(0, input.declaredBytes));

  const folderId = await withTransaction(async (tx) => {
    const request = await lockMaterialRequest(tx, found.request.id, 'update');
    return ensureRequestFolderInTx(tx, request);
  });
  const [folder] = await getDb()
    .select()
    .from(mediaFolders)
    .where(and(eq(mediaFolders.id, folderId), eq(mediaFolders.clientId, found.client.id)))
    .limit(1);
  const client = await findClientByUlid(found.client.ulid);
  return { found, agency, target: { client, folder: folder ?? null } };
}

export interface AttachOutcome {
  /** O arquivo conta para este item agora. */
  attached: boolean;
  message: string;
}

/**
 * Liga a mídia recém-guardada ao item (A-D22), chamado pelo envio com `?pedido=`. Trava pedido →
 * item → mídia (A.8) e confere de novo a situação e os limites com a trava consultiva do pedido:
 * dois envios ao mesmo tempo não passam juntos do teto. Duplicata (o mesmo arquivo já estava na
 * biblioteca do cliente): neste item → nada muda; sem item → passa a contar para este; em outro
 * item → fica onde está. Recusado aqui com arquivo novo: o arquivo sai da biblioteca (não fica
 * órfão, sem item, onde o cliente não o vê nem o remove).
 */
export async function attachUploadToMaterialItem(
  _ctx: RequestContext,
  input: { itemId: number; asset: MediaAssetRow; duplicate: boolean; agency: boolean },
): Promise<AttachOutcome> {
  try {
    return await withTransaction(async (tx) => {
      const itemRow = await tx
        .select({ requestId: materialRequestItems.requestId })
        .from(materialRequestItems)
        .where(eq(materialRequestItems.id, input.itemId))
        .limit(1);
      const requestId = itemRow[0]?.requestId;
      if (requestId === undefined) {
        throw new NotFoundError(MATERIAL_MESSAGES.itemNotFound);
      }
      await lockRequestUploads(tx, requestId);
      const request = await lockMaterialRequest(tx, requestId, 'share');
      const item = await lockMaterialItem(tx, input.itemId);
      const found = { request, item };
      assertItemAcceptsFiles(found, input.agency);
      const [asset] = await tx
        .select()
        .from(mediaAssets)
        .where(and(eq(mediaAssets.id, input.asset.id), isNull(mediaAssets.deletedAt)))
        .for('update')
        .limit(1);
      if (asset === undefined) {
        throw new NotFoundError(MATERIAL_MESSAGES.fileNotFound);
      }
      if (asset.clientId !== item.clientId) {
        throw new ValidationError(
          { arquivo: [MATERIAL_MESSAGES.otherClientReference] },
          MATERIAL_MESSAGES.otherClientReference,
        );
      }
      if (asset.materialRequestItemId === item.id) {
        return { attached: true, message: MATERIAL_MESSAGES.duplicateHere(asset.filename) };
      }
      if (asset.materialRequestItemId !== null) {
        return { attached: false, message: MATERIAL_MESSAGES.duplicateElsewhere(asset.filename) };
      }
      await assertWithinLimits(tx, found, asset.sizeBytes ?? 0);
      await tx
        .update(mediaAssets)
        .set({ materialRequestItemId: item.id })
        .where(and(eq(mediaAssets.id, asset.id), isNull(mediaAssets.materialRequestItemId)));
      return {
        attached: true,
        message: input.duplicate
          ? MATERIAL_MESSAGES.duplicateLinked(asset.filename)
          : MATERIAL_MESSAGES.uploaded,
      };
    });
  } catch (error) {
    if (!input.duplicate) {
      await discardUnattached(input.asset);
    }
    throw error;
  }
}

/** Tira da biblioteca o arquivo recém-guardado que não pôde ser ligado ao item. */
async function discardUnattached(asset: MediaAssetRow): Promise<void> {
  try {
    const removed = await withTransaction((tx) => softDeleteMediaInTx(tx, asset.id));
    await deleteAssetFiles(removed);
  } catch (error) {
    logger.warn(
      { err: error, asset: asset.ulid },
      'Pedido de material: arquivo recusado no item não pôde sair da biblioteca',
    );
  }
}

/** A mídia está em uso pela agência (post não excluído, galeria ou termo de imagem)? */
async function mediaInUse(tx: Transaction, assetId: number): Promise<boolean> {
  const [inPost] = await tx
    .select({ total: count() })
    .from(postMedia)
    .innerJoin(posts, eq(posts.id, postMedia.postId))
    .where(and(eq(postMedia.mediaAssetId, assetId), isNull(posts.deletedAt)));
  if (Number(inPost?.total ?? 0) > 0) {
    return true;
  }
  const [inGallery] = await tx
    .select({ total: count() })
    .from(galleryItems)
    .where(or(eq(galleryItems.mediaAssetId, assetId), eq(galleryItems.finalMediaAssetId, assetId)));
  if (Number(inGallery?.total ?? 0) > 0) {
    return true;
  }
  const [inConsent] = await tx
    .select({ total: count() })
    .from(imageConsentMedia)
    .where(eq(imageConsentMedia.mediaAssetId, assetId));
  return Number(inConsent?.total ?? 0) > 0;
}

/**
 * "Remover" um arquivo do item (revisão adversarial, A-D22). Ordem: quem nem vê o item → 403;
 * pedido cancelado ou item conferido → 409; quem não enviou (usuário do cliente) → 403 com a
 * mensagem; depois a policy `removeFile`. Na transação, trava pedido → item → mídia, confere tudo de
 * novo e recusa a mídia em uso (409 "Este arquivo já está em uso pela agência."). O apagamento é o
 * núcleo de `deleteMediaAsset` (soft delete; disco só depois do commit). Item de foto que fica sem
 * arquivo volta a "Aguardando você".
 */
export async function removeMaterialFile(
  ctx: RequestContext,
  input: unknown,
  now: Date = new Date(),
): Promise<{ filename: string; message: string; itemReopened: boolean }> {
  const { mediaUlid } = parseInput(materialFileRefSchema, input);
  const asset = await findMediaAssetByUlid(mediaUlid);
  if (asset.materialRequestItemId === null) {
    throw new NotFoundError(MATERIAL_MESSAGES.fileNotFound);
  }
  const [itemRow] = await getDb()
    .select({ ulid: materialRequestItems.ulid })
    .from(materialRequestItems)
    .where(eq(materialRequestItems.id, asset.materialRequestItemId))
    .limit(1);
  if (itemRow === undefined) {
    throw new NotFoundError(MATERIAL_MESSAGES.fileNotFound);
  }
  const found = await findMaterialItemByUlid(itemRow.ulid);
  const record = itemRecord(found);
  const agency = isAgency(ctx);
  if (!can(ctx, materialRequestItemPolicy, 'view', record) && !agency) {
    throw new ForbiddenError();
  }
  if (found.request.status === MaterialRequestStatus.Canceled) {
    throw new ConflictError(agency ? MATERIAL_MESSAGES.canceledAgency : MATERIAL_MESSAGES.canceled);
  }
  if (!clientCanChangeItem(found.item.status)) {
    throw new ConflictError(MATERIAL_MESSAGES.removeClosed);
  }
  const file = { uploadedBy: asset.uploadedBy };
  if (!agency && (ctx.user === null || asset.uploadedBy !== ctx.user.id)) {
    throw new ForbiddenError(MATERIAL_MESSAGES.fileNotYours);
  }
  if (!can(ctx, materialRequestItemPolicy, 'removeFile', record, file)) {
    throw new ForbiddenError();
  }

  const outcome = await withTransaction(async (tx) => {
    const request = await lockMaterialRequest(tx, found.request.id, 'share');
    const item = await lockMaterialItem(tx, found.item.id);
    const fresh = { request, item };
    if (request.status === MaterialRequestStatus.Canceled) {
      throw new ConflictError(
        agency ? MATERIAL_MESSAGES.canceledAgency : MATERIAL_MESSAGES.canceled,
      );
    }
    if (!clientCanChangeItem(item.status)) {
      throw new ConflictError(MATERIAL_MESSAGES.removeClosed);
    }
    if (!can(ctx, materialRequestItemPolicy, 'removeFile', itemRecord(fresh), file)) {
      throw new ForbiddenError();
    }
    const [locked] = await tx
      .select()
      .from(mediaAssets)
      .where(and(eq(mediaAssets.id, asset.id), isNull(mediaAssets.deletedAt)))
      .for('update')
      .limit(1);
    if (locked === undefined || locked.materialRequestItemId !== item.id) {
      throw new NotFoundError(MATERIAL_MESSAGES.fileNotFound);
    }
    if (await mediaInUse(tx, locked.id)) {
      throw new ConflictError(MATERIAL_MESSAGES.fileInUse);
    }
    const removed = await softDeleteMediaInTx(tx, locked.id);
    let itemReopened = false;
    if (
      item.kind === MaterialItemKind.Media &&
      item.status === MaterialItemStatus.Sent &&
      (await filesOfItem(tx, item.id)) === 0
    ) {
      await tx
        .update(materialRequestItems)
        .set({ status: MaterialItemStatus.Pending, updatedAt: now })
        .where(eq(materialRequestItems.id, item.id));
      itemReopened = true;
    }
    return { removed, itemReopened };
  });

  await deleteAssetFiles(outcome.removed);
  return {
    filename: outcome.removed.filename,
    itemReopened: outcome.itemReopened,
    message: MATERIAL_MESSAGES.fileRemoved(outcome.removed.filename),
  };
}
