import { getCurrentUser } from '@/server/auth/current-user';
import { buildRequestContext } from '@/server/authz/context';
import { isDomainError } from '@/server/lib/errors';
import { watermarkPreviewForGallery } from '@/server/modules/galleries/watermark-requests';

/**
 * Prévia ao vivo da marca d'água numa foto da galeria (ESPEC-FASES-2-4, F.6.1):
 * `GET /api/galerias/<ulid>/previa-marca?item=<ulid>&config=<json>`. WebP de 800 px montado na
 * hora, sem gravar nada; regras em `watermarkPreviewForGallery` (`update` na galeria, limite por
 * usuário). Sem sessão → 401; galeria de cliente alheio → 403; inexistente → 404; marca inválida
 * ou vídeo → 422; limite → 429. `private, no-store`: a prévia muda a cada ajuste.
 */
export async function GET(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
  const user = await getCurrentUser();
  if (user === null) {
    return new Response(null, { status: 401, headers });
  }
  const url = new URL(request.url);
  try {
    const image = await watermarkPreviewForGallery(await buildRequestContext(user), ulid, {
      itemUlid: url.searchParams.get('item'),
      config: url.searchParams.get('config'),
    });
    return new Response(new Uint8Array(image), {
      status: 200,
      headers: {
        ...headers,
        'Content-Type': 'image/webp',
        'Content-Length': String(image.byteLength),
      },
    });
  } catch (error) {
    if (isDomainError(error) && error.status >= 400 && error.status < 500) {
      return new Response(error.message, {
        status: error.status,
        headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
    throw error;
  }
}
