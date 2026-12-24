import { instagramEnabled, instagramRouteDisabled } from '@/server/lib/features';
import { handleConnectStart } from '@/server/modules/instagram/connect-request';

/**
 * "Conectar Instagram" / "Reconectar": só delega (ARQUITETURA, seção 24). Com a publicação
 * automática desligada, 404 (§34).
 */
export async function GET(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  if (!instagramEnabled()) {
    return instagramRouteDisabled('page');
  }
  const { ulid } = await params;
  return handleConnectStart(request, ulid);
}
