import type { PortalReportsSectionView } from '@/shared/report-view';
import { REPORT_MESSAGES } from '@/shared/rules/reports';
import { ReportList } from './report-list';

/**
 * "Relatórios em PDF" do portal (METRICAS-121, TELAS-181): só a lista para baixar, sem gerar e
 * sem nada técnico (sem "Gerando…", sem fila, sem erro do servidor). Vazio: "O relatório do mês
 * chega por e-mail no dia 1 e fica guardado aqui." (ou, para quem não recebe o e-mail, que ele
 * fica guardado ali).
 */
export function PortalReportSection({ view }: { view: PortalReportsSectionView }) {
  return (
    <section className="card min-w-0" aria-labelledby="relatorios-pdf" data-testid="report-pdfs">
      <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 id="relatorios-pdf" className="text-sm font-semibold">
          {REPORT_MESSAGES.sectionTitle}
        </h2>
      </header>
      <ReportList list={view.list} emptyText={view.emptyText} />
    </section>
  );
}
