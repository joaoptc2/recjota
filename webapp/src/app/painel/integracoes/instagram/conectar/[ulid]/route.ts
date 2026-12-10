import { handleConnectStart } from '@/server/modules/instagram/connect-request';

/** "Conectar Instagram" / "Reconectar": só delega (ARQUITETURA, seção 24). */
export async function GET(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  return handleConnectStart(request, ulid);
}
