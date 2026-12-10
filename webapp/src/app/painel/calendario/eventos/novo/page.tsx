import type { Metadata } from 'next';
import { criarEvento } from '@/app/_actions/calendar-events';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { EventForm } from '@/components/planning/event-form';
import { Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadNewEventPage } from '@/server/modules/calendar-events/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { CLIENT_ROUTES } from '@/shared/panel-notices';

/** Título da aba: o da página, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  return titleOrHttpInterrupt(
    () => loadNewEventPage(ctx, query),
    () => 'Novo evento',
  );
}

/**
 * `/painel/calendario/eventos/novo?cliente=&dia=` (tela do webapp,
 * POSTS-121): `calendar.manage` (sem a permissão → 403); o cliente e o dia
 * sugeridos pela URL. Depois de criar, volta ao calendário no dia do evento.
 */
export default async function NewEventPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireAgencyContext();
  const params = await searchParams;
  const page = await withPageErrors(() => loadNewEventPage(ctx, params));
  return (
    <>
      <BackLink href={page.backHref}>Calendário</BackLink>
      <PageHeader
        titleOnMobile
        title="Novo evento"
        subtitle="Reunião, prazo, data comemorativa ou outro compromisso no calendário"
      />
      <div className="mt-4 lg:mt-6">
        {page.clientOptions.length === 0 ? (
          <Card>
            <EmptyState
              title="Nenhum cliente para o evento"
              action={{ label: 'Ir para Clientes', href: CLIENT_ROUTES.list }}
            >
              O evento é de um cliente. Cadastre um cliente (ou peça para ser vinculado a um) e
              volte aqui.
            </EmptyState>
          </Card>
        ) : (
          <Card className="p-4 sm:p-6">
            <EventForm
              action={criarEvento}
              initial={page.form}
              clients={page.clientOptions}
              selectedClient={page.selectedUlid}
              submitLabel="Criar evento"
              cancelHref={page.backHref}
            />
          </Card>
        )}
      </div>
    </>
  );
}
