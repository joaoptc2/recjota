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
 * `nosniff`, `Range` para o vídeo. `?baixar=1` no original devolve como download, com o nome
 * original.
 *
 * Cache: `private, no-cache` com `ETag` (tamanho e data do arquivo) e `Last-Modified`; o navegador
 * revalida a cada uso e recebe 304 sem corpo quando nada mudou (revisão E3). Com o `max-age=3600`
 * de antes (o do Laravel), num aparelho compartilhado a mídia abria do cache HTTP por até 1 hora
 * depois de "Sair", sem sessão e sem passar pela policy; agora a revalidação sem sessão é 401.
 */

const PRIVATE_REVALIDATE = 'private, no-cache';

/** ETag fraco do arquivo da variante: muda quando o arquivo é trocado. */
function entityTag(info: { size: number; modifiedAt: Date }): string {
  return `W/"${info.size.toString(16)}-${info.modifiedAt.getTime().toString(16)}"`;
}

/** A cópia do navegador ainda vale (`If-None-Match`, senão `If-Modified-Since`)? */
function stillFresh(request: Request, etag: string, modifiedAt: Date): boolean {
  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch !== null) {
    const bare = etag.replace(/^W\//, '');
    return ifNoneMatch
      .split(',')
      .map((tag) => tag.trim())
      .some((tag) => tag === '*' || tag.replace(/^W\//, '') === bare);
  }
  const ifModifiedSince = request.headers.get('if-modified-since');
  if (ifModifiedSince === null) {
    return false;
  }
  const since = Date.parse(ifModifiedSince);
  return Number.isFinite(since) && Math.floor(modifiedAt.getTime() / 1000) * 1000 <= since;
}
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
    const etag = entityTag(file.info);
    if (stillFresh(request, etag, file.info.modifiedAt)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          'Last-Modified': file.info.modifiedAt.toUTCString(),
          'Cache-Control': PRIVATE_REVALIDATE,
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    return fileResponse({
      storage: getStorage(),
      relativePath: file.relativePath,
      info: file.info,
      contentType: file.contentType,
      method: request.method,
      rangeHeader: request.headers.get('range'),
      headers: {
        'Cache-Control': PRIVATE_REVALIDATE,
        ETag: etag,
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
