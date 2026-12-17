import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { buttonClasses } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { focusAfterNavigation } from '@/components/ui/focus-after-navigation-attribute';
import { Select } from '@/components/ui/form';
import { type CalendarOption, CLEAR_FILTERS_FOCUS_ID } from '@/shared/calendar-view';
import {
  CALENDAR_FILTER_ALL,
  CALENDAR_VIEW_LABELS,
  CALENDAR_VIEWS,
  type CalendarView,
} from '@/shared/rules/calendar';
import type { CalendarQuery } from '@/shared/schemas/calendar';

const PREVIOUS_ID = 'calendario-periodo-anterior';
const NEXT_ID = 'calendario-proximo-periodo';
/**
 * Cada lista numa linha inteira no celular (abaixo de 640 px): em duas colunas, a 390 px e
 * com o texto de 16 px (sem o zoom do Safari, TELAS-389), o rótulo da opção era cortado
 * ("Todos os statu"). A partir de 640 px ficam lado a lado, com a largura do conteúdo.
 */
const FILTER_SELECT = 'col-span-2 min-w-0 py-1.5 pr-7 pl-2.5 sm:w-auto sm:max-w-full sm:text-sm';

/**
 * Barra do calendário (POSTS-188, POSTS-190, TELAS-132, TELAS-134): "←"
 * ("Período anterior"), "Hoje", "→" ("Próximo período") e o rótulo do
 * período; as visões Mês, Semana, Lista e Grade; os filtros de status, tipo,
 * conta e campanha (conta e campanha só com cliente escolhido e se houver).
 *
 * Diferenças do Laravel (docs/ARQUITETURA.md, seção 19): tudo é link ou
 * formulário GET de verdade (funciona sem JavaScript, o endereço guarda o
 * estado e "Voltar" desfaz a navegação, TELAS-422); as visões são links com
 * `aria-current="page"` (navegam, não trocam um painel na mesma página: o
 * `role="tab"` do Laravel não tinha `tabpanel` nem setas, TELAS-430) e as
 * quatro aparecem também no celular (lá Mês e Semana sumiam abaixo de 768 px
 * e nenhuma aba visível ficava marcada, TELAS-227); os filtros aplicam pelo
 * botão "Filtrar", como o seletor de cliente (aplicar ao mudar a lista
 * trocava de página com a seta do teclado, WCAG 3.2.2).
 */
