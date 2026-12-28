import type { Metadata } from 'next';
import Link from 'next/link';
import { forbidden } from 'next/navigation';
import { ClientSelector } from '@/components/clients/client-selector';
import { PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { PageHeader } from '@/components/layout/page-header';
import { BriefStatusForm } from '@/components/planning/brief-status-form';
import { LinkButton } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { Badge, Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadBriefsPage } from '@/server/modules/briefs/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { assertCanOpenAgencyArea, canOpenAgencyArea } from '@/server/modules/shell/navigation';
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
      assertCanOpenAgencyArea(ctx, 'briefs');
      return loadBriefsPage(ctx, query);
    },
    () => 'Briefings',
  );
}

const EMPTY_BY_FILTER = {
  abertos: 'Nenhum briefing aberto',
  atendidos: 'Nenhum briefing atendido',
  arquivados: 'Nenhum briefing arquivado',
  todos: 'Nenhum briefing ainda',
} as const;

/**
 * `/painel/briefings` (tela do webapp: no Laravel briefings não tinham tela,
 * POSTS-117): `briefs.view` (BriefPolicy `viewAny`). Seletor de cliente com
 * "Todos os clientes", o filtro de situação (Abertos, Atendidos, Arquivados,
 * Todos), "Novo briefing" (`briefs.create`) e, para quem tem `briefs.manage`,
 * a troca de situação em cada briefing.
 */
export default async function BriefsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'briefs')) {
    forbidden();
  }
  const params = await searchParams;
  const page = await withPageErrors(() => loadBriefsPage(ctx, params));
  const notice = panelNoticeText(params.aviso);
  const aggregated = page.client === null;

  return (
    <>
      <PageHeader
        title="Briefings"
        subtitle={page.client?.name ?? 'Todos os clientes'}
        actions={
          <>
            <ClientSelector
              options={page.clientOptions}
              selectedUlid={page.client?.ulid ?? null}
              allowAll
              keep={page.clientSelectorKeep}
            />
            {page.createHref !== null && (
              <LinkButton href={page.createHref} prefetch={false}>
                Novo briefing
              </LinkButton>
            )}
          </>
        }
      />
      <div className="mt-4 space-y-4 lg:mt-6">
        {page.clientOptions.length === 0 ? (
          <Card data-testid="briefs-no-client">
            {page.seesEveryClient ? (
              <EmptyState
                title="Nenhum cliente cadastrado"
                action={{ label: 'Ir para Clientes', href: CLIENT_ROUTES.list }}
              >
                Cadastre o primeiro cliente em Clientes. Os briefings de cada cliente aparecem aqui.
              </EmptyState>
            ) : (
              <EmptyState title="Nenhum cliente atribuído a você">
                Peça a um administrador para vincular você a um cliente. Os briefings dos clientes
                que você acompanha aparecem aqui.
              </EmptyState>
            )}
          </Card>
        ) : (
          <PageFeedbackProvider initial={notice} consumeUrlNotice>
            <nav aria-label="Situação dos briefings" className="flex flex-wrap gap-1">
              {page.filters.map((filter) => (
                <Link
                  key={filter.value}
                  href={filter.href}
                  prefetch={false}
                  aria-current={filter.current ? 'page' : undefined}
                  className={cn(
                    'rounded-lg px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600',
                    filter.current
                      ? 'bg-brand-600 text-white'
                      : 'bg-white text-slate-700 ring-1 ring-slate-200 ring-inset hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700 dark:hover:bg-slate-800',
                  )}
                >
                  {filter.label}
                </Link>
              ))}
            </nav>
            {page.briefs.length === 0 ? (
              <Card className="mt-4" data-testid="briefs-empty">
                <EmptyState
                  title={EMPTY_BY_FILTER[page.filter]}
                  action={
                    page.createHref === null || page.filter !== 'abertos'
                      ? undefined
                      : { label: 'Novo briefing', href: page.createHref }
                  }
                >
                  {page.filter === 'abertos'
                    ? page.createHref === null
                      ? 'Quando um briefing for registrado, ele aparece aqui até ser atendido.'
                      : 'Registre o briefing que o cliente mandou (por e-mail, mensagem ou reunião) para a equipe produzir a partir dele.'
                    : 'Veja os briefings abertos, ou escolha outra situação acima.'}
                </EmptyState>
              </Card>
            ) : (
              <ul className="mt-4 grid grid-cols-1 gap-3" data-testid="brief-list">
                {page.briefs.map((brief) => (
                  <li key={brief.ulid} data-brief={brief.ulid} className="card min-w-0 p-4">
                    {/* Título, texto e cliente são dado do usuário (até 255/10.000 sem espaço). */}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <h2 className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">
                        {brief.title}
                      </h2>
                      <Badge classes={brief.statusClasses} className="shrink-0">
                        {brief.statusLabel}
                      </Badge>
                    </div>
                    {aggregated && (
                      <p className="mt-0.5 text-xs font-medium text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                        {brief.clientName}
                      </p>
                    )}
                    <p className="mt-1 text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-400">
                      {brief.submittedLabel}
                    </p>
                    {brief.body !== null && (
                      <p className="mt-2 text-sm whitespace-pre-line text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200">
                        {brief.body}
                      </p>
                    )}
                    {brief.canChangeStatus && (
                      <div className="mt-3">
                        <BriefStatusForm
                          briefUlid={brief.ulid}
                          briefTitle={brief.title}
                          status={brief.status}
                          options={page.statusOptions}
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </PageFeedbackProvider>
        )}
      </div>
    </>
  );
}
