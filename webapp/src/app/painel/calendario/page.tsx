import type { Metadata } from 'next';
import { forbidden } from 'next/navigation';
import { CalendarBoard } from '@/components/calendar/calendar-board';
import { CalendarToolbar } from '@/components/calendar/calendar-toolbar';
import { FeedGrid } from '@/components/calendar/feed-grid';
import { ClientSelector } from '@/components/clients/client-selector';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { PageHeader } from '@/components/layout/page-header';
import { LinkButton } from '@/components/ui/button';
import { Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadCalendarPage } from '@/server/modules/calendar/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { assertCanOpenAgencyArea, canOpenAgencyArea } from '@/server/modules/shell/navigation';
import { calendarHref } from '@/shared/calendar-view';
import { CLIENT_ROUTES, panelNoticeText } from '@/shared/panel-notices';

/** Título da aba: o da página, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  return titleOrHttpInterrupt(
    async () => {
      assertCanOpenAgencyArea(ctx, 'calendar');
      return loadCalendarPage(ctx, query);
    },
    () => 'Calendário',
  );
}

/**
 * `/painel/calendario` (POSTS-087 a POSTS-099, POSTS-187 a POSTS-195,
 * TELAS-132 a TELAS-139): `viewAny` de Post (`posts.view`). Seletor de
 * cliente com "Todos os clientes" (só com mais de um cliente; trocar mantém
 * visão, âncora, status e tipo), a barra com as setas, "Hoje", o período, as
 * visões e os filtros, e a visão escolhida: Mês, Semana e Lista (com o
 * arrastar e o menu "Reagendar") ou a Grade de feed. Tudo no endereço
 * (`?cliente=&view=&anchor=&status=&type=&accountId=&campaignId=`). Desde o
 * passo C3, a camada de eventos (Mês, Semana e Lista) e "Novo evento" para
 * quem tem `calendar.manage`; o aviso de evento criado, salvo ou excluído
 * chega pela URL (`?aviso=`) e sai dela depois de mostrado.
 */
export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'calendar')) {
    forbidden();
  }
  const params = await searchParams;
  const calendar = await withPageErrors(() => loadCalendarPage(ctx, params));
  const notice = panelNoticeText(params.aviso);
  const { query, client } = calendar;
  const aggregated = client === null;
  const timeZoneNote = aggregated
    ? `Cada post aparece no dia e na hora do fuso do seu cliente; "Hoje" segue o fuso da agência (${calendar.timeZoneLabel}).`
    : `Dias e horas no fuso do cliente (${calendar.timeZoneLabel}).`;
  // O estado inteiro identifica a tela: navegar (outro período, visão ou filtro) recomeça
  // o retorno do arrastar; o `refresh()` depois de mover mantém (mesmo endereço).
  const stateKey = calendarHref({
    cliente: client?.ulid ?? null,
    view: query.view,
    anchor: calendar.anchor,
    status: query.status,
    type: query.type,
    accountId: query.accountId,
    campaignId: query.campaignId,
  });

  return (
    <>
      <PageHeader
        title="Calendário"
        subtitle={client?.name ?? 'Todos os clientes'}
        actions={
          <>
            <ClientSelector
              options={calendar.clientOptions}
              selectedUlid={client?.ulid ?? null}
              allowAll
              keep={calendar.clientSelectorKeep}
            />
            {calendar.hrefs.newPost !== null && (
              <LinkButton href={calendar.hrefs.newPost} variant="secondary" prefetch={false}>
                Novo post
              </LinkButton>
            )}
            {calendar.hrefs.newEvent !== null && (
              <LinkButton href={calendar.hrefs.newEvent} variant="secondary" prefetch={false}>
                Novo evento
              </LinkButton>
            )}
          </>
        }
      />
      <div className="mt-4 space-y-4 lg:mt-6">
        {notice !== null && (
          <PageFeedbackProvider initial={notice} consumeUrlNotice>
            {null}
          </PageFeedbackProvider>
        )}
        {calendar.clientOptions.length === 0 ? (
          <Card data-testid="calendar-no-client">
            {calendar.seesEveryClient ? (
              <EmptyState
                title="Nenhum cliente cadastrado"
                action={{ label: 'Ir para Clientes', href: CLIENT_ROUTES.list }}
              >
                Cadastre o primeiro cliente em Clientes. Os posts dele aparecem aqui assim que
                tiverem data.
              </EmptyState>
            ) : (
              <EmptyState title="Nenhum cliente atribuído a você">
                Peça a um administrador para vincular você a um cliente. Os posts dos clientes que
                você acompanha aparecem aqui.
              </EmptyState>
            )}
          </Card>
        ) : (
          <>
            <CalendarToolbar
              periodLabel={calendar.periodLabel}
              view={query.view}
              hrefs={calendar.hrefs}
              query={query}
              filters={calendar.filters}
              keep={calendar.filterKeep}
              timeZoneNote={timeZoneNote}
            />
            <section aria-label={`Calendário: ${calendar.periodLabel}`}>
              {query.view === 'grade' ? (
                <FeedGrid
                  posts={calendar.posts}
                  aggregated={aggregated}
                  filtered={calendar.filters.active}
                  clearFiltersHref={calendar.hrefs.clearFilters}
                />
              ) : (
                <CalendarBoard
                  key={stateKey}
                  view={query.view}
                  days={calendar.days}
                  posts={calendar.posts}
                  events={calendar.events}
                  aggregated={aggregated}
                  filtered={calendar.filters.active}
                  clearFiltersHref={calendar.hrefs.clearFilters}
                  newPostHref={calendar.hrefs.newPost}
                />
              )}
            </section>
          </>
        )}
      </div>
    </>
  );
}
