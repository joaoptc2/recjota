import { requestEvidence } from '@/server/lib/evidence';
import { readGallerySessionCookie } from '@/server/modules/galleries/access';
import { startsDownload } from '@/server/modules/galleries/delivery';
import { resolveZipDownload } from '@/server/modules/galleries/downloads';
import { galleryErrorResponse, galleryFileResponse } from '@/server/modules/galleries/http';

/** .zip pronto do visitante (F.6.1): cookie `rjg_<pessoa>`; qualquer falha → 404. */
async function handle(
  request: Request,
  { params }: { params: Promise<{ pessoa: string; download: string }> },
) {
  const { pessoa, download } = await params;
  try {
    const starts = startsDownload(request.method, request.headers.get('range'));
    const file = await resolveZipDownload(
      {
        kind: 'visitor',
        reviewerUlid: pessoa,
        sessionValue: await readGallerySessionCookie(pessoa),
      },
      download,
      { starts, meta: starts ? await requestEvidence() : undefined },
    );
    return galleryFileResponse(request, file, {
      cache: 'download',
      attachment: true,
      robots: true,
    });
  } catch (error) {
    return galleryErrorResponse(error, { robots: true });
  }
}

export const GET = handle;
export const HEAD = handle;
