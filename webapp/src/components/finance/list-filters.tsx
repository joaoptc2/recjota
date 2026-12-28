import NextLink from 'next/link';
import { buttonClasses } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { Select } from '@/components/ui/form';
import { FINANCE_SCREEN_TEXT as T } from '@/shared/finance-screens';
import {
  FINANCE_DUE_FILTER_LABELS,
  FINANCE_DUE_FILTERS,
  FINANCE_STATUS_FILTER_LABELS,
  FINANCE_STATUS_FILTERS,
  type FinanceClientOption,
  type FinanceDueFilter,
  type FinanceStatusFilter,
} from '@/shared/finance-view';

const CHIP =
  'inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600';
const ON =
  'border-slate-950 bg-slate-950 text-slate-50 dark:border-slate-50 dark:bg-slate-50 dark:text-slate-950';
const OFF =
  'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';

/**
 * Filtros de A receber e A pagar (H.7): os chips do vencimento (Vencidos / Esta semana / Este mês /
 * Todos, rolam no celular) e um formulário GET com cliente e situação (funciona sem JavaScript).
 */
export function FinanceListFilters({
  base,
  filter,
  status,
  clientUlid,
  clients,
  hrefFor,
}: {
  base: string;
  filter: FinanceDueFilter;
  status: FinanceStatusFilter;
  clientUlid: string | null;
  clients?: readonly FinanceClientOption[];
  hrefFor: (query: { filtro: FinanceDueFilter; cliente: string | null }) => string;
}) {
  const filtered = filter !== 'todos' || status !== 'abertos' || clientUlid !== null;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <nav aria-label={T.dueFilter} className="-mx-4 min-w-0 sm:mx-0">
        <ul className="flex gap-2 overflow-x-auto px-4 pb-1 sm:flex-wrap sm:px-0">
          {FINANCE_DUE_FILTERS.map((value) => (
            <li key={value} className="shrink-0">
              <NextLink
                href={hrefFor({ filtro: value, cliente: clientUlid })}
                prefetch={false}
                aria-current={value === filter ? 'page' : undefined}
                className={cn(CHIP, value === filter ? ON : OFF)}
              >
                {FINANCE_DUE_FILTER_LABELS[value]}
              </NextLink>
            </li>
          ))}
        </ul>
      </nav>
      <form
        method="get"
        action={base}
        className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
        noValidate
      >
        {filter !== 'todos' && <input type="hidden" name="filtro" value={filter} />}
        {clients !== undefined && (
          <div className="min-w-0 sm:w-64">
            <label htmlFor="fin-cliente" className="label">
              {T.clientFilter}
            </label>
            <Select
              id="fin-cliente"
              name="cliente"
              defaultValue={clientUlid ?? ''}
              className="w-full"
            >
              <option value="">{T.allClients}</option>
              {clients.map((client) => (
                <option key={client.ulid} value={client.ulid}>
                  {client.name}
                </option>
              ))}
            </Select>
          </div>
        )}
        <div className="min-w-0 sm:w-56">
          <label htmlFor="fin-situacao" className="label">
            {T.statusFilter}
          </label>
          <Select
            id="fin-situacao"
            name="situacao"
            defaultValue={status}
            className="w-full"
            disabled={filter !== 'todos'}
          >
            {FINANCE_STATUS_FILTERS.map((value) => (
              <option key={value} value={value}>
                {FINANCE_STATUS_FILTER_LABELS[value]}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex gap-2">
          <button type="submit" className={buttonClasses('secondary', { className: 'min-h-11' })}>
            {T.filter}
          </button>
          {filtered && (
            <NextLink
              href={base}
              prefetch={false}
              className={buttonClasses('ghost', { className: 'min-h-11' })}
            >
              {T.clearFilters}
            </NextLink>
          )}
        </div>
      </form>
    </div>
  );
}
