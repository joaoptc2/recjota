import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency } from '../policy';
import { galleryPolicy } from './gallery';
import type { GalleryChild } from './records';

/**
 * Pessoa da galeria (link pessoal ou usuário do portal; ESPEC-FASES-2-4, F.4): só a agência vê
 * (com a atividade) e só quem publica (`share`) cria, muda, reemite, revoga ou remove.
 */
function share(ctx: RequestContext, reviewer: GalleryChild): boolean {
  return reviewer.gallery !== null && galleryPolicy.share(ctx, reviewer.gallery);
}

export const galleryReviewerPolicy = definePolicy({
  viewAny: (ctx) => isAgency(ctx) && allowsGlobally(ctx, WebappPermission.GalleriesView),
  view: (ctx, reviewer: GalleryChild) =>
    reviewer.gallery !== null && galleryPolicy.viewActivity(ctx, reviewer.gallery),
  create: (ctx) => isAgency(ctx) && allowsGlobally(ctx, WebappPermission.GalleriesShare),
  update: share,
  delete: share,
});
