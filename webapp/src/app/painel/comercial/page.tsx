import type { Metadata } from 'next';
import Link from 'next/link';
import { usarCatalogoSugerido } from '@/app/_actions/commercial';
import {
  CatalogRow,
  CommercialTabs,
  ContractRow,
  CountCard,
  LeadRow,
  QuoteRow,
} from '@/components/commercial/hub';
import { ActionButton, PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { PageHeader } from '@/components/layout/page-header';
import { buttonClasses, LinkButton } from '@/components/ui/button';
import { Card, EmptyState } from '@/components/ui/display';
import { Input, Select } from '@/components/ui/form';
import { Pagination } from '@/components/ui/pagination';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { type CommercialHubPage, loadCommercialHubPage } from '@/server/modules/commercial/pages';
import { canCreateQuote } from '@/server/modules/commercial/quote-screens';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import {
  COMMERCIAL_MESSAGES,
  COMMERCIAL_ROUTES,
  COMMERCIAL_TAB_LABELS,
  type CommercialTab,
} from '@/shared/commercial-view';
import { panelNoticeText } from '@/shared/panel-notices';
import { HUB_PAGE_SIZE, HUB_SEARCH_MAX } from '@/shared/rules/commercial/hub';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';

type Query = Promise<Record<string, string | string[] | undefined>>;

const H = COMMERCIAL_SCREEN_MESSAGES.hub;

/** Título da aba: o da página, ou o do 403 quando a área nega (B-26). */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: Query;
}): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  return titleOrHttpInterrupt(
    () => loadCommercialHubPage(ctx, query),
    (page) => `Comercial · ${COMMERCIAL_TAB_LABELS[page.tab]}`,
  );
}

const SEARCH_LABELS: Readonly<Record<CommercialTab, string>> = Object.freeze({
  orcamentos: 'Buscar cliente, contato, título ou número',
  contratos: 'Buscar cliente, título ou número',
  contatos: 'Buscar nome, clínica, e-mail ou telefone',
  catalogo: 'Buscar serviço',
});

function HubFilters({ page }: { page: CommercialHubPage }) {
  const filtered = page.status !== '' || page.q !== null;
  return (
    <form
      method="get"
      className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
      aria-label={`Filtrar ${COMMERCIAL_TAB_LABELS[page.tab].toLocaleLowerCase('pt-BR')}`}
      noValidate
    >
      {page.tab !== 'orcamentos' && <input type="hidden" name="aba" value={page.tab} />}
      <div className="min-w-0 sm:w-56">
        <label htmlFor="comercial-filtro" className="label">
          Situação
        </label>
        <Select id="comercial-filtro" name="status" defaultValue={page.status} className="w-full">
          {page.filterOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </div>
      <div className="min-w-0 sm:w-72">
        <label htmlFor="comercial-busca" className="label">
          {SEARCH_LABELS[page.tab]}
        </label>
        <Input
          id="comercial-busca"
          name="q"
          type="search"
          maxLength={HUB_SEARCH_MAX}
          defaultValue={page.q ?? ''}
          autoComplete="off"
          className="w-full"
        />
      </div>
      <div className="flex gap-2">
        <button type="submit" className={buttonClasses('secondary')}>
          Filtrar
        </button>
        {filtered && (
          <Link href={COMMERCIAL_ROUTES.hub({ aba: page.tab })} className={buttonClasses('ghost')}>
            Limpar filtros
          </Link>
        )}
      </div>
    </form>
  );
}

function FilteredEmpty({ tab, text }: { tab: CommercialTab; text: string }) {
  return (
    <EmptyState
      title="Nada com estes filtros"
      action={{ label: 'Limpar filtros', href: COMMERCIAL_ROUTES.hub({ aba: tab }) }}
    >
      {text}
    </EmptyState>
  );
}

function CatalogActions({ withSuggested }: { withSuggested: boolean }) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      <LinkButton href={COMMERCIAL_ROUTES.catalogNew} prefetch={false}>
        Cadastrar serviço
      </LinkButton>
      {withSuggested && (
        <ActionButton
          action={usarCatalogoSugerido}
          variant="secondary"
          className=""
          pendingLabel="Adicionando…"
        >
          Usar catálogo sugerido
        </ActionButton>
      )}
    </div>
  );
}

