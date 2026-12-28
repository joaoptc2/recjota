import { getCurrentUser } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { getSelectionCsv, selectionCsvResponse } from '@/server/modules/galleries/export';
import { galleryErrorResponse } from '@/server/modules/galleries/http';

/**
 * CSV da escolha (ESPEC-FASES-2-4, F.6.1): agência com `viewActivity`; anexo
 * "Escolha - {cliente} - {título}.csv", `nosniff`, `no-store`. Sem sessão → 401; de outro cliente
 * → 403; inexistente → 404.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  const user = await getCurrentUser();
  if (user === null) {
    return new Response(null, {
      status: 401,
      headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    });
  }
  try {
    return selectionCsvResponse(await getSelectionCsv(await buildRequestContext(user), ulid));
  } catch (error) {
    return galleryErrorResponse(error);
  }
}
