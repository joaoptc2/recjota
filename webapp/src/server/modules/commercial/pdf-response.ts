import 'server-only';

import { getCurrentUser } from '@/server/auth/current-user';
import type { RequestContext } from '@/server/authz/context';
import { buildRequestContext } from '@/server/authz/context';
import { ConflictError, ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { contentDisposition, fileResponse } from '@/server/lib/file-response';
import type { QuotePdfFile } from '@/server/modules/commercial/pdf-job';
import { getStorage } from '@/server/storage';

const NO_STORE = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

/**
 * Resposta HTTP comum dos PDFs do comercial (ESPEC-FASES-2-4, A.7; passo C5): sem sessão → 401;
 * fora do alcance → 403; inexistente → 404; em preparo ou falho → 409 com `{ message }` (o texto diz
 * o que fazer). Sempre como download, `nosniff` e `Cache-Control: private, no-store`.
 */
export async function commercialPdfResponse(
  request: Request,
  resolve: (ctx: RequestContext) => Promise<QuotePdfFile>,
): Promise<Response> {
  const user = await getCurrentUser();
  if (user === null) {
    return new Response(null, { status: 401, headers: NO_STORE });
  }
  try {
    const file = await resolve(await buildRequestContext(user));
    return fileResponse({
      storage: getStorage(),
      relativePath: file.relativePath,
      info: file.info,
      contentType: 'application/pdf',
      method: request.method,
      rangeHeader: request.headers.get('range'),
      headers: {
        ...NO_STORE,
        'Content-Disposition': contentDisposition('attachment', file.filename),
      },
    });
  } catch (error) {
    if (error instanceof NotFoundError) {
      return new Response(null, { status: 404, headers: NO_STORE });
    }
    if (error instanceof ForbiddenError) {
      return new Response(null, { status: 403, headers: NO_STORE });
    }
    if (error instanceof ConflictError) {
      return Response.json({ message: error.message }, { status: 409, headers: NO_STORE });
    }
    throw error;
  }
}
