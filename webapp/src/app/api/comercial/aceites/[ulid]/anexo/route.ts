import { getCurrentUser } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { contentDisposition, fileResponse } from '@/server/lib/file-response';
import { resolveAcceptanceAttachment } from '@/server/modules/commercial/attachments';
import { getStorage } from '@/server/storage';

/**
 * Entrega do anexo do aceite informado (ESPEC-FASES-2-4, A.12 e G.6; passo C3): só a agência que
 * alcança o orçamento (policy `viewTrail`). Sem sessão → 401; de outro cliente → 403; aceite
 * inexistente, sem anexo ou arquivo sumido → 404. Sempre como download, `nosniff` e
 * `Cache-Control: private, no-store` (o print da conversa é dado pessoal).
 */
async function handle(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  const noStore = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
  const user = await getCurrentUser();
  if (user === null) {
    return new Response(null, { status: 401, headers: noStore });
  }
  try {
    const file = await resolveAcceptanceAttachment(await buildRequestContext(user), ulid);
    return fileResponse({
      storage: getStorage(),
      relativePath: file.relativePath,
      info: file.info,
      contentType: file.contentType,
      method: request.method,
      rangeHeader: request.headers.get('range'),
      headers: {
        ...noStore,
        'Content-Disposition': contentDisposition('attachment', file.filename),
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
