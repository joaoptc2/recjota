import type { Metadata } from 'next';
import NextLink from 'next/link';
import { FinanceFrame } from '@/components/finance/finance-frame';
import { FinanceSection, Money } from '@/components/finance/finance-ui';
import { cn } from '@/components/ui/cn';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { marginByClient } from '@/server/modules/finance/cashflow';
import { assertWholeFinance } from '@/server/modules/finance/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { FINANCE_SCREEN_ROUTES, FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import {
  FINANCE_EMPTY_STATES,
  FINANCE_UNAVAILABLE,
  formatCalendarDate,
  marginPercentText,
} from '@/shared/finance-view';
import { MARGIN_PERIOD_LABELS, MARGIN_PERIODS } from '@/shared/rules/finance-cashflow';

type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    async () => assertWholeFinance(ctx),
    () => 'Financeiro · Margem',
  );
}

/**
 * `/painel/financeiro/margem` (ESPEC-FASES-2-4, H.5 e E8): margem por cliente no mês, no trimestre
 * ou em 12 meses (regime de caixa). Sem despesa ligada ao cliente: "indisponível" e a dica "Ligue
 * as despesas…", nunca 100%. Só owner e admin; o gestor → 403.
 */
export default async function MarginPage({ searchParams }: { searchParams: Query }) {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  const access = await withPageErrors(async () => assertWholeFinance(ctx));
  const view = await withPageErrors(() => marginByClient(ctx, { period: query.periodo }));
  return (
    <FinanceFrame tabs={access.tabs} current="margem" subtitle={T.marginTitle}>
      <nav aria-label={T.marginPeriodField} className="-mx-4 min-w-0 sm:mx-0">
        <ul className="flex gap-2 overflow-x-auto px-4 pb-1 sm:px-0">
          {MARGIN_PERIODS.map((period) => (
            <li key={period} className="shrink-0">
              <NextLink
                href={FINANCE_SCREEN_ROUTES.margin(period)}
                prefetch={false}
                aria-current={period === view.period ? 'page' : undefined}
                className={cn(
                  'inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600',
                  period === view.period
                    ? 'border-slate-950 bg-slate-950 text-slate-50 dark:border-slate-50 dark:bg-slate-50 dark:text-slate-950'
                    : 'border-slate-300 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200',
                )}
              >
                {MARGIN_PERIOD_LABELS[period]}
              </NextLink>
            </li>
          ))}
        </ul>
      </nav>
      <FinanceSection
        id="margem"
        title={`${view.periodLabel} · ${formatCalendarDate(view.from)} a ${formatCalendarDate(view.to)}`}
        testId="margin-list"
      >
        {!view.hasReceipts ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {FINANCE_EMPTY_STATES.marginEmpty}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {view.rows.map((row) => (
              <li
                key={row.clientUlid}
                className="min-w-0 rounded-lg border border-slate-200 px-4 py-3 dark:border-slate-700"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm font-medium [overflow-wrap:anywhere]">
                    {row.clientName}
                  </span>
                  <span
                    className={cn(
                      'text-sm font-semibold tabular-nums',
                      row.marginCents !== null &&
                        row.marginCents < 0 &&
                        'text-brand-700 dark:text-brand-300',
                    )}
                  >
                    {T.marginValue}:{' '}
                    {row.marginCents === null ? (
                      FINANCE_UNAVAILABLE
                    ) : (
                      <Money cents={row.marginCents} />
                    )}
                    {row.marginBps !== null ? ` (${marginPercentText(row.marginBps)})` : ''}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-600 tabular-nums dark:text-slate-300">
                  {T.marginReceived} <Money cents={row.receivedCents} /> · {T.refunds}{' '}
                  <Money cents={row.refundCents} /> · {T.marginExpenses}{' '}
                  <Money cents={row.expenseCents} />
                </p>
                {row.hint !== null && (
                  <p className="mt-1 text-xs text-slate-700 dark:text-slate-200">{row.hint}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </FinanceSection>
    </FinanceFrame>
  );
}
