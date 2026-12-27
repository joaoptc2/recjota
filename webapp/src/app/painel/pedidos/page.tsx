import type { Metadata } from 'next';
import Link from 'next/link';
import { forbidden } from 'next/navigation';
import { ClientSelector } from '@/components/clients/client-selector';
import { PageHeader } from '@/components/layout/page-header';
import { LinkButton } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { Badge, Card, EmptyState } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { loadMaterialRequestsPage } from '@/server/modules/material-requests/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { assertCanOpenAgencyArea, canOpenAgencyArea } from '@/server/modules/shell/navigation';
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
    async () => {
      assertCanOpenAgencyArea(ctx, 'materials');
      return loadMaterialRequestsPage(ctx, query);
    },
    () => 'Pedidos',
  );
}

/**
 * `/painel/pedidos` — pedidos de material ao cliente (ESPEC-FASE-5, FA.5; trilha A2):
 * `briefs.view` e o módulo "Briefings e pedidos". Seletor de cliente com "Todos os clientes", os
 * filtros (Abertos, Para conferir, Atrasados, Concluídos, Todos), "Novo pedido" (`briefs.manage`)
 * e um cartão por pedido com a situação, o andamento ("3 de 5 respondidos · 2 para conferir") e o
 * prazo. Estado vazio diz o próximo passo.
 */
export default async function MaterialRequestsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await requireAgencyContext();
  if (!canOpenAgencyArea(ctx, 'materials')) {
    forbidden();
  }
  const params = await searchParams;
  const page = await withPageErrors(() => loadMaterialRequestsPage(ctx, params));
  const aggregated = page.client === null;

  return (
    <>
      <PageHeader
        title="Pedidos"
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
              <LinkButton href={page.createHref} prefetch={false} className="min-h-11">
                Novo pedido
              </LinkButton>
            )}
          </>
        }
      />
      <div className="mt-4 space-y-4 lg:mt-6">
        {page.clientOptions.length === 0 ? (
          <Card data-testid="materials-no-client">
            {page.seesEveryClient ? (
              <EmptyState
                title="Nenhum cliente cadastrado"
                action={{ label: 'Ir para Clientes', href: CLIENT_ROUTES.list }}
              >
                Cadastre o primeiro cliente em Clientes. Os pedidos de material de cada cliente
                aparecem aqui.
              </EmptyState>
            ) : (
              <EmptyState title="Nenhum cliente atribuído a você">
                Peça a um administrador para vincular você a um cliente. Os pedidos dos clientes que
                você acompanha aparecem aqui.
              </EmptyState>
            )}
          </Card>
        ) : (
          <>
            <nav aria-label="Situação dos pedidos" className="flex flex-wrap gap-1">
              {page.filters.map((filter) => (
                <Link
                  key={filter.value}
                  href={filter.href}
                  prefetch={false}
                  aria-current={filter.current ? 'page' : undefined}
                  className={cn(
                    'inline-flex min-h-11 items-center rounded-lg px-3 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600 sm:min-h-0',
                    filter.current
                      ? 'bg-brand-600 text-white'
                      : 'bg-white text-slate-700 ring-1 ring-slate-200 ring-inset hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700 dark:hover:bg-slate-800',
                  )}
                >
                  {filter.label}
                </Link>
              ))}
            </nav>
            {page.rows.length === 0 ? (
              <Card data-testid="materials-empty">
                <EmptyState
                  title={page.empty.title}
                  action={
                    page.createHref === null || page.filter !== 'abertos'
                      ? undefined
                      : { label: 'Novo pedido', href: page.createHref }
                  }
                >
                  {page.empty.body}
                </EmptyState>
              </Card>
            ) : (
              <ul className="grid grid-cols-1 gap-3" data-testid="material-list">
                {page.rows.map((row) => (
                  <li key={row.ulid} data-material-request={row.ulid} className="min-w-0">
                    <Link
                      href={row.href}
                      prefetch={false}
                      className="card block min-w-0 p-4 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:hover:bg-slate-800/60"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <h2 className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere]">
                          {row.title}
                        </h2>
                        <Badge classes={row.displayClasses} className="shrink-0">
                          {row.displayLabel}
                        </Badge>
                      </div>
                      {aggregated && (
                        <p className="mt-0.5 text-xs font-medium text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                          {row.clientName}
                        </p>
                      )}
                      <p className="mt-1 text-sm text-slate-700 dark:text-slate-200">
                        {row.progressLabel}
                        {row.dueLabel !== null && (
                          <span
                            className={cn(
                              'ml-1',
                              row.overdue
                                ? 'font-medium text-rose-700 dark:text-rose-300'
                                : 'text-slate-600 dark:text-slate-400',
                            )}
                          >
                            · {row.dueLabel}
                          </span>
                        )}
                      </p>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {page.truncated && (
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Mostrando os pedidos mais recentes. Escolha um cliente ou outra situação para ver os
                demais.
              </p>
            )}
          </>
        )}
      </div>
    </>
  );
}
