import { handleCloudConnectStart } from '@/server/modules/cloud/requests';

/** "Conectar {provedor}" / "Reconectar" da nuvem: só delega (seção 26). */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ provedor: string; ulid: string }> },
) {
  const { provedor, ulid } = await params;
  return handleCloudConnectStart(request, provedor, ulid);
}
