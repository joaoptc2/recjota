import 'server-only';
import { AppModule, MaterialItemStatus, MaterialRequestStatus } from '@/shared/enums';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency } from '../policy';
import { materialRequestPolicy } from './material-request';
import type { MaterialFileRecord, MaterialRequestItemRecord } from './records';

/**
 * Item do pedido de material (ESPEC-FASE-5, FA.4; só do webapp): segue a policy do pedido pai.
 *
 * - `upload`: quem marca o item (`mark`) e tem `media.upload` na área `briefings` (o portal só envia
 *   pelo item, `?pedido=`, A-D22).
 * - `removeFile` (revisão adversarial, A-D22): quem enviou o arquivo (`media.uploaded_by`) e ainda
 *   vê o item, ou a agência com `media.delete`; item em `pending` ou `sent` (nunca `accepted`) e
 *   pedido não cancelado. Se a mídia já está em post, galeria ou termo, o caso de uso recusa com
 *   409. O usuário do cliente nunca apaga arquivo que outra pessoa enviou.
 */
function view(ctx: RequestContext, item: MaterialRequestItemRecord): boolean {
  return item.request !== null && materialRequestPolicy.view(ctx, item.request);
}

function update(ctx: RequestContext, item: MaterialRequestItemRecord): boolean {
  return item.request !== null && materialRequestPolicy.update(ctx, item.request);
}

function mark(ctx: RequestContext, item: MaterialRequestItemRecord): boolean {
  return item.request !== null && materialRequestPolicy.mark(ctx, item.request);
}

function removeFile(
  ctx: RequestContext,
  item: MaterialRequestItemRecord,
  file: MaterialFileRecord,
): boolean {
  const request = item.request;
  if (request === null || request.status === MaterialRequestStatus.Canceled) {
    return false;
  }
  if (item.status !== MaterialItemStatus.Pending && item.status !== MaterialItemStatus.Sent) {
    return false;
  }
  const isUploader =
    ctx.user !== null && file.uploadedBy !== null && file.uploadedBy === ctx.user.id;
  if (isUploader && view(ctx, item)) {
    return true;
  }
  return isAgency(ctx) && allows(ctx, Permission.MediaDelete, request.clientId);
}

export const materialRequestItemPolicy = definePolicy({
  viewAny: (ctx) => materialRequestPolicy.viewAny(ctx),
  view,
  create: (ctx) => isAgency(ctx) && allowsGlobally(ctx, Permission.BriefsManage),
  update,
  delete: update,
  mark,
  review: (ctx, item: MaterialRequestItemRecord) =>
    item.request !== null && materialRequestPolicy.review(ctx, item.request),
  upload: (ctx, item: MaterialRequestItemRecord) =>
    mark(ctx, item) &&
    item.request !== null &&
    allows(ctx, Permission.MediaUpload, item.request.clientId, AppModule.Briefings),
  removeFile,
});
