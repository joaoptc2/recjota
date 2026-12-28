import { getCurrentUser } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { requestEvidence } from '@/server/lib/evidence';
import { startsDownload } from '@/server/modules/galleries/delivery';
import { resolveZipDownload } from '@/server/modules/galleries/downloads';
import { galleryErrorResponse, galleryFileResponse } from '@/server/modules/galleries/http';

/** .zip pronto para quem tem sessão (F.6.1): `download`; anexo com `Range`, `private, no-store`. */
async function handle(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  const user = await getCurrentUser();
  if (user === null) {
    return new Response(null, {
      status: 401,
      headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    });
  }
  try {
    const starts = startsDownload(request.method, request.headers.get('range'));
    const file = await resolveZipDownload(
      { kind: 'session', ctx: await buildRequestContext(user) },
      ulid,
      { starts, meta: starts ? await requestEvidence() : undefined },
    );
    return galleryFileResponse(request, file, { cache: 'download', attachment: true });
  } catch (error) {
    return galleryErrorResponse(error);
  }
}

export const GET = handle;
export const HEAD = handle;
