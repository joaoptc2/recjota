import { handleReportListPoll } from '@/server/modules/reports/download-request';

/** A lista de PDFs do cliente em JSON, que a agência confere durante a geração: só delega. */
export async function GET(_request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  return handleReportListPoll(ulid);
}
