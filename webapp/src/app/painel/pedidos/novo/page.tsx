import type { Metadata } from 'next';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { MaterialRequestForm } from '@/components/material-requests/material-request-form';
import { Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadNewMaterialRequestPage } from '@/server/modules/material-requests/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import { MATERIAL_ROUTES } from '@/shared/rules/material-requests';

/** Título da aba: o da página, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  return titleOrHttpInterrupt(
    () => loadNewMaterialRequestPage(ctx, query),
    () => 'Novo pedido',
  );
}

/**
 * `/painel/pedidos/novo?cliente=&tema=` (ESPEC-FASE-5, FA.5; trilha A2): agência com
 * `briefs.manage` (sem a permissão → 403). `?cliente=` sugere o cliente (alheio → 403); `?tema=`
 * liga o pedido a um tema da pauta do mesmo cliente. "Salvar rascunho" leva ao detalhe, onde o
 * pedido é revisado e enviado ao cliente.
 */
export default async function NewMaterialRequestPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireAgencyContext();
  const params = await searchParams;
  const page = await withPageErrors(() => loadNewMaterialRequestPage(ctx, params));
  const back = MATERIAL_ROUTES.list({ cliente: page.values.clientUlid });
  return (
    <>
      <BackLink href={back}>Pedidos</BackLink>
      <PageHeader
        titleOnMobile
        title="Novo pedido"
        subtitle="Peça ao cliente as fotos, a logo ou os textos que faltam"
      />
      <div className="mt-4 lg:mt-6">
        {page.clientOptions.length === 0 ? (
          <Card>
            <EmptyState
              title="Nenhum cliente para o pedido"
              action={{ label: 'Ir para Clientes', href: CLIENT_ROUTES.list }}
            >
              O pedido é de um cliente. Cadastre um cliente (ou peça para ser vinculado a um) e
              volte aqui.
            </EmptyState>
          </Card>
        ) : (
          <Card className="p-4 sm:p-6">
            <MaterialRequestForm
              requestUlid={null}
              clients={page.clientOptions}
              initial={page.values}
              cancelHref={back}
            />
          </Card>
        )}
      </div>
    </>
  );
}
