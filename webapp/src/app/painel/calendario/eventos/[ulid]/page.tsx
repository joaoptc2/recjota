import type { Metadata } from 'next';
import { salvarEvento } from '@/app/_actions/calendar-events';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { DeleteEventButton } from '@/components/planning/delete-event-button';
import { EventForm } from '@/components/planning/event-form';
import { Badge, Card } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadEventPage } from '@/server/modules/calendar-events/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';

type Params = { params: Promise<{ ulid: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { ulid } = await params;
  const ctx = await requireAgencyContext();
  // No 403, o título da página de acesso negado (não o do not-found raiz).
  return titleOrHttpInterrupt(
    () => loadEventPage(ctx, ulid),
    (event) => event.title,
  );
}

/**
 * `/painel/calendario/eventos/<ulid>` (tela do webapp, POSTS-121): ver é
 * `posts.view` no cliente do evento (alheio → 403; inexistente, excluído ou
 * de cliente arquivado → 404); editar e excluir, `calendar.manage`.
 */
export default async function EventPage({ params }: Params) {
  const { ulid } = await params;
  const ctx = await requireAgencyContext();
  const event = await withPageErrors(() => loadEventPage(ctx, ulid));
  return (
    <>
      <BackLink href={event.calendarHref}>Calendário de {event.client.name}</BackLink>
      <PageHeader titleOnMobile title={event.title} subtitle={event.client.name} />
      <div className="mt-4 grid grid-cols-1 gap-4 lg:mt-6 lg:grid-cols-3">
        <section className="card min-w-0 p-4 lg:col-span-1" aria-labelledby="evento-detalhes">
          <h2 id="evento-detalhes" className="text-sm font-semibold">
            Detalhes
          </h2>
          <dl className="mt-3 space-y-2 text-sm [overflow-wrap:anywhere]">
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Tipo</dt>
              <dd>
                <Badge classes={event.typeClasses}>{event.typeLabel}</Badge>
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Quando</dt>
              <dd data-testid="event-when">
                {event.whenLabel} ({event.timeZoneLabel})
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Local</dt>
              <dd>{event.location ?? 'Não informado'}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500 dark:text-slate-400">Descrição</dt>
              <dd className="whitespace-pre-line">{event.description ?? 'Sem descrição'}</dd>
            </div>
          </dl>
        </section>
        {event.canUpdate ? (
          <section
            className="card min-w-0 p-4 sm:p-6 lg:col-span-2"
            aria-labelledby="evento-editar"
          >
            <h2 id="evento-editar" className="mb-4 text-sm font-semibold">
              Editar evento
            </h2>
            <EventForm
              action={salvarEvento.bind(null, event.ulid)}
              initial={event.form}
              timeZoneLabel={event.timeZoneLabel}
              submitLabel="Salvar evento"
              cancelHref={event.calendarHref}
            />
            {event.canDelete && (
              <div className="mt-6 border-t border-slate-200 pt-4 dark:border-slate-800">
                <DeleteEventButton eventUlid={event.ulid} title={event.title} />
              </div>
            )}
          </section>
        ) : (
          <Card className="p-4 lg:col-span-2">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Seu papel vê os eventos do calendário, mas não os cria nem muda: peça a um gestor para
              ajustar este evento.
            </p>
          </Card>
        )}
      </div>
    </>
  );
}
