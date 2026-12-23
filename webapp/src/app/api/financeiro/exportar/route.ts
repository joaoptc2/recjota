import { handleFinanceExport } from '@/server/modules/finance/export-request';

/** CSV para o contador (`/api/financeiro/exportar?de=&ate=&tipo=`, H.7): só delega. */
export async function GET(request: Request) {
  return handleFinanceExport(request);
}
