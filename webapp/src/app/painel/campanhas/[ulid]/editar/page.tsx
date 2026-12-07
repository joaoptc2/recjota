import type { Metadata } from 'next';
import { salvarCampanha } from '@/app/_actions/campaigns';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { CampaignForm } from '@/components/planning/campaign-form';
import { Card } from '@/components/ui/display';
import { withPageErrors } from '@/server/lib/page-guards';
import { getEditCampaignPage } from '@/server/modules/campaigns/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { CAMPAIGN_ROUTES } from '@/shared/planning-view';

type Params = { params: Promise<{ ulid: string }> };

export const metadata: Metadata = { title: 'Editar campanha' };

/**
 * `/painel/campanhas/<ulid>/editar` (tela do webapp): `campaigns.manage` no
 * cliente da campanha (alheia → 403; inexistente, excluída ou de cliente
 * arquivado → 404).
 */
export default async function EditCampaignPage({ params }: Params) {
  const { ulid } = await params;
  const ctx = await requireAgencyContext();
  const page = await withPageErrors(() => getEditCampaignPage(ctx, ulid));
  const back = CAMPAIGN_ROUTES.list(page.client.ulid);
  return (
    <>
      <BackLink href={back}>Campanhas de {page.client.name}</BackLink>
      <PageHeader titleOnMobile title="Editar campanha" subtitle={page.client.name} />
      <div className="mt-4 lg:mt-6">
        <Card className="p-4 sm:p-6">
          <CampaignForm
            action={salvarCampanha.bind(null, page.ulid)}
            initial={page.form}
            timeZoneLabel={page.timeZoneLabel}
            submitLabel="Salvar campanha"
            cancelHref={back}
          />
        </Card>
      </div>
    </>
  );
}
