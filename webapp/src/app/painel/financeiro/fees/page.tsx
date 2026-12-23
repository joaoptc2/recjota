import type { Metadata } from 'next';
import NextLink from 'next/link';
import { FinanceFrame } from '@/components/finance/finance-frame';
import { Money } from '@/components/finance/finance-ui';
import { LinkButton } from '@/components/ui/button';
import { Badge, Card, EmptyState } from '@/components/ui/display';
import { Pagination } from '@/components/ui/pagination';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { assertWholeFinance, financeNotice } from '@/server/modules/finance/pages';
import { listRecurrences, RECURRENCES_PAGE_SIZE } from '@/server/modules/finance/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { FINANCE_SCREEN_ROUTES, FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import { FINANCE_ROUTES } from '@/shared/finance-view';

type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    async () => assertWholeFinance(ctx),
    () => 'Financeiro · Fee mensal',
  );
}

/**
 * `/painel/financeiro/fees` (ESPEC-FASES-2-4, H.2.2-B e H.7): os fees ativos, pausados e
 * encerrados, por cliente, com o valor vigente, o dia do vencimento, o próximo mês e o reajuste.
 * Só owner e admin; o gestor vê os fees do cliente na página dele (só leitura) e aqui → 403.
 */
export default async function FeesPage({ searchParams }: { searchParams: Query }) {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  const access = await withPageErrors(async () => assertWholeFinance(ctx));
  const list = await withPageErrors(() => listRecurrences(ctx, query));
  const notice = await financeNotice(ctx, query);
  return (
    <FinanceFrame
      tabs={access.tabs}
      current="fees"
      notice={notice}
      actions={
        access.canManage ? (
          <LinkButton href={FINANCE_SCREEN_ROUTES.feeNew()} prefetch={false}>
            {T.newFee}
          </LinkButton>
        ) : undefined
      }
    >
      {list.rows.length === 0 ? (
        <Card data-testid="fees-empty">
          <EmptyState
            title={T.feesTitle}
            action={
              access.canManage
                ? { label: T.newFee, href: FINANCE_SCREEN_ROUTES.feeNew() }
                : undefined
            }
          >
            {T.feesEmpty}
          </EmptyState>
        </Card>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="fees-list">
          {list.rows.map((row) => (
            <li key={row.ulid} className="min-w-0">
              <NextLink
                href={FINANCE_ROUTES.fee(row.ulid)}
                prefetch={false}
                className="flex min-w-0 flex-col gap-1 rounded-lg border border-slate-200 bg-white px-4 py-3 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
              >
                <span className="flex flex-wrap items-start justify-between gap-2">
                  <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
                    {row.clientName} · {row.description}
                  </span>
                  <Badge>{row.statusLabel}</Badge>
                </span>
                <span className="text-sm text-slate-700 dark:text-slate-200">
                  <Money cents={row.currentAmountCents} /> · {row.dueDayLabel}
                </span>
                <span className="text-xs text-slate-600 dark:text-slate-300">
                  {row.nextCompetenceLabel !== null
                    ? `Próximo mês: ${row.nextCompetenceLabel}`
                    : 'Encerrado'}
                  {row.adjustmentLabel !== null ? ` · ${row.adjustmentLabel}` : ''}
                </span>
              </NextLink>
            </li>
          ))}
        </ul>
      )}
      <Pagination
        page={list.page}
        totalPages={list.totalPages}
        basePath={FINANCE_ROUTES.fees}
        perPage={RECURRENCES_PAGE_SIZE}
        totalItems={list.total}
      />
    </FinanceFrame>
  );
}
