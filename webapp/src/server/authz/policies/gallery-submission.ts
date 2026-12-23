import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allowsGlobally, definePolicy } from '../policy';
import { galleryPolicy } from './gallery';
import type { GalleryChild } from './records';

/**
 * Comprovante da escolha (ESPEC-FASES-2-4, F.4): imutável (trigger
 * `gallery_submissions_immutable`). Vê a agência (com a atividade) e quem decide no portal; cria
 * só o caso de uso de envio; nunca muda nem sai por aqui. Marcar extras pagas é de quem libera.
 */
export const gallerySubmissionPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, WebappPermission.GalleriesView),
  view: (ctx, submission: GalleryChild) =>
    submission.gallery !== null &&
    (galleryPolicy.viewActivity(ctx, submission.gallery) ||
      galleryPolicy.decide(ctx, submission.gallery)),
  create: (_ctx: RequestContext) => false,
  update: (_ctx, _submission: GalleryChild) => false,
  delete: (_ctx, _submission: GalleryChild) => false,
  markPaid: (ctx, submission: GalleryChild) =>
    submission.gallery !== null && galleryPolicy.deliver(ctx, submission.gallery),
});
