import type { Metadata } from 'next';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { PortalItemCard } from '@/components/material-requests/portal-item-card';
import { Alert } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadPortalMaterialRequest } from '@/server/modules/material-requests/queries';
import { requireClientContext } from '@/server/modules/shell/guards';
import { MATERIAL_ROUTES } from '@/shared/rules/material-requests';

type Props = { params: Promise<{ ulid: string }> };

/** Título da aba: o título do pedido; sem acesso (outro cliente, rascunho) → 403, inexistente → 404 (B-26). */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const ctx = await requireClientContext();
  const { ulid } = await params;
  return titleOrHttpInterrupt(
    () => loadPortalMaterialRequest(ctx, ulid),
    (detail) => detail.title,
  );
}

/**
 * `/portal/pedidos/<ulid>` (ESPEC-FASE-5, FA.5; trilha A2): o pedido no portal, pensado para o
 * celular. No topo, "Faltam 2 de 5 · até 12/03"; depois um cartão por item com "Enviar fotos"
 * (galeria ou câmera), o campo da resposta, "Marcar como enviado" e "Não tenho isso". Pedido
 * cancelado ou concluído mostra o aviso e os itens só para consulta.
 */
export default async function PortalMaterialRequestPage({ params }: Props) {
  const ctx = await requireClientContext();
  const { ulid } = await params;
  const detail = await withPageErrors(() => loadPortalMaterialRequest(ctx, ulid));

  return (
    <>
      <BackLink href={MATERIAL_ROUTES.portalList()}>Pedidos</BackLink>
      <PageFeedbackProvider>
        <PageHeader variant="portal" title={detail.title} />
        <p
          className="mt-1 text-base font-medium text-slate-800 dark:text-slate-100"
          data-testid="portal-material-progress"
        >
          {detail.progressLabel}
        </p>
        {detail.notice !== null && (
          <Alert type="info" className="mt-3" data-testid="portal-material-notice">
            {detail.notice}
          </Alert>
        )}
        {detail.message !== null && (
          <div className="card mt-4 p-4 text-sm">
            <p className="font-medium text-slate-600 dark:text-slate-400">Recado da agência</p>
            <p className="mt-1 whitespace-pre-line [overflow-wrap:anywhere]">{detail.message}</p>
          </div>
        )}
        <ul className="mt-4 grid grid-cols-1 gap-3" data-testid="portal-material-items">
          {detail.items.map((item) => (
            <PortalItemCard key={item.ulid} item={item} />
          ))}
        </ul>
      </PageFeedbackProvider>
    </>
  );
}
