import { getCurrentUser } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { contentDisposition, fileResponse } from '@/server/lib/file-response';
import { deliverFinanceFile } from '@/server/modules/finance/files';
import { getStorage } from '@/server/storage';

/**
 * Entrega de um arquivo do financeiro (ESPEC-FASES-2-4, A.12 e H.7; passo F4-4): comprovante,
 * boleto, PDF ou XML da nota, pela `financeFilePolicy` (a agência como o dono; o `client_admin` só o
 * marcado "Mostrar ao cliente"). Sem sessão → 401; sem acesso → 403; arquivo inexistente ou sumido
 * do disco → 404. Sempre como download, `nosniff` e `Cache-Control: private, no-store` (comprovante
 * e nota são dados financeiros).
 */
async function handle(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  const noStore = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
  const user = await getCurrentUser();
  if (user === null) {
    return new Response(null, { status: 401, headers: noStore });
  }
  try {
    const file = await deliverFinanceFile(await buildRequestContext(user), ulid);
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
