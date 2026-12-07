import type { Metadata } from 'next';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { BriefForm } from '@/components/planning/brief-form';
import { Card, EmptyState } from '@/components/ui/display';
import { withPageErrors } from '@/server/lib/page-guards';
import { getNewBriefPage } from '@/server/modules/briefs/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { CLIENT_ROUTES } from '@/shared/panel-notices';
import { BRIEF_ROUTES } from '@/shared/planning-view';

export const metadata: Metadata = { title: 'Novo briefing' };

/**
 * `/painel/briefings/novo?cliente=` (tela do webapp): `briefs.create` (sem a
 * permissão → 403); o cliente sugerido pelo `?cliente=` (alheio → 403,
 * inexistente → 404).
 */
export default async function NewBriefPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireAgencyContext();
  const params = await searchParams;
  const page = await withPageErrors(() => getNewBriefPage(ctx, params));
  const back = BRIEF_ROUTES.list({ cliente: page.selectedUlid });
  return (
    <>
      <BackLink href={back}>Briefings</BackLink>
      <PageHeader
        titleOnMobile
        title="Novo briefing"
        subtitle="O que o cliente pediu, para a equipe produzir"
      />
      <div className="mt-4 lg:mt-6">
        {page.clientOptions.length === 0 ? (
          <Card>
            <EmptyState
              title="Nenhum cliente para o briefing"
              action={{ label: 'Ir para Clientes', href: CLIENT_ROUTES.list }}
            >
              O briefing é de um cliente. Cadastre um cliente (ou peça para ser vinculado a um) e
              volte aqui.
            </EmptyState>
          </Card>
        ) : (
          <Card className="p-4 sm:p-6">
            <BriefForm
              clients={page.clientOptions}
              selectedClient={page.selectedUlid}
              cancelHref={back}
            />
          </Card>
        )}
      </div>
    </>
  );
}
