import { handleMetricsCsv } from '@/server/modules/metrics/csv-request';

/** "Exportar CSV" dos relatórios: só delega (ARQUITETURA, seção 27). */
export async function GET(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  return handleMetricsCsv(request, ulid);
}