export function CalendarToolbar({
  periodLabel,
  view,
  hrefs,
  query,
  filters,
  keep,
  timeZoneNote,
}: {
  periodLabel: string;
  view: CalendarView;
  hrefs: {
    previous: string | null;
    next: string | null;
    today: string;
    views: Record<CalendarView, string>;
    clearFilters: string;
  };
  query: CalendarQuery;
  filters: {
    status: CalendarOption[];
    types: CalendarOption[];
    accounts: CalendarOption[];
    campaigns: CalendarOption[];
    active: boolean;
  };
  keep: Record<string, string>;
  timeZoneNote: string;
}) {
  const arrow = 'px-2.5 py-1.5';
  return (
    <div className="card space-y-3 p-3" data-testid="calendar-toolbar">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {/* No fim da faixa (1900–9998) a seta vira texto indisponível com o mesmo `id`,
              focável pelo script: quem chegou ao limite pela seta do teclado fica nela
              (`FocusAfterNavigation`), em vez de o foco cair no <body>. */}
          {hrefs.previous === null ? (
            // biome-ignore lint/a11y/useSemanticElements: link indisponível, sem destino (um <a> sem href não é link para o leitor de tela)
            <span
              id={PREVIOUS_ID}
              role="link"
              tabIndex={-1}
              aria-disabled="true"
              aria-label="Período anterior"
              className={buttonClasses('secondary', { className: cn(arrow, 'opacity-50') })}
            >
              <ChevronLeft aria-hidden="true" size={16} />
            </span>
          ) : (
            <Link
              id={PREVIOUS_ID}
              href={hrefs.previous}
              prefetch={false}
              aria-label="Período anterior"
              className={buttonClasses('secondary', { className: arrow })}
              {...focusAfterNavigation(PREVIOUS_ID)}
            >
              <ChevronLeft aria-hidden="true" size={16} />
            </Link>
          )}
          <Link
            href={hrefs.today}
            prefetch={false}
            className={buttonClasses('secondary', { className: 'px-3 py-1.5 text-xs' })}
          >
            Hoje
          </Link>
          {hrefs.next === null ? (
            // biome-ignore lint/a11y/useSemanticElements: link indisponível, sem destino (um <a> sem href não é link para o leitor de tela)
            <span
              id={NEXT_ID}
              role="link"
              tabIndex={-1}
              aria-disabled="true"
              aria-label="Próximo período"
              className={buttonClasses('secondary', { className: cn(arrow, 'opacity-50') })}
            >
              <ChevronRight aria-hidden="true" size={16} />
            </span>
          ) : (
            <Link
              id={NEXT_ID}
              href={hrefs.next}
              prefetch={false}
              aria-label="Próximo período"
              className={buttonClasses('secondary', { className: arrow })}
              {...focusAfterNavigation(NEXT_ID)}
            >
              <ChevronRight aria-hidden="true" size={16} />
            </Link>
          )}
          <h2 className="ml-1 text-sm font-semibold" data-testid="period-label" aria-live="polite">
            {periodLabel}
          </h2>
        </div>

        <nav aria-label="Visões do calendário">
          <ul className="flex gap-1 rounded-lg border border-slate-200 p-1 dark:border-slate-700">
            {CALENDAR_VIEWS.map((key) => {
              const active = key === view;
              return (
                <li key={key}>
                  <Link
                    href={hrefs.views[key]}
                    prefetch={false}
                    aria-current={active ? 'page' : undefined}
                    className={cn(
                      'block rounded px-2.5 py-1 text-xs font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600',
                      active
                        ? 'bg-brand-600 text-white'
                        : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
                    )}
                  >
                    {CALENDAR_VIEW_LABELS[key]}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>

      {/* A key remonta o formulário quando o estado muda por um link ("Limpar filtros", setas,
          visões): os campos usam defaultValue e, numa navegação sem recarregar, mostrariam o
          filtro antigo, que iria junto no próximo "Filtrar". */}
      <form
        key={JSON.stringify([query, keep])}
        method="get"
        className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center"
        aria-label="Filtros do calendário"
      >
        {Object.entries(keep).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <label htmlFor="filtro-status" className="sr-only">
          Filtrar por status
        </label>
        <Select
          id={CLEAR_FILTERS_FOCUS_ID}
          name="status"
          defaultValue={query.status}
          className={FILTER_SELECT}
        >
          <option value={CALENDAR_FILTER_ALL}>Todos os status</option>
          {filters.status.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
        <label htmlFor="filtro-tipo" className="sr-only">
          Filtrar por tipo
        </label>
        <Select id="filtro-tipo" name="type" defaultValue={query.type} className={FILTER_SELECT}>
          <option value={CALENDAR_FILTER_ALL}>Todos os tipos</option>
          {filters.types.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
        {filters.accounts.length > 0 && (
          <>
            <label htmlFor="filtro-conta" className="sr-only">
              Filtrar por conta
            </label>
            <Select
              id="filtro-conta"
              name="accountId"
              defaultValue={query.accountId ?? ''}
              className={FILTER_SELECT}
            >
              <option value="">Todas as contas</option>
              {filters.accounts.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </>
        )}
        {filters.campaigns.length > 0 && (
          <>
            <label htmlFor="filtro-campanha" className="sr-only">
              Filtrar por campanha
            </label>
            <Select
              id="filtro-campanha"
              name="campaignId"
              defaultValue={query.campaignId ?? ''}
              className={FILTER_SELECT}
            >
              <option value="">Todas as campanhas</option>
              {filters.campaigns.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </>
        )}
        <button type="submit" className={buttonClasses('secondary', { className: 'px-3 py-1.5' })}>
          Filtrar
        </button>
        {filters.active && (
          <Link
            href={hrefs.clearFilters}
            prefetch={false}
            className={buttonClasses('ghost', { className: 'px-3 py-1.5' })}
            {...focusAfterNavigation(CLEAR_FILTERS_FOCUS_ID)}
          >
            Limpar filtros
          </Link>
        )}
      </form>
      <p className="text-xs text-slate-500 dark:text-slate-400" data-testid="calendar-timezone">
        {timeZoneNote}
      </p>
    </div>
  );
}
