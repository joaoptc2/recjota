import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allowsGlobally, definePolicy } from '../policy';
import { galleryPolicy } from './gallery';
import type { GalleryChild } from './records';

/**
 * Comprovante da escolha (ESPEC-FASES-2-4, F.4): imutável (trigger
 * `gallery_submissions_immutable`). Vê a agência (com a atividade) e quem decide no portal; cria
 * só o caso de uso de envio; nunca muda nem sai por aqui.
 * `billExtras` (ESPEC-FASE-5, G.4): "Lançar cobrança no financeiro" de uma escolha antiga com extras
 * e sem título — é de quem libera (`deliver`); o caso de uso ainda exige `financeEntryPolicy.create`.
 * "Marcar extras como pagas" saiu (G5-D19): quem marca pago é o recebimento no financeiro.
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
  billExtras: (ctx, submission: GalleryChild) =>
    submission.gallery !== null && galleryPolicy.deliver(ctx, submission.gallery),
});
