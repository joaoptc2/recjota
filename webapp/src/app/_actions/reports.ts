'use server';

import type { ActionResult } from '@/server/lib/action-result';
import { requestMonthlyReportAction } from '@/server/modules/reports/form-actions';
import type { ReportListView } from '@/shared/report-view';

/**
 * Server Action do "Gerar PDF" (painel de relatórios da agência): repassa para
 * `src/server/modules/reports/form-actions.ts`. Não recarrega a página: o retorno traz a lista
 * com o "Gerando…", e a seção confere sozinha até o PDF ficar pronto.
 */
export async function gerarRelatorioPdf(
  _state: ActionResult<{ list: ReportListView }> | null,
  formData: FormData,
): Promise<ActionResult<{ list: ReportListView }>> {
  return requestMonthlyReportAction(formData);
}
