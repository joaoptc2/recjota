import type { Metadata } from 'next';
import { PageHeader } from '@/components/layout/page-header';
import {
  PortalCalendarGrid,
  PortalCalendarList,
  PortalCalendarToolbar,
} from '@/components/portal/portal-calendar';
import { LinkButton } from '@/components/ui/button';
import { Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadPortalCalendar } from '@/server/modules/portal/calendar';
import { requireClientContext } from '@/server/modules/shell/guards';
import { portalApprovalsLinkLabel, QUEUE_MESSAGES } from '@/shared/rules/approval-queue';
import { PORTAL_CALENDAR_TEXT } from '@/shared/rules/portal-calendar';

/** Título da aba: o da página, ou o do 403 para quem não tem `posts.view` (B-26). */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const ctx = await requireClientContext();
  const query = await searchParams;
  return titleOrHttpInterrupt(
    () => loadPortalCalendar(ctx, query),
    () => PORTAL_CALENDAR_TEXT.title,
  );
}

/**
 * `/portal/calendario` (Fase 1, docs/PRODUTO.md; ARQUITETURA §34): o mês dos posts do cliente,
 * só leitura. No topo, o contador "N posts aguardando sua aprovação" com o caminho para
 * Aprovações (sem nada pendente, "Nada pendente." e a data do próximo post planejado); depois,
 * as setas, "Hoje" e o mês; a grade a partir de 640 px e a lista por dia no celular. Rascunho e
 * revisão interna não aparecem. Sem cliente vinculado, só o aviso e o que fazer; mês sem post, o
 * estado vazio com o próximo passo. A leitura (`getPortalCalendar`) decide tudo.
 */
export default async function PortalCalendarPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireClientContext();
  const params = await searchParams;
  const page = await withPageErrors(() => loadPortalCalendar(ctx, params));

  return (
    <>
      <PageHeader
        variant="portal"
        title={PORTAL_CALENDAR_TEXT.title}
        subtitle={PORTAL_CALENDAR_TEXT.subtitle}
      />
      {!page.hasClients ? (
        <Card className="mt-5" data-testid="portal-calendar-no-client">
          <EmptyState title={QUEUE_MESSAGES.portalNoClientTitle}>
            {QUEUE_MESSAGES.portalNoClientHint}
          </EmptyState>
        </Card>
      ) : (
        <div className="mt-5 space-y-5">
          {page.awaitingLine !== null ? (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/60"
              data-testid="portal-calendar-awaiting"
            >
              <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                {page.awaitingLine}
              </p>
              <LinkButton
                href={page.approvalsHref}
                prefetch={false}
                className="px-3 py-1.5 text-xs"
              >
                {portalApprovalsLinkLabel(page.canDecide)}
              </LinkButton>
            </div>
          ) : (
            <p
              className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
              data-testid="portal-calendar-nothing-pending"
            >
              {page.nothingPendingLine}
            </p>
          )}

          <section aria-labelledby="mes-do-calendario" className="space-y-3">
            <PortalCalendarToolbar page={page} />
            <p className="text-xs text-slate-600 dark:text-slate-400">{page.timeZoneNote}</p>
            {page.monthPostCount === 0 ? (
              <Card data-testid="portal-calendar-empty">
                <EmptyState title={PORTAL_CALENDAR_TEXT.emptyMonthTitle}>
                  {PORTAL_CALENDAR_TEXT.emptyMonthHint}
                </EmptyState>
              </Card>
            ) : (
              <>
                <PortalCalendarGrid page={page} />
                <PortalCalendarList page={page} />
              </>
            )}
          </section>
        </div>
      )}
    </>
  );
}
