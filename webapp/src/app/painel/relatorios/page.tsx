import type { Metadata } from 'next';
import { forbidden, redirect } from 'next/navigation';
import { gerarRelatorioPdf } from '@/app/_actions/reports';
import { PageHeader } from '@/components/layout/page-header';
import { MetricsDashboard } from '@/components/metrics/metrics-dashboard';
import { ReportsClientSelector } from '@/components/metrics/reports-client-selector';
import { AgencyReportSection } from '@/components/reports/agency-report-section';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadAgencyReports } from '@/server/modules/metrics/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { assertCanOpenAgencyArea, canOpenAgencyArea } from '@/server/modules/shell/navigation';
import { REPORT_ROUTES } from '@/shared/metrics-view';
import { CLIENT_ROUTES, withPanelError } from '@/shared/panel-notices';

/** Título da aba: o da página, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  return titleOrHttpInterrupt(
    async () => {
      assertCanOpenAgencyArea(ctx, 'reports');
      return loadAgencyReports(ctx, query);
    },
    () => 'Relatórios',
  );
}

/**
 * `/painel/relatorios` (`Agency\ReportController::index`, METRICAS-081, METRICAS-104,
 * METRICAS-118 a METRICAS-120, TELAS-150 a TELAS-154): `reports.view`; o cliente pelo `?cliente=` (padrão: o
 * primeiro por nome; alheio → 403; inexistente → 404; nenhum cliente → volta para Clientes com
 * o erro do Laravel) e o painel de métricas em modo agência, com o período no `?periodo=`.
 * Abaixo, "Relatórios em PDF" (passo D2, ARQUITETURA §28): "Mês do PDF" + "Gerar PDF" e a lista
 * dos 12 mais recentes, com o "Gerando…" atualizado sem recarregar.
 */
export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'reports')) {
    forbidden();
  }
  const query = await searchParams;
  const result = await withPageErrors(() => loadAgencyReports(ctx, query));
  if (result.kind === 'no-client') {
    redirect(withPanelError(CLIENT_ROUTES.list, 'sem-cliente-relatorios'));
  }
  const { dashboard } = result;
  return (
    <>
      <PageHeader
        title="Relatórios"
        subtitle={dashboard.clientName}
        actions={
          <ReportsClientSelector
            action={REPORT_ROUTES.agency()}
            options={result.clientOptions}
            selectedUlid={dashboard.clientUlid}
            period={dashboard.period === '30' ? null : dashboard.period}
          />
        }
      />
      <div className="mt-4 space-y-4 lg:mt-6">
        <MetricsDashboard view={dashboard} />
        <AgencyReportSection
          key={result.pdfs.clientUlid}
          view={result.pdfs}
          action={gerarRelatorioPdf}
        />
      </div>
    </>
  );
}
