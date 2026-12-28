import type { Metadata } from 'next';
import { cadastrarContato } from '@/app/_actions/commercial';
import { LeadForm } from '@/components/commercial/lead-form';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Card } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadNewLeadPage } from '@/server/modules/commercial/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { COMMERCIAL_ROUTES } from '@/shared/commercial-view';

/** Título da aba: o da página, ou o do 403 quando a leitura nega (B-26). */
export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    () => loadNewLeadPage(ctx),
    () => 'Novo contato',
  );
}

/**
 * `/painel/comercial/contatos/novo` (ESPEC-FASES-2-4, G.2.2, item 1, e G.6): cadastrar quem pediu
 * orçamento e ainda não é cliente. `commercial.manage` (owner, admin, gestor); o criador → 403.
 * O responsável sugerido é quem cadastra. No sucesso, abre o contato com o aviso.
 */
export default async function NewLeadPage() {
  const ctx = await requireAgencyContext();
  const page = await withPageErrors(() => loadNewLeadPage(ctx));
  const back = COMMERCIAL_ROUTES.hub({ aba: 'contatos' });
  return (
    <>
      <BackLink href={back}>Contatos</BackLink>
      <PageHeader
        titleOnMobile
        title="Novo contato"
        subtitle="Quem pediu orçamento e ainda não é cliente"
      />
      <div className="mt-4 lg:mt-6">
        <Card className="p-4 sm:p-6">
          <LeadForm
            action={cadastrarContato}
            initial={{
              contactName: '',
              organizationName: '',
              document: '',
              email: '',
              phone: '',
              city: '',
              source: '',
              notes: '',
              ownerUserUlid: page.ownerUserUlid,
            }}
            ownerCandidates={page.ownerCandidates}
            submitLabel="Cadastrar contato"
            cancelHref={back}
          />
        </Card>
      </div>
    </>
  );
}
