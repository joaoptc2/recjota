import { instagramEnabled, instagramRouteDisabled } from '@/server/lib/features';
import { handleInstagramCallback } from '@/server/modules/instagram/callback-request';

/**
 * Retorno da autorização do Instagram (`IG_REDIRECT_URI`, cadastrado no app da Meta). Só
 * delega (ARQUITETURA, seção 24). Com a publicação automática desligada, 404 (§34).
 */
export async function GET(request: Request) {
  if (!instagramEnabled()) {
    return instagramRouteDisabled('page');
  }
  return handleInstagramCallback(request);
}
