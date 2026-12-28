import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { cadastrarCliente } from '@/app/_actions/clients';
import { ClientForm } from '@/components/clients/client-form';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Card } from '@/components/ui/display';
import { clientPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { titleOrHttpInterrupt } from '@/server/lib/page-guards';
import { newClientFormDefaults } from '@/server/modules/clients/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { getShellBranding } from '@/server/modules/shell/queries';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import { BRAZIL_TIMEZONES, otherTimeZones } from '@/shared/rules/timezones';

/** Título da aba: o da página, ou o do 403 para quem não abre a área (B-26). */
export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    async () => assertCan(ctx, clientPolicy, 'create'),
    () => 'Novo cliente',
  );
}

/**
 * Cadastro de cliente (tela nova: o Laravel não a tinha, CLIENTES-186;
 * decisão em docs/ARQUITETURA.md). Só quem pode `create` (owner e admin).
 */
export default async function NewClientPage() {
  const ctx = await requireAgencyContext();
  if (!can(ctx, clientPolicy, 'create')) {
    forbidden();
  }
  const branding = await getShellBranding();
  return (
    <>
      <BackLink href={CLIENT_ROUTES.list}>Clientes</BackLink>
      <PageHeader
        titleOnMobile
        title="Novo cliente"
        subtitle="Nome, fuso e cor do perfil atendido"
      />
      <Card className="mt-4 p-4 lg:mt-6">
        <ClientForm
          action={cadastrarCliente}
          initial={newClientFormDefaults()}
          brazilTimezones={BRAZIL_TIMEZONES}
          otherTimezones={otherTimeZones()}
          agencyColor={branding.primaryColor}
          submitLabel="Cadastrar cliente"
          cancelHref={CLIENT_ROUTES.list}
          creating
        />
      </Card>
    </>
  );
}
