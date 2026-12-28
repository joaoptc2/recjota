import { getCurrentUser } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { uploadWatermarkLogoRequest } from '@/server/modules/galleries/watermark-requests';
import { getWatermarkLogo } from '@/server/modules/galleries/watermark-settings';

/**
 * Logo da marca d'água da agência (ESPEC-FASES-2-4, F.6.1; Configurações › Galerias), só para
 * quem tem `settings.manage`. GET devolve o logo atual (WebP do disco privado; sem logo → 404);
 * POST (multipart, campo `logo`) grava um logo novo em `agencia/marca-dagua/<sha256>.webp` e
 * responde o `ActionResult` em JSON. Sem sessão → 401.
 */
const NO_STORE = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

export async function GET() {
  const user = await getCurrentUser();
  if (user === null) {
    return new Response(null, { status: 401, headers: NO_STORE });
  }
  try {
    const content = await getWatermarkLogo(await buildRequestContext(user));
    return new Response(new Uint8Array(content), {
      status: 200,
      headers: {
        ...NO_STORE,
        'Cache-Control': 'private, no-cache',
        'Content-Type': 'image/webp',
        'Content-Length': String(content.byteLength),
      },
    });
  } catch (error) {
    if (error instanceof NotFoundError) {
      return new Response(null, { status: 404, headers: NO_STORE });
    }
    if (error instanceof ForbiddenError) {
      return new Response(null, { status: 403, headers: NO_STORE });
    }
    throw error;
  }
}

export async function POST(request: Request) {
  const result = await uploadWatermarkLogoRequest(request);
  return Response.json(result, { status: result.ok ? 200 : result.status, headers: NO_STORE });
}
