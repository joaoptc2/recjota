import { handleBackupDownload } from '@/server/modules/system/backup-download-request';

/** Download de um backup do banco (Configurações): só delega (ARQUITETURA §29). */
async function handle(request: Request, { params }: { params: Promise<{ arquivo: string }> }) {
  const { arquivo } = await params;
  return handleBackupDownload(request, arquivo);
}

export const GET = handle;
export const HEAD = handle;
