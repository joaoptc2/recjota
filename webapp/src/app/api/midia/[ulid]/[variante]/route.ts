import { getCurrentUser } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { contentDisposition, fileResponse } from '@/server/lib/file-response';
import { resolveMediaFile } from '@/server/modules/media/delivery';
import { getStorage } from '@/server/storage';
import { isMediaVariant } from '@/shared/media-routes';

/**
 * Entrega autenticada da mídia (`GET /midia/{ulid}/miniatura|preview|original`
 * do Laravel, MIDIA-103 a MIDIA-106): vale para painel e portal, quem decide é
 * a policy (`view` na mídia). Sem sessão → 401 (é uma imagem, não uma página);
 * mídia de outro cliente → 403; inexistente, excluída ou sem arquivo → 404.
 * `Cache-Control: private, max-age=3600`, `nosniff`, `Range` para o vídeo.
 * `?baixar=1` no original devolve como download, com o nome original.
 */
async function handle(
  request: Request,
  { params }: { params: Promise<{ ulid: string; variante: string }> },
) {
  const { ulid, variante } = await params;
  const noStore = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (!isMediaVariant(variante)) {
    return new Response(null, { status: 404, headers: noStore });
  }
  const user = await getCurrentUser();
  if (user === null) {
    return new Response(null, { status: 401, headers: noStore });
  }
  try {
    const file = await resolveMediaFile(await buildRequestContext(user), ulid, variante);
    const download = variante === 'original' && new URL(request.url).searchParams.has('baixar');
    return fileResponse({
      storage: getStorage(),
      relativePath: file.relativePath,
      info: file.info,
      contentType: file.contentType,
      method: request.method,
      rangeHeader: request.headers.get('range'),
      headers: {
        'Cache-Control': 'private, max-age=3600',
        'Content-Disposition': contentDisposition(
          download ? 'attachment' : 'inline',
          file.filename,
        ),
      },
    });
  } catch (error) {
    if (error instanceof NotFoundError) {
      return new Response(null, { status: 404, headers: noStore });
    }
    if (error instanceof ForbiddenError) {
      return new Response(null, { status: 403, headers: noStore });
    }
    throw error;
  }
}

export const GET = handle;
export const HEAD = handle;
