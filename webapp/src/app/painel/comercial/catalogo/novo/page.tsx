import type { Metadata } from 'next';
import { cadastrarServico } from '@/app/_actions/commercial';
import { CatalogItemForm } from '@/components/commercial/catalog-form';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Card } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadNewCatalogItemPage } from '@/server/modules/commercial/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { BillingKind } from '@/shared/enums/billing-kind';
import { ServiceUnit } from '@/shared/enums/service-unit';

/** Título da aba: o da página, ou o do 403 quando a leitura nega (B-26). */
export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    () => loadNewCatalogItemPage(ctx),
    () => 'Cadastrar serviço',
  );
}

/**
 * `/painel/comercial/catalogo/novo` (ESPEC-FASES-2-4, G.2.1, item 3, e G.6): cadastrar um serviço
 * do catálogo. `commercial.configure` (owner e admin); gestor e criador → 403. No sucesso, volta
 * para a aba Catálogo com "Serviço salvo. Ele já aparece em 'Adicionar do catálogo'."
 */
export default async function NewCatalogItemPage() {
  const ctx = await requireAgencyContext();
  const page = await withPageErrors(() => loadNewCatalogItemPage(ctx));
  const back = COMMERCIAL_ROUTES.hub({ aba: 'catalogo' });
  return (
    <>
      <BackLink href={back}>Catálogo</BackLink>
      <PageHeader
        titleOnMobile
        title="Cadastrar serviço"
        subtitle="O serviço entra em 'Adicionar do catálogo' nos orçamentos"
      />
      <div className="mt-4 lg:mt-6">
        <Card className="p-4 sm:p-6">
          <CatalogItemForm
            action={cadastrarServico}
            initial={{
              name: '',
              description: '',
              unit: ServiceUnit.Diaria,
              unitLabel: '',
              defaultPrice: '',
              billing: BillingKind.Once,
              includedRevisionRounds: '',
              deliveryBusinessDays: '',
              photosIncluded: '',
              extraPhotoPrice: '',
            }}
            license={page.licenseDefaults}
            submitLabel="Salvar serviço"
            cancelHref={back}
          />
        </Card>
      </div>
    </>
  );
}
