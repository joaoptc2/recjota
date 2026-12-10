import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';
import { Card, EmptyState, Stat } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadPortalReports } from '@/server/modules/portal/queries';
import { requireClientContext } from '@/server/modules/shell/guards';
import { QUEUE_MESSAGES } from '@/shared/rules/approval-queue';

/** Título da aba: o da página, ou o do 403 quando a leitura nega (B-26). */
export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireClientContext();
  return titleOrHttpInterrupt(
    () => loadPortalReports(ctx),
    () => 'Relatórios',
  );
}

/**
 * `/portal/relatorios` (APROVACAO-138, TELAS-181): `viewAny` de Report
 * (`reports.view`; sem ele, 403). Sem cliente vinculado: "Nenhum perfil
 * vinculado à sua conta". As métricas e os PDFs são da Fase D: até lá a tela
 * mostra os números como "indisponível" (nunca zero inventado) e diz o
 * próximo passo.
 */
export default async function PortalReportsPage() {
  const ctx = await requireClientContext();
  const reports = await withPageErrors(() => loadPortalReports(ctx));
  return (
    <>
      <PageHeader variant="portal" title="Relatórios" subtitle="Como o perfil está indo" />
      <div className="mt-5 space-y-4">
        {reports.clientName === null ? (
          <Card data-testid="portal-reports-no-client">
            <EmptyState title={QUEUE_MESSAGES.portalNoClientTitle}>
              {QUEUE_MESSAGES.portalNoClientHint}
            </EmptyState>
          </Card>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3" data-testid="portal-reports-metrics">
              <Stat label="Seguidores" value={null} />
              <Stat label="Alcance no mês" value={null} />
            </div>
            <Card data-testid="portal-reports-unavailable">
              <EmptyState title={QUEUE_MESSAGES.reportsUnavailableTitle}>
                {QUEUE_MESSAGES.reportsUnavailableHint}
              </EmptyState>
            </Card>
          </>
        )}
      </div>
    </>
  );
}
