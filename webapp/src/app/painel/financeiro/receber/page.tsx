import type { Metadata } from 'next';
import { definirVencimento } from '@/app/_actions/finance';
import { SetDueDateDialog } from '@/components/finance/finance-forms';
import { FinanceFrame } from '@/components/finance/finance-frame';
import { FinanceSection, Money } from '@/components/finance/finance-ui';
import { FinanceListFilters } from '@/components/finance/list-filters';
import { ReceivableList } from '@/components/finance/receivable-list';
import { LinkButton } from '@/components/ui/button';
import { Card, EmptyState } from '@/components/ui/display';
import { Pagination } from '@/components/ui/pagination';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { assertFinanceArea, financeNotice } from '@/server/modules/finance/pages';
import { listPendingQuoteInstallments, listReceivables } from '@/server/modules/finance/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { FINANCE_SCREEN_ROUTES, FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import { FINANCE_EMPTY_STATES, FINANCE_PAGE_SIZE, FINANCE_ROUTES } from '@/shared/finance-view';

type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    async () => assertFinanceArea(ctx),
    () => 'Financeiro · A receber',
  );
}

/**
 * `/painel/financeiro/receber` (ESPEC-FASES-2-4, H.7): A receber com os filtros de vencimento,
 * cliente e situação (abre em "Em aberto"), o total do recorte, as linhas com **Cobrar** e
 * **Registrar recebimento**, e o bloco "Parcelas aguardando data" (parcelas "na entrega" dos
 * orçamentos aceitos, com **Definir vencimento**). O gestor vê só os clientes vinculados e só
 * cobra; o criador → 403.
 */
export default async function ReceivablesPage({ searchParams }: { searchParams: Query }) {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  const access = await withPageErrors(async () => assertFinanceArea(ctx));
  const [list, pending] = await withPageErrors(() =>
    Promise.all([listReceivables(ctx, query), listPendingQuoteInstallments(ctx)]),
  );
  const notice = await financeNotice(ctx, query);
  const keep: Record<string, string> = {};
  if (list.filter !== 'todos') keep.filtro = list.filter;
  if (list.status !== 'abertos') keep.situacao = list.status;
  if (list.clientUlid !== null) keep.cliente = list.clientUlid;
  const actions = list.canCreate ? (
    <div className="flex flex-wrap gap-2">
      <LinkButton href={FINANCE_ROUTES.newEntry('receivable', list.clientUlid)} prefetch={false}>
        {T.newReceivable}
      </LinkButton>
      <LinkButton
        href={FINANCE_SCREEN_ROUTES.feeNew(list.clientUlid)}
        prefetch={false}
        variant="secondary"
      >
        {T.newFee}
      </LinkButton>
    </div>
  ) : undefined;

  return (
    <FinanceFrame
      tabs={access.tabs}
      current="receber"
      title={access.canViewAll ? T.title : 'A receber'}
      actions={actions}
      notice={notice}
    >
      <FinanceListFilters
        base="/painel/financeiro/receber"
        filter={list.filter}
        status={list.status}
        clientUlid={list.clientUlid}
        clients={list.clients}
        hrefFor={({ filtro, cliente }) => FINANCE_SCREEN_ROUTES.receivables({ filtro, cliente })}
      />
      {list.total > 0 && (
        <p className="text-sm text-slate-700 dark:text-slate-200" data-testid="receivables-totals">
          {T.totalsOf(list.totals.balanceCents, list.totals.count)}
        </p>
      )}
      {list.rows.length === 0 ? (
        <Card data-testid="receivables-empty">
          {list.unfilteredTotal > 0 ? (
            <EmptyState
              title={T.filteredEmptyTitle}
              action={{ label: T.clearFilters, href: FINANCE_ROUTES.receivables() }}
            >
              {T.filteredEmpty}
            </EmptyState>
          ) : (
            <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                {T.receivablesEmptyTitle}
              </p>
              <p className="max-w-sm text-sm text-slate-600 dark:text-slate-300">
                {FINANCE_EMPTY_STATES.receivables}
              </p>
              {list.canCreate && (
                <div className="flex flex-wrap justify-center gap-2">
                  <LinkButton href={FINANCE_SCREEN_ROUTES.feeNew()} prefetch={false}>
                    {T.newFee}
                  </LinkButton>
                  <LinkButton
                    href={FINANCE_ROUTES.newEntry('receivable')}
                    prefetch={false}
                    variant="secondary"
                  >
                    {T.newReceivable}
                  </LinkButton>
                </div>
              )}
            </div>
          )}
        </Card>
      ) : (
        <ReceivableList rows={list.rows} testId="receivables-list" canEditContact />
      )}
      <Pagination
        page={list.page}
        totalPages={list.totalPages}
        basePath="/painel/financeiro/receber"
        searchParams={keep}
        perPage={FINANCE_PAGE_SIZE}
        totalItems={list.total}
      />

      <FinanceSection
        id="parcelas-aguardando"
        title={T.pendingTitle}
        subtitle={T.pendingHelp}
        testId="pending-installments"
      >
        {pending.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {FINANCE_EMPTY_STATES.pendingInstallments}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {pending.map((row) => (
              <li
                key={row.installmentUlid}
                className="flex min-w-0 flex-col gap-2 rounded-lg border border-slate-200 px-4 py-3 sm:flex-row sm:items-center sm:justify-between dark:border-slate-700"
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="block text-sm font-medium">{row.clientName}</span>
                  <span className="block text-sm text-slate-700 dark:text-slate-200">
                    {row.label}
                    {row.milestoneLabel !== null ? ` · ${row.milestoneLabel}` : ''} ·{' '}
                    <span className="font-mono">Orçamento {row.quoteNumberLabel}</span>
                  </span>
                  <Money cents={row.amountCents} className="text-sm font-semibold" />
                </span>
                {row.canSetDueDate ? (
                  <SetDueDateDialog
                    action={definirVencimento.bind(null, row.installmentUlid)}
                    label={`${row.clientName} · ${row.label}`}
                    today={list.today}
                  />
                ) : (
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    {T.pendingOnlyManagers}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </FinanceSection>
    </FinanceFrame>
  );
}
