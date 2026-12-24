import { requestEvidence } from '@/server/lib/evidence';
import { readGallerySessionCookie } from '@/server/modules/galleries/access';
import { resolveVisitorDownload, startsDownload } from '@/server/modules/galleries/delivery';
import { galleryDownloadResponse, galleryErrorResponse } from '@/server/modules/galleries/http';

/**
 * Download de uma foto liberada pelo visitante (F.6.1): a editada, senão o original, byte a byte,
 * como anexo com o nome do arquivo entregue, `Range`, `private, no-store`. Vídeo com link externo
 * → 303 para o `https://`. Sem liberação, sem sessão ou de outra galeria → 404.
 */
async function handle(
  request: Request,
  { params }: { params: Promise<{ pessoa: string; item: string }> },
) {
  const { pessoa, item } = await params;
  try {
    const starts = startsDownload(request.method, request.headers.get('range'));
    const download = await resolveVisitorDownload({
      reviewerUlid: pessoa,
      itemUlid: item,
      sessionValue: await readGallerySessionCookie(pessoa),
      starts,
      meta: starts ? await requestEvidence() : undefined,
    });
    return galleryDownloadResponse(request, download, { robots: true });
  } catch (error) {
    return galleryErrorResponse(error, { robots: true });
  }
}

export const GET = handle;
export const HEAD = handle;
