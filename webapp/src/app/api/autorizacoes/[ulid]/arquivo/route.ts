import { getCurrentUser } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { contentDisposition, fileResponse } from '@/server/lib/file-response';
import { deliverConsentFile } from '@/server/modules/consents/files';
import { getStorage } from '@/server/storage';

/**
 * Arquivo do termo de autorização de imagem (ESPEC-FASE-5, C.5; trilha C1): sessão (401) → agência →
 * termo por ULID sem escopo → `imageConsentPolicy.viewFile` (403) → cliente arquivado ou excluído
 * (404) → arquivo ausente (404). Sempre download com `autorizacao-<ulid>.<ext>` (nada do nome
 * original nem de paciente), `Cache-Control: private, no-store` e `nosniff`; cada download gera
 * `file_downloaded` na auditoria (`deliverConsentFile`).
 */
async function handle(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  const noStore = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
  const user = await getCurrentUser();
  if (user === null) {
    return new Response(null, { status: 401, headers: noStore });
  }
  try {
    const file = await deliverConsentFile(await buildRequestContext(user), ulid);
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
