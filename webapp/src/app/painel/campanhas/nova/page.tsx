import type { Metadata } from 'next';
import { criarCampanha } from '@/app/_actions/campaigns';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { CampaignForm } from '@/components/planning/campaign-form';
import { Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadNewCampaignPage } from '@/server/modules/campaigns/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import { CAMPAIGN_ROUTES } from '@/shared/planning-view';

/** Título da aba: o da página, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  return titleOrHttpInterrupt(
    () => loadNewCampaignPage(ctx, query),
    () => 'Nova campanha',
  );
}

/**
 * `/painel/campanhas/nova?cliente=` (tela do webapp): `campaigns.manage`
 * (sem a permissão → 403); o cliente sugerido pelo `?cliente=` (alheio → 403,
 * inexistente → 404).
 */
export default async function NewCampaignPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireAgencyContext();
  const params = await searchParams;
  const page = await withPageErrors(() => loadNewCampaignPage(ctx, params));
  const back = CAMPAIGN_ROUTES.list(page.selectedUlid);
  return (
    <>
      <BackLink href={back}>Campanhas</BackLink>
      <PageHeader
        titleOnMobile
        title="Nova campanha"
        subtitle="Agrupa os posts de um lançamento ou de uma data"
      />
      <div className="mt-4 lg:mt-6">
        {page.clientOptions.length === 0 ? (
          <Card>
            <EmptyState
              title="Nenhum cliente para a campanha"
              action={{ label: 'Ir para Clientes', href: CLIENT_ROUTES.list }}
            >
              A campanha é de um cliente. Cadastre um cliente (ou peça para ser vinculado a um) e
              volte aqui.
            </EmptyState>
          </Card>
        ) : (
          <Card className="p-4 sm:p-6">
            <CampaignForm
              action={criarCampanha}
              initial={page.form}
              clients={page.clientOptions}
              selectedClient={page.selectedUlid}
              submitLabel="Criar campanha"
              cancelHref={back}
            />
          </Card>
        )}
      </div>
    </>
  );
}
