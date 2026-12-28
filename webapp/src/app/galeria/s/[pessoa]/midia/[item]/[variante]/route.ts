import { NotFoundError } from '@/server/lib/errors';
import { readGallerySessionCookie } from '@/server/modules/galleries/access';
import { resolveVisitorMedia } from '@/server/modules/galleries/delivery';
import { galleryErrorResponse, galleryFileResponse } from '@/server/modules/galleries/http';

/**
 * Prova e grade do visitante do link (ESPEC-FASES-2-4, F.6.1): o cookie `rjg_<pessoa>` é conferido
 * a cada pedido (`resolveVisitorMedia`); qualquer falha é 404. Só a prova com marca d'água e a
 * grade (vídeo: o export leve, com `Range`, e a capa); `private, max-age=600`, `nosniff`.
 */
async function handle(
  request: Request,
  { params }: { params: Promise<{ pessoa: string; item: string; variante: string }> },
) {
  const { pessoa, item, variante } = await params;
  try {
    if (variante !== 'grade' && variante !== 'prova') {
      throw new NotFoundError();
    }
    const file = await resolveVisitorMedia({
      reviewerUlid: pessoa,
      itemUlid: item,
      variant: variante,
      sessionValue: await readGallerySessionCookie(pessoa),
    });
    return galleryFileResponse(request, file, { cache: 'visitor-preview', robots: true });
  } catch (error) {
    return galleryErrorResponse(error, { robots: true });
  }
}

export const GET = handle;
export const HEAD = handle;
