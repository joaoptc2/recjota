import { handlePickerToken } from '@/server/modules/cloud/requests';

/** Token do Google Picker (MIDIA-077): só delega (seção 26). Sempre JSON, sem cache. */
export async function GET(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  return handlePickerToken(request, ulid);
}
