import { getCurrentUser } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { NotFoundError } from '@/server/lib/errors';
import { requestEvidence } from '@/server/lib/evidence';
import { resolveSessionItemFile, startsDownload } from '@/server/modules/galleries/delivery';
import {
  galleryDownloadResponse,
  galleryErrorResponse,
  galleryFileResponse,
} from '@/server/modules/galleries/http';

/**
 * Arquivo de um item para quem tem sessão (agência e portal, F.6.1): `grade` e `prova` inline com
 * `private, no-cache` + `ETag`; `arquivo` como anexo (a editada, senão o original), que o usuário do
 * cliente só baixa liberado. Sem sessão → 401; de outro cliente → 403; inexistente → 404.
 */
async function handle(
  request: Request,
  { params }: { params: Promise<{ ulid: string; variante: string }> },
) {
  const { ulid, variante } = await params;
  const user = await getCurrentUser();
  if (user === null) {
    return new Response(null, {
      status: 401,
      headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    });
  }
  try {
    if (variante !== 'grade' && variante !== 'prova' && variante !== 'arquivo') {
      throw new NotFoundError();
    }
    const starts =
      variante === 'arquivo' && startsDownload(request.method, request.headers.get('range'));
    const result = await resolveSessionItemFile(await buildRequestContext(user), ulid, variante, {
      starts,
      meta: starts ? await requestEvidence() : undefined,
    });
    if (variante === 'arquivo') {
      return galleryDownloadResponse(request, result);
    }
    if (result.kind !== 'file') {
      throw new NotFoundError();
    }
    return galleryFileResponse(request, result.file, { cache: 'session-preview' });
  } catch (error) {
    return galleryErrorResponse(error);
  }
}

export const GET = handle;
export const HEAD = handle;
