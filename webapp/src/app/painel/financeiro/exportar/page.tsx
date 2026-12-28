import type { Metadata } from 'next';
import { FinanceFrame } from '@/components/finance/finance-frame';
import { FinanceSection } from '@/components/finance/finance-ui';
import { buttonClasses } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { assertWholeFinance } from '@/server/modules/finance/pages';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import { agencyToday } from '@/shared/rules/agency-time';
import { monthOf } from '@/shared/rules/finance';

export async function generateMetadata(): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  return titleOrHttpInterrupt(
    async () => assertWholeFinance(ctx),
    () => 'Financeiro · Exportar',
  );
}

/**
 * `/painel/financeiro/exportar` (ESPEC-FASES-2-4, E10 e H.7): o CSV para o contador por um
 * formulário GET para `/api/financeiro/exportar` (download nativo; período inválido volta com a
 * página 422 própria e **Voltar para Exportar**). Só owner e admin; o gestor → 403.
 */
export default async function ExportPage() {
  const ctx = await requireAgencyContext();
  const access = await withPageErrors(async () => assertWholeFinance(ctx));
  const today = agencyToday(new Date());
  return (
    <FinanceFrame tabs={access.tabs} current="exportar" subtitle={T.exportTitle}>
      <FinanceSection
        id="exportar"
        title={T.exportTitle}
        subtitle={T.exportHelp}
        testId="finance-export"
      >
        <form
          method="get"
          action="/api/financeiro/exportar"
          className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
          noValidate
        >
          <div className="min-w-0 sm:w-44">
            <label htmlFor="exp-de" className="label">
              {T.exportFrom}
            </label>
            <Input
              id="exp-de"
              name="de"
              type="date"
              defaultValue={monthOf(today)}
              className="w-full"
            />
          </div>
          <div className="min-w-0 sm:w-44">
            <label htmlFor="exp-ate" className="label">
              {T.exportTo}
            </label>
            <Input id="exp-ate" name="ate" type="date" defaultValue={today} className="w-full" />
          </div>
          <div className="min-w-0 sm:w-72">
            <label htmlFor="exp-tipo" className="label">
              {T.exportKind}
            </label>
            <Select id="exp-tipo" name="tipo" defaultValue="movimentos" className="w-full">
              <option value="movimentos">{T.exportMovements}</option>
              <option value="titulos">{T.exportEntries}</option>
            </Select>
          </div>
          <button type="submit" className={buttonClasses('primary', { className: 'min-h-11' })}>
            {T.exportDownload}
          </button>
        </form>
      </FinanceSection>
    </FinanceFrame>
  );
}
