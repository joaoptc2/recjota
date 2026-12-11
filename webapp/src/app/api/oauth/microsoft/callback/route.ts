import { handleCloudCallback } from '@/server/modules/cloud/requests';

/** Retorno da autorização do OneDrive (`MS_REDIRECT_URI`). Só delega (seção 26). */
export async function GET(request: Request) {
  return handleCloudCallback(request, 'microsoft');
}
