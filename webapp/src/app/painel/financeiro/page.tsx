import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { FinanceFrame } from '@/components/finance/finance-frame';
import { FinanceSection, Money, SummaryCard } from '@/components/finance/finance-ui';
import { ReceivableList } from '@/components/finance/receivable-list';
import { LinkButton } from '@/components/ui/button';
import { Card } from '@/components/ui/display';
import { getDb } from '@/server/db/client';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { ensureFinanceDefaultsIfMissing } from '@/server/modules/finance/defaults';
import { assertFinanceArea, financeNotice } from '@/server/modules/finance/pages';
import { getFinanceSummary } from '@/server/modules/finance/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import {
  clientsCountText,
  entriesCountText,
  FINANCE_SCREEN_TEXT as T,
  weekCardLabel,
} from '@/shared/finance-screens';
import { FINANCE_EMPTY_STATES, FINANCE_ROUTES, FINANCE_UNAVAILABLE } from '@/shared/finance-view';
import { formatBrl } from '@/shared/rules/money';

type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    async () => assertFinanceArea(ctx),
    () => 'Financeiro · Resumo',
  );
}

/**
 * `/painel/financeiro` (ESPEC-FASES-2-4, H.2.2-A e H.7): o Resumo de owner e admin — "A receber até
 * domingo", "Vencidos" (REC RED com texto), "Saldo hoje (empresa)" ("indisponível" + **Informar
 * saldos das contas** sem saldo inicial) e "Sem nota", com as listas do que vence até domingo e dos
 * vencidos. Quem lança e ainda não tem as categorias-modelo as recebe aqui
 * (`ensureFinanceDefaultsIfMissing`, como nos formulários e nas configurações); a primeira abertura
 * mostra "Seu financeiro começa aqui." O gestor (só `finance.receivables`) vai para A receber; o
 * criador → 403.
 */
export default async function FinanceSummaryPage({ searchParams }: { searchParams: Query }) {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  const access = await withPageErrors(async () => assertFinanceArea(ctx));
  if (!access.canViewAll) {
    redirect(FINANCE_ROUTES.receivables());
  }
  const summary = await withPageErrors(() => getFinanceSummary(ctx));
  if (access.canManage) {
    await ensureFinanceDefaultsIfMissing(getDb());
  }
  const notice = await financeNotice(ctx, query);
  const actions = access.canManage ? (
    <div className="flex flex-wrap gap-2">
      <LinkButton href={FINANCE_ROUTES.newEntry('receivable')} prefetch={false}>
        {T.newReceivable}
      </LinkButton>
      <LinkButton href={FINANCE_ROUTES.newEntry('payable')} prefetch={false} variant="secondary">
        {T.newPayable}
      </LinkButton>
    </div>
  ) : undefined;

  return (
    <FinanceFrame tabs={access.tabs} current="resumo" actions={actions} notice={notice}>
      {summary.firstRun && (
        <Card className="p-5" data-testid="finance-first-run">
          <h2 className="text-lg font-semibold tracking-tight">
            {FINANCE_EMPTY_STATES.firstRunTitle}
          </h2>
          <p className="mt-1 max-w-prose text-sm text-slate-700 dark:text-slate-200">
            {FINANCE_EMPTY_STATES.firstRunBody}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <LinkButton href={`${FINANCE_ROUTES.settings}#contas`} prefetch={false}>
              {T.registerAccount}
            </LinkButton>
            <LinkButton
              href={`${FINANCE_ROUTES.settings}#pix`}
              prefetch={false}
              variant="secondary"
            >
              {T.configurePix}
            </LinkButton>
          </div>
        </Card>
      )}

      <div
        className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-4"
        data-testid="finance-summary-cards"
      >
        <SummaryCard
          label={weekCardLabel(summary.weekEnd)}
          value={formatBrl(summary.dueThisWeek.amountCents)}
          detail={entriesCountText(summary.dueThisWeek.count)}
          testId="card-week"
        />
        <SummaryCard
          label={T.overdueCard}
          value={formatBrl(summary.overdue.amountCents)}
          detail={clientsCountText(summary.overdue.clientCount)}
          tone={summary.overdue.amountCents > 0 ? 'rec' : 'default'}
          testId="card-overdue"
        />
        <SummaryCard
          label={T.companyBalanceCard}
          value={
            summary.companyBalanceCents === null
              ? FINANCE_UNAVAILABLE
              : formatBrl(summary.companyBalanceCents)
          }
          tone={
            summary.companyBalanceCents === null
              ? 'muted'
              : summary.companyBalanceCents < 0
                ? 'rec'
                : 'default'
          }
          action={
            summary.companyBalanceCents === null ? (
              <LinkButton
                href={`${FINANCE_ROUTES.settings}#contas`}
                prefetch={false}
                variant="secondary"
                className="min-h-11 px-3 text-sm"
              >
                {T.informBalances}
              </LinkButton>
            ) : undefined
          }
          testId="card-balance"
        />
        <SummaryCard
          label={T.withoutInvoiceCard}
          value={String(summary.withoutInvoiceCount)}
          action={
            summary.withoutInvoiceCount > 0 ? (
              <LinkButton
                href={FINANCE_ROUTES.invoices}
                prefetch={false}
                variant="ghost"
                className="min-h-11 px-3 text-sm"
              >
                {T.goToInvoices}
              </LinkButton>
            ) : undefined
          }
          testId="card-without-invoice"
        />
      </div>

      <FinanceSection id="vence-domingo" title={T.dueThisWeekList} testId="summary-week-list">
        {summary.dueThisWeekRows.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">{T.noneDueThisWeek}</p>
        ) : (
          <ReceivableList
            rows={summary.dueThisWeekRows}
            testId="summary-week-rows"
            canEditContact
          />
        )}
      </FinanceSection>
      <FinanceSection
        id="vencidos"
        title={T.overdueList}
        subtitle={
          summary.overdue.amountCents > 0 ? (
            <Money
              cents={summary.overdue.amountCents}
              className="font-semibold text-brand-700 dark:text-brand-300"
            />
          ) : undefined
        }
        testId="summary-overdue-list"
        actions={
          <LinkButton
            href={FINANCE_ROUTES.receivables({ filtro: 'vencidos' })}
            prefetch={false}
            variant="ghost"
            className="min-h-11 px-3 text-sm"
          >
            {T.seeAllReceivables}
          </LinkButton>
        }
      >
        {summary.overdueRows.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">{T.noneOverdue}</p>
        ) : (
          <ReceivableList rows={summary.overdueRows} testId="summary-overdue-rows" canEditContact />
        )}
      </FinanceSection>
    </FinanceFrame>
  );
}
