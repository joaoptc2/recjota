import type { Metadata } from 'next';
import { aplicarReajuste, encerrarFee, pausarFee, retomarFee } from '@/app/_actions/finance';
import { ActionButton, PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { AdjustFeeDialog, EndFeeDialog } from '@/components/finance/finance-forms';
import { DetailList, FinanceSection, Money } from '@/components/finance/finance-ui';
import { ReceivableList } from '@/components/finance/receivable-list';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Badge } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { assertWholeFinance, financeNotice } from '@/server/modules/finance/pages';
import { getRecurrenceDetail } from '@/server/modules/finance/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import { adjustmentBannerText, competenceLabel, FINANCE_ROUTES } from '@/shared/finance-view';
import { agencyToday } from '@/shared/rules/agency-time';
import { monthOf } from '@/shared/rules/finance';

type Params = Promise<{ ulid: string }>;
type Query = Promise<Record<string, string | string[] | undefined>>;

async function load(ulid: string) {
  const ctx = await requireAgencyContext();
  assertWholeFinance(ctx);
  return getRecurrenceDetail(ctx, ulid);
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { ulid } = await params;
  return titleOrHttpInterrupt(
    () => load(ulid),
    (fee) => `Fee · ${fee.row.clientName}`,
  );
}

/**
 * `/painel/financeiro/fees/[ulid]` (ESPEC-FASES-2-4, H.2.2-B): o fee com os valores (histórico do
 * reajuste), as parcelas geradas, a faixa "Reajuste em mar/2027" com **Aplicar reajuste**, e
 * **Pausar**, **Retomar** e **Encerrar fee**. Só owner e admin.
 */
export default async function FeePage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Query;
}) {
  const ctx = await requireAgencyContext();
  const { ulid } = await params;
  const query = await searchParams;
  const fee = await withPageErrors(() => load(ulid));
  const notice = await financeNotice(ctx, query);
  const today = agencyToday(new Date());
  const thisMonth = monthOf(today);
  return (
    <>
      <BackLink href={FINANCE_ROUTES.fees}>Voltar para Fee mensal</BackLink>
      <PageHeader
        className="mt-2"
        titleOnMobile
        title={`${fee.row.clientName} · ${fee.row.description}`}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge>{fee.row.statusLabel}</Badge>
            <span>{fee.row.dueDayLabel}</span>
          </span>
        }
      />
      <PageFeedbackProvider initial={notice} consumeUrlNotice>
        <div className="mt-4 flex min-w-0 flex-col gap-4">
          {fee.nextAdjustment !== null && (
            <div
              className="card flex flex-col gap-2 border-l-4 border-l-brand-600 p-4 sm:flex-row sm:items-center sm:justify-between"
              data-testid="fee-adjust-banner"
            >
              <p className="text-sm font-medium">{adjustmentBannerText(fee.nextAdjustment)}</p>
              {fee.canManage && (
                <AdjustFeeDialog
                  action={aplicarReajuste.bind(null, fee.row.ulid)}
                  lockVersion={fee.lockVersion}
                  currentCents={fee.row.currentAmountCents}
                  defaultFrom={fee.nextAdjustment.slice(0, 7)}
                />
              )}
            </div>
          )}
          <FinanceSection id="fee-dados" title="Fee" testId="fee-detail">
            <DetailList
              items={[
                { label: T.feeAmountField, value: <Money cents={fee.row.currentAmountCents} /> },
                { label: T.feeStartsField, value: competenceLabel(fee.startsOn) },
                fee.endsOn !== null && { label: 'Último mês', value: competenceLabel(fee.endsOn) },
                fee.row.nextCompetenceLabel !== null && {
                  label: 'Próximo mês a gerar',
                  value: fee.row.nextCompetenceLabel,
                },
                { label: T.feeMonthsAheadField, value: String(fee.monthsAhead) },
              ]}
            />
            {fee.canManage && fee.row.status !== 'ended' && (
              <div className="mt-4 flex flex-wrap gap-2">
                {fee.nextAdjustment === null && (
                  <AdjustFeeDialog
                    action={aplicarReajuste.bind(null, fee.row.ulid)}
                    lockVersion={fee.lockVersion}
                    currentCents={fee.row.currentAmountCents}
                    defaultFrom={thisMonth.slice(0, 7)}
                  />
                )}
                {fee.row.status === 'active' ? (
                  <ActionButton
                    action={pausarFee.bind(null, fee.row.ulid, fee.lockVersion)}
                    className="min-h-11 px-3 text-sm"
                  >
                    {T.pause}
                  </ActionButton>
                ) : (
                  <ActionButton
                    action={retomarFee.bind(null, fee.row.ulid, fee.lockVersion)}
                    className="min-h-11 px-3 text-sm"
                  >
                    {T.resume}
                  </ActionButton>
                )}
                <EndFeeDialog
                  action={encerrarFee.bind(null, fee.row.ulid)}
                  lockVersion={fee.lockVersion}
                  defaultMonth={(fee.endsOn ?? thisMonth).slice(0, 7)}
                  defaultMonthLabel={competenceLabel(fee.endsOn ?? thisMonth)}
                />
              </div>
            )}
            {!fee.canManage && (
              <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">{T.feeReadOnly}</p>
            )}
          </FinanceSection>
          <FinanceSection id="fee-valores" title={T.feeAmounts} testId="fee-amounts">
            <ul className="flex flex-col gap-1 text-sm">
              {fee.amounts.map((amount) => (
                <li key={amount.validFrom} className="[overflow-wrap:anywhere]">
                  <Money cents={amount.amountCents} className="font-medium" /> ·{' '}
                  {amount.validFromLabel}
                  {amount.reason !== null ? ` · ${amount.reason}` : ''}
                </li>
              ))}
            </ul>
          </FinanceSection>
          <FinanceSection id="fee-parcelas" title={T.feeEntries} testId="fee-entries">
            {fee.entries.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">{T.feeNoEntries}</p>
            ) : (
              <ReceivableList rows={fee.entries} testId="fee-entry-rows" canEditContact />
            )}
          </FinanceSection>
        </div>
      </PageFeedbackProvider>
    </>
  );
}
