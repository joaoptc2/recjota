import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency } from '../policy';
import { galleryPolicy } from './gallery';
import type { GalleryChild } from './records';

/** Foto ou vídeo da galeria (ESPEC-FASES-2-4, F.4): segue a galeria; pai nulo nega. */
function update(ctx: RequestContext, item: GalleryChild): boolean {
  return item.gallery !== null && galleryPolicy.update(ctx, item.gallery);
}

export const galleryItemPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, WebappPermission.GalleriesView),
  view: (ctx, item: GalleryChild) => item.gallery !== null && galleryPolicy.view(ctx, item.gallery),
  create: (ctx) => isAgency(ctx) && allowsGlobally(ctx, WebappPermission.GalleriesManage),
  update,
  delete: update,
});
