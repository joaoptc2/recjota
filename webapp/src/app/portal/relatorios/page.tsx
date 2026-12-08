import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';
import { Card, EmptyState, Stat } from '@/components/ui/display';
import { withPageErrors } from '@/server/lib/page-guards';
import { getPortalReports } from '@/server/modules/portal/queries';
import { requireClientContext } from '@/server/modules/shell/guards';
import { QUEUE_MESSAGES } from '@/shared/rules/approval-queue';

export const metadata: Metadata = { title: 'Relatórios' };

/**
 * `/portal/relatorios` (APROVACAO-138, TELAS-181): `viewAny` de Report
 * (`reports.view`; sem ele, 403). Sem cliente vinculado: "Nenhum perfil
 * vinculado à sua conta". As métricas e os PDFs são da Fase D: até lá a tela
 * mostra os números como "indisponível" (nunca zero inventado) e diz o
 * próximo passo.
 */
export default async function PortalReportsPage() {
  const ctx = await requireClientContext();
  const reports = await withPageErrors(() => getPortalReports(ctx));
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
