import { handleCloudCallback } from '@/server/modules/cloud/requests';

/** Retorno da autorização do Google Drive (`GOOGLE_REDIRECT_URI`). Só delega (seção 26). */
export async function GET(request: Request) {
  return handleCloudCallback(request, 'google');
}