/**
 * `/painel/comercial?aba=orcamentos|contratos|contatos|catalogo` (ESPEC-FASES-2-4, G.6; passo
 * C10a): o hub do Comercial. Cada aba tem endereço próprio, filtro de situação e busca num
 * formulário GET (funciona sem JavaScript), 20 por página. Orçamentos e Contratos mostram os
 * cartões "Aguardando aceite", "Vencem em 3 dias", "Aguardando assinatura" e "Falta a sua
 * assinatura", que levam ao filtro. O editor e a página do orçamento/contrato chegam no C10b.
 * `commercial.view` (owner, admin, gestor); o criador e o cliente → 403. Contatos só com
 * `commercial.manage`.
 */
export default async function CommercialHubRoute({ searchParams }: { searchParams: Query }) {
  const ctx = await requireAgencyContext();
  const params = await searchParams;
  const page = await withPageErrors(() => loadCommercialHubPage(ctx, params));
  const notice = panelNoticeText(params.aviso);
  const tabs = (['orcamentos', 'contratos', 'contatos', 'catalogo'] as const).filter(
    (tab) =>
      (tab !== 'contratos' || page.access.contracts) && (tab !== 'contatos' || page.access.leads),
  );
  const keep: Record<string, string> = {};
  if (page.tab !== 'orcamentos') keep.aba = page.tab;
  if (page.status !== '') keep.status = page.status;
  if (page.q !== null) keep.q = page.q;
  const { data } = page;

  const headerAction =
    data.tab === 'contatos' && data.list.canCreate ? (
      <LinkButton href={COMMERCIAL_ROUTES.leadNew} prefetch={false}>
        Novo contato
      </LinkButton>
    ) : data.tab === 'catalogo' && data.list.canManage ? (
      <LinkButton href={COMMERCIAL_ROUTES.catalogNew} prefetch={false}>
        Cadastrar serviço
      </LinkButton>
    ) : data.tab === 'orcamentos' && canCreateQuote(ctx) ? (
      <LinkButton href={COMMERCIAL_ROUTES.quoteNew()} prefetch={false} data-testid="quote-new">
        Novo orçamento
      </LinkButton>
    ) : undefined;

  return (
    <>
      <PageHeader title="Comercial" subtitle={H.subtitle} actions={headerAction} />
      <div className="mt-4 flex min-w-0 flex-col gap-4 lg:mt-6">
        <CommercialTabs tabs={tabs} current={page.tab} />
        <PageFeedbackProvider initial={notice} consumeUrlNotice>
          {data.tab === 'orcamentos' && (
            <div className="mb-4 grid grid-cols-2 gap-2 sm:max-w-md" data-testid="hub-counts">
              <CountCard
                count={page.counts.awaitingAcceptance}
                label="Aguardando aceite"
                href={COMMERCIAL_ROUTES.hub({ status: 'aguardando-aceite' })}
                active={page.status === 'aguardando-aceite'}
              />
              <CountCard
                count={page.counts.expiringSoon}
                label="Vencem em 3 dias"
                href={COMMERCIAL_ROUTES.hub({ status: 'vencem-em-3-dias' })}
                active={page.status === 'vencem-em-3-dias'}
              />
            </div>
          )}
          {data.tab === 'contratos' && (
            <div className="mb-4 grid grid-cols-2 gap-2 sm:max-w-md" data-testid="hub-counts">
              <CountCard
                count={page.counts.awaitingSignatures}
                label="Aguardando assinatura"
                href={COMMERCIAL_ROUTES.hub({ aba: 'contratos', status: 'aguardando-assinatura' })}
                active={page.status === 'aguardando-assinatura'}
              />
              <CountCard
                count={page.counts.mineToSign}
                label="Falta a sua assinatura"
                href={COMMERCIAL_ROUTES.hub({ aba: 'contratos', status: 'falta-a-sua-assinatura' })}
                active={page.status === 'falta-a-sua-assinatura'}
              />
            </div>
          )}

          <HubFilters page={page} />

          {data.tab === 'orcamentos' &&
            (data.list.rows.length === 0 ? (
              <Card data-testid="hub-empty">
                {data.list.unfilteredTotal > 0 ? (
                  <FilteredEmpty
                    tab="orcamentos"
                    text="Nenhum orçamento com estes filtros. Limpe os filtros para ver todos."
                  />
                ) : (
                  <EmptyState
                    title="Nenhum orçamento ainda"
                    action={{
                      label: H.quotesFromCatalogHint,
                      href: COMMERCIAL_ROUTES.hub({ aba: 'catalogo' }),
                    }}
                  >
                    {H.quotesEmpty}
                  </EmptyState>
                )}
              </Card>
            ) : (
              <ul className="flex flex-col gap-2" data-testid="hub-quotes">
                {data.list.rows.map((row) => (
                  <li key={row.ulid} className="min-w-0">
                    <QuoteRow quote={row} />
                  </li>
                ))}
              </ul>
            ))}

          {data.tab === 'contratos' &&
            (data.list.rows.length === 0 ? (
              <Card data-testid="hub-empty">
                {data.list.unfilteredTotal > 0 ? (
                  <FilteredEmpty tab="contratos" text={H.contractsEmptyFiltered} />
                ) : (
                  <EmptyState
                    title="Nenhum contrato ainda"
                    action={{
                      label: 'Ver orçamentos aceitos',
                      href: COMMERCIAL_ROUTES.hub({ status: 'aceito' }),
                    }}
                  >
                    {H.contractsEmpty}
                  </EmptyState>
                )}
              </Card>
            ) : (
              <ul className="flex flex-col gap-2" data-testid="hub-contracts">
                {data.list.rows.map((row) => (
                  <li key={row.ulid} className="min-w-0">
                    <ContractRow contract={row} />
                  </li>
                ))}
              </ul>
            ))}

          {data.tab === 'contatos' &&
            (data.list.rows.length === 0 ? (
              <Card data-testid="hub-empty">
                {page.status !== '' || page.q !== null ? (
                  <FilteredEmpty tab="contatos" text={H.leadsEmptyFiltered} />
                ) : (
                  <EmptyState
                    title="Nenhum contato em negociação"
                    action={
                      data.list.canCreate
                        ? { label: 'Novo contato', href: COMMERCIAL_ROUTES.leadNew }
                        : undefined
                    }
                  >
                    {COMMERCIAL_MESSAGES.leads.empty}
                  </EmptyState>
                )}
              </Card>
            ) : (
              <ul className="flex flex-col gap-2" data-testid="hub-leads">
                {data.list.rows.map((row) => (
                  <li key={row.ulid} className="min-w-0">
                    <LeadRow lead={row} />
                  </li>
                ))}
              </ul>
            ))}

          {data.tab === 'catalogo' && (
            <>
              {!data.list.canManage && (
                <p className="mb-4 text-sm text-slate-600 dark:text-slate-300">
                  {H.catalogReadOnly}
                </p>
              )}
              {data.list.rows.length === 0 ? (
                <Card data-testid="hub-empty">
                  {page.q !== null ? (
                    <FilteredEmpty
                      tab="catalogo"
                      text="Nenhum serviço com estes filtros. Limpe os filtros para ver todos."
                    />
                  ) : page.status === 'pacotes' ? (
                    <EmptyState
                      title="Nenhum pacote de fotos"
                      action={
                        data.list.canManage
                          ? { label: 'Novo item', href: COMMERCIAL_ROUTES.catalogNew }
                          : undefined
                      }
                    >
                      {H.catalogPackagesEmpty}
                    </EmptyState>
                  ) : page.status === 'arquivados' ? (
                    <EmptyState
                      title="Nenhum serviço arquivado"
                      action={{
                        label: 'Ver ativos',
                        href: COMMERCIAL_ROUTES.hub({ aba: 'catalogo' }),
                      }}
                    >
                      {H.catalogArchivedEmpty}
                    </EmptyState>
                  ) : (
                    <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
                      <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                        O catálogo está vazio
                      </p>
                      <p className="max-w-sm text-sm text-slate-500 dark:text-slate-400">
                        {COMMERCIAL_MESSAGES.catalog.empty}
                      </p>
                      {data.list.canManage && <CatalogActions withSuggested />}
                    </div>
                  )}
                </Card>
              ) : (
                <>
                  {data.list.canManage && page.status === '' && page.q === null && (
                    <div className="mb-4">
                      <CatalogActions withSuggested />
                    </div>
                  )}
                  <ul className="flex flex-col gap-2" data-testid="hub-catalog">
                    {data.list.rows.map((row) => (
                      <li key={row.ulid} className="min-w-0">
                        <CatalogRow item={row} />
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}

          <Pagination
            page={data.list.page}
            totalPages={data.list.totalPages}
            basePath={COMMERCIAL_ROUTES.hub()}
            searchParams={keep}
            perPage={HUB_PAGE_SIZE}
            totalItems={data.list.total}
            className="mt-4"
          />
        </PageFeedbackProvider>
      </div>
    </>
  );
}
