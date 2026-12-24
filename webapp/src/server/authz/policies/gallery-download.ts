import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allowsGlobally, definePolicy } from '../policy';
import { galleryPolicy } from './gallery';
import type { GalleryChild } from './records';

/**
 * Arquivo .zip de uma liberação (ESPEC-FASES-2-4, F.4): pede e baixa quem pode baixar da galeria
 * (a liberação é conferida no caso de uso); expirar ou apagar é de quem libera.
 */
function download(ctx: RequestContext, zip: GalleryChild): boolean {
  return zip.gallery !== null && galleryPolicy.download(ctx, zip.gallery);
}

function manage(ctx: RequestContext, zip: GalleryChild): boolean {
  return zip.gallery !== null && galleryPolicy.deliver(ctx, zip.gallery);
}

export const galleryDownloadPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, WebappPermission.GalleriesView),
  view: download,
  create: (ctx) => allowsGlobally(ctx, WebappPermission.GalleriesView),
  request: download,
  update: manage,
  delete: manage,
});
