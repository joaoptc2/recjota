import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';
import { MetricsDashboard } from '@/components/metrics/metrics-dashboard';
import { ReportsClientSelector } from '@/components/metrics/reports-client-selector';
import { PortalReportSection } from '@/components/reports/portal-report-section';
import { Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadPortalReportsPage } from '@/server/modules/metrics/queries';
import { requireClientContext } from '@/server/modules/shell/guards';
import { REPORT_ROUTES } from '@/shared/metrics-view';
import { METRICS_MESSAGES } from '@/shared/rules/metrics';

/** Título da aba: o da página, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const ctx = await requireClientContext();
  const query = await searchParams;
  return titleOrHttpInterrupt(
    () => loadPortalReportsPage(ctx, query),
    () => 'Relatórios',
  );
}

/**
 * `/portal/relatorios` (`Portal\ReportController`, APROVACAO-138, TELAS-181, METRICAS-121 a
 * METRICAS-123): `reports.view` (sem ele, 403). Sem cliente vinculado: "Nenhum perfil vinculado
 * à sua conta". Com cliente: o painel de métricas enxuto — sem "Exportar CSV", sem o horário
 * da coleta, nada técnico —, com a união dos clientes do usuário (seletor quando há mais de um;
 * padrão: o primeiro vínculo, o do cabeçalho). Abaixo, os PDFs do cliente para baixar (sem
 * gerar; passo D2, ARQUITETURA §28).
 */
export default async function PortalReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireClientContext();
  const query = await searchParams;
  const reports = await withPageErrors(() => loadPortalReportsPage(ctx, query));
  const { dashboard } = reports;
  return (
    <>
      <PageHeader
        variant="portal"
        title="Relatórios"
        subtitle="Como o perfil está indo"
        actions={
          dashboard === null ? undefined : (
            <ReportsClientSelector
              action={REPORT_ROUTES.portal()}
              options={reports.clientOptions}
              selectedUlid={dashboard.clientUlid}
              period={dashboard.period === '30' ? null : dashboard.period}
            />
          )
        }
      />
      <div className="mt-5 space-y-4">
        {dashboard === null ? (
          <Card data-testid="portal-reports-no-client">
            <EmptyState title={METRICS_MESSAGES.noClientTitle}>
              {METRICS_MESSAGES.noClientHint}
            </EmptyState>
          </Card>
        ) : (
          <>
            {reports.clientOptions.length > 1 && (
              <p
                className="text-sm font-medium [overflow-wrap:anywhere]"
                data-testid="portal-reports-client"
              >
                {dashboard.clientName}
              </p>
            )}
            <MetricsDashboard view={dashboard} />
            {reports.pdfs !== null && <PortalReportSection view={reports.pdfs} />}
          </>
        )}
      </div>
    </>
  );
}
