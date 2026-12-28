import { publicMediaResponse } from '@/server/modules/media/public-media-response';

/**
 * Mídia pública para a Meta baixar na publicação: `/m/<token>.<ext>` (a regra fica em
 * `publicMediaResponse`). Sem sessão: quem autoriza é a assinatura. No servidor de verdade o
 * Next descarta o `Content-Length` da resposta de route handler (ARQUITETURA, seções 17 e 25):
 * o arquivo vai em `Transfer-Encoding: chunked`, o tamanho só no `Content-Range` do 206.
 */
async function handle(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return publicMediaResponse(token, request.method, request.headers.get('range'));
}

export const GET = handle;
export const HEAD = handle;
