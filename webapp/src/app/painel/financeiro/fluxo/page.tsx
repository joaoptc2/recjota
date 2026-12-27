import type { Metadata } from 'next';
import { FinanceFrame } from '@/components/finance/finance-frame';
import { FinanceSection, Money } from '@/components/finance/finance-ui';
import { ProjectionView } from '@/components/finance/projection-view';
import { buttonClasses, LinkButton } from '@/components/ui/button';
import { Alert } from '@/components/ui/display';
import { Checkbox, Input, Select } from '@/components/ui/form';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { getCashflow } from '@/server/modules/finance/cashflow';
import { assertWholeFinance } from '@/server/modules/finance/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import {
  cashflowTaxUnavailable,
  FINANCE_SCREEN_TEXT as T,
  taxProvisionLabel,
} from '@/shared/finance-screens';
import { competenceLabel, FINANCE_EMPTY_STATES, FINANCE_ROUTES } from '@/shared/finance-view';
import { taxNameTitle } from '@/shared/rules/finance';
import { PROJECTION_HORIZONS } from '@/shared/rules/finance-cashflow';

type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    async () => assertWholeFinance(ctx),
    () => 'Financeiro · Fluxo',
  );
}

/**
 * `/painel/financeiro/fluxo` (ESPEC-FASES-2-4, H.5 e E7): realizado por mês (regime de caixa), o
 * aviso das retiradas acima do resultado, a projeção de 30/60/90 dias por semana com a provisão do
 * imposto no dia do DAS e a simulação "e se {cliente} atrasar N dias" (nada é gravado). Sem saldo
 * inicial de alguma conta, o próximo passo. Só owner e admin; o gestor → 403.
 *
 * Imposto pelo regime (ESPEC-FASE-5, D-D7 e D-D8): no Simples Nacional a provisão se chama "DAS";
 * sem alíquota informada, a tela diz que a provisão está indisponível e que o saldo projetado não a
 * desconta, com o próximo passo ("Informar a alíquota" para o owner; pedir ao proprietário, para o
 * admin). Nenhum imposto inventado.
 */
