import type { Metadata } from 'next';
import {
  removerLogoCliente,
  salvarCliente,
  salvarConfiguracaoCliente,
} from '@/app/_actions/clients';
import { ClientForm } from '@/components/clients/client-form';
import { ClientLogoForm } from '@/components/clients/client-logo-form';
import { ClientSettingsForm } from '@/components/clients/client-settings-form';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { instagramEnabled } from '@/server/lib/features';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadClientEditPage } from '@/server/modules/clients/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { clientInitial, getShellBranding } from '@/server/modules/shell/queries';
import {
  CLIENT_ROUTES,
  PANEL_ERROR_PARAM,
  PANEL_NOTICE_PARAM,
  panelErrorText,
  panelNoticeText,
} from '@/shared/panel-notices';
import { autoPublishOnApprovalLabels } from '@/shared/rules/instagram-mode';
import { BRAZIL_TIMEZONES, otherTimeZones } from '@/shared/rules/timezones';

type Params = { params: Promise<{ ulid: string }> };
type PageProps = Params & { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { ulid } = await params;
  const ctx = await requireAgencyContext();
  // No 403, o título da página de acesso negado (não o do not-found raiz).
  return titleOrHttpInterrupt(
    () => loadClientEditPage(ctx, ulid),
    (data) => `Editar ${data.name}`,
  );
}

/**
 * Edição do cliente (tela nova, CLIENTES-186): dados, logo e configuração de
 * aprovação. Exige `update` no cliente (owner, admin, gestor vinculado);
 * cliente alheio → 403. `?aviso=`/`?erro=` (chaves conhecidas) vêm do envio
 * da logo sem JavaScript.
 */
export default async function EditClientPage({ params, searchParams }: PageProps) {
  const { ulid } = await params;
  const query = await searchParams;
  const ctx = await requireAgencyContext();
  const data = await withPageErrors(() => loadClientEditPage(ctx, ulid));
  const branding = await getShellBranding();

  return (
    <>
      <BackLink href={CLIENT_ROUTES.show(data.ulid)}>{data.name}</BackLink>
      <PageHeader titleOnMobile title="Editar cliente" subtitle={data.name} />
      <div className="mt-4 lg:mt-6">
        <PageFeedbackProvider
          initial={panelNoticeText(query[PANEL_NOTICE_PARAM])}
          initialError={panelErrorText(query[PANEL_ERROR_PARAM])}
        >
          {/* grid-cols-1 no celular: a coluna implícita cresceria até o min-content. */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <section className="card p-4 lg:col-span-2" aria-labelledby="dados">
              <h2 id="dados" className="mb-3 text-sm font-semibold">
                Dados do cliente
              </h2>
              <ClientForm
                action={salvarCliente.bind(null, data.ulid)}
                initial={data.form}
                brazilTimezones={BRAZIL_TIMEZONES}
                otherTimezones={otherTimeZones()}
                agencyColor={branding.primaryColor}
                submitLabel="Salvar dados do cliente"
                cancelHref={CLIENT_ROUTES.show(data.ulid)}
              />
            </section>
            <section className="card p-4" aria-labelledby="logo-titulo">
              <h2 id="logo-titulo" className="mb-3 text-sm font-semibold">
                Logo
              </h2>
              <ClientLogoForm
                clientName={data.name}
                logoUrl={data.logoUrl}
                initial={clientInitial(data.name)}
                uploadUrl={CLIENT_ROUTES.logo(data.ulid)}
                remove={removerLogoCliente.bind(null, data.ulid)}
              />
            </section>
            {data.canEditSettings && (
              <section
                id="aprovacao"
                className="card scroll-mt-20 p-4 lg:col-span-3"
                aria-labelledby="aprovacao-titulo"
              >
                <h2 id="aprovacao-titulo" className="mb-3 text-sm font-semibold">
                  Configuração de aprovação
                </h2>
                <ClientSettingsForm
                  action={salvarConfiguracaoCliente.bind(null, data.ulid)}
                  initial={data.settings}
                  autoPublishLabel={autoPublishOnApprovalLabels(instagramEnabled()).checkbox}
                />
              </section>
            )}
          </div>
        </PageFeedbackProvider>
      </div>
    </>
  );
}
