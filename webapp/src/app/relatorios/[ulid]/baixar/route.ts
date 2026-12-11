import { handleReportDownload } from '@/server/modules/reports/download-request';

/** Download do PDF do relatório (painel e portal): só delega (ARQUITETURA §28). */
async function handle(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  return handleReportDownload(request, ulid);
}

export const GET = handle;
export const HEAD = handle;