export default async function CashflowPage({ searchParams }: { searchParams: Query }) {
  const ctx = await requireAgencyContext();
  const query = await searchParams;
  const access = await withPageErrors(async () => assertWholeFinance(ctx));
  const view = await withPageErrors(() => getCashflow(ctx, query));
  const taxLabel = taxNameTitle(view.taxRegime);
  return (
    <FinanceFrame tabs={access.tabs} current="fluxo" subtitle={T.cashflowTitle}>
      <FinanceSection
        id="realizado"
        title={T.realizedTitle}
        subtitle={T.realizedHelp}
        testId="cashflow-realized"
      >
        {view.drawsWarning !== null && (
          <Alert type="info" className="mb-3">
            {view.drawsWarning}
          </Alert>
        )}
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {view.realized.map((month) => (
            <li
              key={month.month}
              className="min-w-0 rounded-lg border border-slate-200 px-4 py-3 dark:border-slate-700"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-sm font-medium">{month.label}</span>
                <span
                  className={
                    month.resultCents < 0
                      ? 'text-sm font-semibold text-brand-700 dark:text-brand-300'
                      : 'text-sm font-semibold'
                  }
                >
                  {T.result}: <Money cents={month.resultCents} />
                </span>
              </div>
              <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                <dt>{T.income}</dt>
                <dd className="text-right">
                  <Money cents={month.incomeCents} />
                </dd>
                <dt>{T.refunds}</dt>
                <dd className="text-right">
                  <Money cents={month.refundCents} />
                </dd>
                <dt>{T.expenses}</dt>
                <dd className="text-right">
                  <Money cents={month.expenseCents} />
                </dd>
                <dt>{T.taxes}</dt>
                <dd className="text-right">
                  <Money cents={month.taxCents} />
                </dd>
                <dt>{T.draws}</dt>
                <dd className="text-right">
                  <Money cents={month.drawCents} />
                </dd>
                <dt>{T.contributions}</dt>
                <dd className="text-right">
                  <Money cents={month.contributionCents} />
                </dd>
              </dl>
            </li>
          ))}
        </ul>
      </FinanceSection>

      <FinanceSection id="projecao" title={T.projectionTitle} testId="cashflow-projection">
        <form
          method="get"
          className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
          noValidate
        >
          <div className="min-w-0 sm:w-40">
            <label htmlFor="fluxo-horizonte" className="label">
              {T.horizonField}
            </label>
            <Select
              id="fluxo-horizonte"
              name="horizonte"
              defaultValue={String(view.horizon)}
              className="w-full"
            >
              {PROJECTION_HORIZONS.map((days) => (
                <option key={days} value={String(days)}>
                  {days} dias
                </option>
              ))}
            </Select>
          </div>
          <Checkbox
            id="fluxo-vencidos"
            name="vencidos"
            value="1"
            defaultChecked={view.countOverdue}
            label={T.countOverdueField}
            className="min-h-11"
          />
          <button type="submit" className={buttonClasses('secondary', { className: 'min-h-11' })}>
            {T.filter}
          </button>
        </form>
        {view.projection === null || view.startBalanceCents === null ? (
          <div className="flex flex-col items-start gap-3" data-testid="cashflow-no-balance">
            <p className="text-sm text-slate-700 dark:text-slate-200">
              {FINANCE_EMPTY_STATES.cashflowNoBalance}
            </p>
            <LinkButton
              href={`${FINANCE_ROUTES.settings}#contas`}
              prefetch={false}
              variant="secondary"
              className="min-h-11"
            >
              {T.informBalances}
            </LinkButton>
          </div>
        ) : (
          <>
            {!view.taxConfigured && (
              <div
                className="mb-4 flex flex-col items-start gap-3"
                data-testid="cashflow-tax-unavailable"
              >
                <p className="text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200">
                  {cashflowTaxUnavailable(view.taxRegime)}
                </p>
                {access.canManageSettings ? (
                  <LinkButton
                    href={`${FINANCE_ROUTES.settings}#imposto`}
                    prefetch={false}
                    variant="secondary"
                    className="min-h-11"
                  >
                    {T.informTaxRate}
                  </LinkButton>
                ) : (
                  <p className="text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                    {T.taxAskOwner}
                  </p>
                )}
              </div>
            )}
            <ProjectionView
              projection={view.projection}
              testId="projection-weeks"
              taxLabel={taxLabel}
            />
            {view.projection.provisions.length > 0 && (
              <ul
                className="mt-3 flex flex-col gap-1 text-xs text-slate-600 dark:text-slate-300"
                data-testid="cashflow-tax-provisions"
              >
                {view.projection.provisions.map((provision) => (
                  <li key={provision.incomeMonth} className="[overflow-wrap:anywhere]">
                    {taxProvisionLabel(
                      view.taxRegime,
                      competenceLabel(provision.incomeMonth),
                      provision.dueOn,
                    )}
                    : <Money cents={provision.taxCents} />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </FinanceSection>

      <FinanceSection
        id="simulacao"
        title={T.simulationTitle}
        subtitle={T.simulationNote}
        testId="cashflow-simulation"
      >
        {view.simulationClients.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">{T.simulationNoClients}</p>
        ) : (
          <form
            method="get"
            className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
            noValidate
          >
            <input type="hidden" name="horizonte" value={String(view.horizon)} />
            {view.countOverdue && <input type="hidden" name="vencidos" value="1" />}
            <div className="min-w-0 sm:w-64">
              <label htmlFor="sim-cliente" className="label">
                {T.simulationClient}
              </label>
              <Select
                id="sim-cliente"
                name="cliente"
                defaultValue={view.simulation?.clientUlid ?? ''}
                className="w-full"
              >
                {view.simulationClients.map((client) => (
                  <option key={client.ulid} value={client.ulid}>
                    {client.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="min-w-0 sm:w-40">
              <label htmlFor="sim-atraso" className="label">
                {T.simulationDays}
              </label>
              <Input
                id="sim-atraso"
                name="atraso"
                type="number"
                inputMode="numeric"
                min={0}
                max={90}
                defaultValue={String(view.simulation?.days ?? 15)}
                className="w-full"
              />
            </div>
            <button type="submit" className={buttonClasses('secondary', { className: 'min-h-11' })}>
              {T.simulate}
            </button>
          </form>
        )}
        {view.simulation !== null && view.simulation.projection !== null && (
          <div className="mt-4">
            <p className="mb-2 text-sm font-medium">
              E se {view.simulation.clientName} atrasar {view.simulation.days} dias:
            </p>
            <ProjectionView
              projection={view.simulation.projection}
              testId="simulation-weeks"
              taxLabel={taxLabel}
            />
          </div>
        )}
      </FinanceSection>
    </FinanceFrame>
  );
}
