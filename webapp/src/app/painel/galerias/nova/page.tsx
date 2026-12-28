import type { Metadata } from 'next';
import { criarGaleria } from '@/app/_actions/galleries';
import { GalleryForm } from '@/components/galleries/admin/gallery-form';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadNewGalleryPage } from '@/server/modules/galleries/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { GalleryMode } from '@/shared/enums/gallery-mode';
import { GALLERY_ROUTES } from '@/shared/galleries-view';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import { timezoneLabel } from '@/shared/rules/datetime';

type Query = Promise<Record<string, string | string[] | undefined>>;

/** Título da aba: o da página, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Query;
}): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  return titleOrHttpInterrupt(
    () => loadNewGalleryPage(ctx, query),
    () => 'Nova galeria',
  );
}

/**
 * `/painel/galerias/nova?cliente=` (ESPEC-FASES-2-4, F.2.1-A e F.6.1): `galleries.manage` (sem
 * ela → 403); o cliente sugerido pelo `?cliente=` (alheio → 403, inexistente → 404). Padrões:
 * escolha em 7 dias às 18:00 do cliente e disponível por 90 dias (decisão G-D9). No sucesso, a
 * página da galeria com "Galeria criada. Agora envie as fotos." O campo "Pacote" (ESPEC-FASE-5,
 * G5-D4) oferece o combinado do contrato (pré-escolhido quando existe, passo C12), os pacotes de
 * fotos do catálogo e "Personalizado"; sem JavaScript, cada pacote é um link que reabre a página
 * com `?pacote=<escolha>` e os campos já preenchidos.
 */
export default async function NewGalleryPage({ searchParams }: { searchParams: Query }) {
  const ctx = await requireAgencyContext();
  const params = await searchParams;
  const page = await withPageErrors(() => loadNewGalleryPage(ctx, params));
  const back = GALLERY_ROUTES.list({ cliente: page.selectedUlid });
  return (
    <>
      <BackLink href={back}>Galerias</BackLink>
      <PageHeader
        titleOnMobile
        title="Nova galeria"
        subtitle="Provas com marca d’água para o cliente escolher, e a entrega das editadas"
      />
      <div className="mt-4 lg:mt-6">
        {page.clientOptions.length === 0 ? (
          <Card>
            <EmptyState
              title="Nenhum cliente para a galeria"
              action={{ label: 'Ir para Clientes', href: CLIENT_ROUTES.list }}
            >
              A galeria é de um cliente. Cadastre um cliente (ou peça para ser vinculado a um) e
              volte aqui.
            </EmptyState>
          </Card>
        ) : (
          <Card className="p-4 sm:p-6">
            <GalleryForm
              action={criarGaleria}
              clients={page.clientOptions}
              selectedClient={page.selectedUlid}
              timeZoneLabel={timezoneLabel(page.timeZone)}
              submitLabel="Criar galeria"
              cancelHref={back}
              contractOffers={page.contractOffers}
              packageOffers={page.packageOffers}
              catalogHref={page.catalogHref}
              initial={{
                title: '',
                mode: GalleryMode.Selection,
                sessionDate: '',
                includedCount: page.contractPrefill?.includedCount ?? '',
                allowExtras: page.contractPrefill?.allowExtras ?? true,
                extraPrice: page.contractPrefill?.extraPrice ?? '',
                dueLocal: page.defaults.dueLocal,
                package: page.packageChoice,
                expiresOn: page.defaults.expiresOn,
                containsPatients: false,
                message: '',
              }}
            />
          </Card>
        )}
      </div>
    </>
  );
}
