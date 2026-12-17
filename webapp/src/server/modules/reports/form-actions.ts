import 'server-only';
import { getRequestContext } from '@/server/authz/context';
import { type ActionResult, actionFailure, formText } from '@/server/lib/action-result';
import type { ReportListView } from '@/shared/report-view';
import { requestMonthlyReport } from './actions/request-monthly-report';

/**
 * "Gerar PDF" para a Server Action (`src/app/_actions/reports.ts`): contexto da sessão, caso de
 * uso e o retorno no formato `ActionResult`, com a lista nova (a tela passa a mostrar o
 * "Gerando…" sem recarregar). O erro do mês volta no campo `month`, como o `@error('mes')`.
 */
export async function requestMonthlyReportAction(
  formData: FormData,
): Promise<ActionResult<{ list: ReportListView }>> {
  const values = { month: formText(formData, 'month') ?? '' };
  try {
    const ctx = await getRequestContext();
    const result = await requestMonthlyReport(ctx, {
      clientUlid: formText(formData, 'clientUlid') ?? '',
      month: values.month,
    });
    return { ok: true, message: result.message, data: { list: result.list } };
  } catch (error) {
    return actionFailure(error, { values });
  }
}
