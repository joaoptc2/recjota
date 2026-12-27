import type { Metadata } from 'next';
import { BLANK_CONSENT, ConsentForm } from '@/components/consents/consent-form';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Card } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadConsentFormContext } from '@/server/modules/consents/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { CONSENT_ROUTES } from '@/shared/rules/consents';

type Props = { params: Promise<{ ulid: string }> };

const PAGE_TITLE = 'Cadastrar autorização';

/** Título da aba: o da página, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  return titleOrHttpInterrupt(
    () => loadConsentFormContext(ctx, ulid),
    () => PAGE_TITLE,
  );
}

/**
 * `/painel/clientes/<ulid>/autorizacoes/nova` (ESPEC-FASE-5, C.5; trilha C1): o termo assinado de
 * quem aparece na imagem. O arquivo (PDF ou foto do termo tirada no celular) vai junto; sem ele, a
 * autorização nasce incompleta e não vale. Só quem cuida das autorizações (`consents.manage`);
 * cliente arquivado → 404 com o próximo passo.
 */
export default async function NewConsentPage({ params }: Props) {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  const form = await withPageErrors(() => loadConsentFormContext(ctx, ulid));
  const listHref = CONSENT_ROUTES.list(form.client.ulid);

  return (
    <>
      <BackLink href={listHref}>Autorizações de imagem</BackLink>
      <PageHeader titleOnMobile title={PAGE_TITLE} subtitle={form.client.name} />
      <Card className="mt-4 p-4 sm:p-6 lg:mt-6">
        <ConsentForm
          clientUlid={form.client.ulid}
          initial={BLANK_CONSENT}
          today={form.today}
          cancelHref={listHref}
        />
      </Card>
    </>
  );
}
