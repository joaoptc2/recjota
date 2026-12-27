import 'server-only';
import { AppModule } from '@/shared/enums';
import type { RequestContext } from '../context';
import { Permission, WebappPermission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency } from '../policy';
import { galleryPolicy } from './gallery';
import type { GalleryChild } from './records';

/**
 * Pedido de ajuste numa foto (ESPEC-FASES-2-4, F.4): escreve quem decide, quem sugere ou a
 * agência que monta a galeria (a resposta); resolver ("Ajuste feito") é da agência.
 */
function resolve(ctx: RequestContext, comment: GalleryChild): boolean {
  return comment.gallery !== null && galleryPolicy.update(ctx, comment.gallery);
}

export const galleryCommentPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, WebappPermission.GalleriesView),
  view: (ctx, comment: GalleryChild) =>
    comment.gallery !== null && galleryPolicy.view(ctx, comment.gallery),
  /** Sem registro: alguém que pode comentar em alguma galeria (agência que monta ou cliente). */
  create: (ctx) =>
    isAgency(ctx)
      ? allowsGlobally(ctx, WebappPermission.GalleriesManage)
      : allowsGlobally(ctx, Permission.CommentsCreate, AppModule.Galerias) ||
        allowsGlobally(ctx, Permission.ApprovalsDecide, AppModule.Galerias),
  /** Comentar nesta galeria: decide, sugere ou monta (resposta da agência). */
  comment: (ctx, target: GalleryChild) =>
    target.gallery !== null &&
    (galleryPolicy.decide(ctx, target.gallery) ||
      galleryPolicy.suggest(ctx, target.gallery) ||
      galleryPolicy.update(ctx, target.gallery)),
  /** Mudar é marcar "Ajuste feito" (ou desfazer): agência. */
  update: resolve,
  delete: resolve,
  resolve,
});
