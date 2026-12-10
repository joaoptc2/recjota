import { handleInstagramCallback } from '@/server/modules/instagram/callback-request';

/**
 * Retorno da autorização do Instagram (`IG_REDIRECT_URI`, cadastrado no app da Meta). Só
 * delega (ARQUITETURA, seção 24).
 */
export async function GET(request: Request) {
  return handleInstagramCallback(request);
}
