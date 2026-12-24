import type { Metadata } from 'next';
import { ApprovalQueueBoard, ApprovalQueueFilters } from '@/components/approvals/approval-queue';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { PageHeader } from '@/components/layout/page-header';
import { Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadPortalApprovalQueue } from '@/server/modules/approvals/queue';
import { requireClientContext } from '@/server/modules/shell/guards';
import { QUEUE_MESSAGES } from '@/shared/rules/approval-queue';

/** Título da aba: o da página, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const ctx = await requireClientContext();
  const query = await searchParams;
  return titleOrHttpInterrupt(
    () => loadPortalApprovalQueue(ctx, query),
    () => 'Aprovações',
  );
}

/**
 * `/portal/aprovacoes` (APROVACAO-121, TELAS-180): `viewAny` de Post
 * (`posts.view`; sem ele, 403). A mesma fila em modo cliente: sem envio de
 * link, sem "Ver post" e sem a faixa de atrasados; quem decide vê "Aprovar",
 * "Solicitar ajustes", "Reprovar" e, o aprovador, "Aprovar todos"; o
 * visualizador acompanha e comenta. Rascunho e revisão interna não aparecem.
 * Sem cliente vinculado, a tela diz isso e o que fazer (como "Relatórios"),
 * em vez de prometer posts que não vão chegar. Os filtros ficam fora da
 * `key` que recria a lista e o retorno do topo: o link ativado continua com
 * o foco.
 */
export default async function PortalApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireClientContext();
  const params = await searchParams;
  const page = await withPageErrors(() => loadPortalApprovalQueue(ctx, params));
  return (
    <>
      <PageHeader variant="portal" title="Aprovações" subtitle="O que precisa da sua decisão" />
      <div className="mt-5">
        {!page.hasClients ? (
          <Card data-testid="queue-no-client">
            <EmptyState title={QUEUE_MESSAGES.portalNoClientTitle}>
              {QUEUE_MESSAGES.portalNoClientHint}
            </EmptyState>
          </Card>
        ) : (
          <>
            <ApprovalQueueFilters filters={page.filters} />
            <PageFeedbackProvider key={page.filter}>
              <ApprovalQueueBoard key={page.filter} page={page} />
            </PageFeedbackProvider>
          </>
        )}
      </div>
    </>
  );
}
