import type { Metadata } from 'next';
import { FinanceFrame } from '@/components/finance/finance-frame';
import { PayableItem } from '@/components/finance/finance-ui';
import { FinanceListFilters } from '@/components/finance/list-filters';
import { LinkButton } from '@/components/ui/button';
import { Card, EmptyState } from '@/components/ui/display';
import { Pagination } from '@/components/ui/pagination';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { assertWholeFinance, financeNotice } from '@/server/modules/finance/pages';
import { listPayables } from '@/server/modules/finance/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { FINANCE_SCREEN_ROUTES, FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import { FINANCE_EMPTY_STATES, FINANCE_PAGE_SIZE, FINANCE_ROUTES } from '@/shared/finance-view';

type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    async () => assertWholeFinance(ctx),
    () => 'Financeiro · A pagar',
  );
}

/**
 * `/painel/financeiro/pagar` (ESPEC-FASES-2-4, H.7): o que a agência deve, com os filtros de
 * vencimento e situação. Só owner e admin (`finance.view`); o gestor → 403.
 */
export default async function PayablesPage({ searchParams }: { searchParams: Query }) {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  const access = await withPageErrors(async () => assertWholeFinance(ctx));
  const list = await withPageErrors(() => listPayables(ctx, query));
  const notice = await financeNotice(ctx, query);
  const keep: Record<string, string> = {};
  if (list.filter !== 'todos') keep.filtro = list.filter;
  if (list.status !== 'abertos') keep.situacao = list.status;
  const actions = list.canCreate ? (
    <LinkButton href={FINANCE_ROUTES.newEntry('payable')} prefetch={false}>
      {T.newPayable}
    </LinkButton>
  ) : undefined;
  return (
    <FinanceFrame tabs={access.tabs} current="pagar" actions={actions} notice={notice}>
      <FinanceListFilters
        base="/painel/financeiro/pagar"
        filter={list.filter}
        status={list.status}
        clientUlid={null}
        hrefFor={({ filtro }) => FINANCE_SCREEN_ROUTES.payables({ filtro })}
      />
      {list.total > 0 && (
        <p className="text-sm text-slate-700 dark:text-slate-200">
          {T.totalsOf(list.totals.balanceCents, list.totals.count)}
        </p>
      )}
      {list.rows.length === 0 ? (
        <Card data-testid="payables-empty">
          {list.unfilteredTotal > 0 ? (
            <EmptyState
              title={T.filteredEmptyTitle}
              action={{ label: T.clearFilters, href: FINANCE_ROUTES.payables() }}
            >
              {T.filteredEmpty}
            </EmptyState>
          ) : (
            <EmptyState
              title={T.payablesEmptyTitle}
              action={
                list.canCreate
                  ? { label: T.newPayable, href: FINANCE_ROUTES.newEntry('payable') }
                  : undefined
              }
            >
              {FINANCE_EMPTY_STATES.payables}
            </EmptyState>
          )}
        </Card>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="payables-list">
          {list.rows.map((row) => (
            <li key={row.ulid} className="min-w-0">
              <PayableItem row={row} href={FINANCE_ROUTES.entry(row.ulid)} />
            </li>
          ))}
        </ul>
      )}
      <Pagination
        page={list.page}
        totalPages={list.totalPages}
        basePath="/painel/financeiro/pagar"
        searchParams={keep}
        perPage={FINANCE_PAGE_SIZE}
        totalItems={list.total}
      />
    </FinanceFrame>
  );
}
