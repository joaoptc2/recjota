import { ChevronLeft, ChevronRight } from 'lucide-react';
import NextLink from 'next/link';
import { cn } from './cn';
import { focusAfterNavigation } from './focus-after-navigation-attribute';
import {
  pageHref,
  paginationItems,
  rangeSummary,
  type SearchParamsInput,
} from './pagination-logic';

/**
 * Paginação em pt-BR (no Laravel a da biblioteca saía em inglês, TELAS-238).
 * Links comuns (`?pagina=N`), então funciona sem JavaScript; os outros
 * filtros da URL são preservados. Na primeira e na última página, "Anterior"
 * e "Próxima" viram texto indisponível (`role="link"` + `aria-disabled`),
 * focável pelo script (`tabIndex=-1`) e com o mesmo `id` do link: quem chega
 * à última página pela "Próxima" do teclado fica nela, em vez de o foco cair
 * no `<body>` (`FocusAfterNavigation`, ARQUITETURA §15).
 */
export interface PaginationProps {
  page: number;
  totalPages: number;
  basePath: string;
  searchParams?: SearchParamsInput;
  /** Para o resumo "Mostrando x–y de z". */
  perPage?: number;
  totalItems?: number;
  param?: string;
  className?: string;
}

const ITEM =
  'inline-flex min-w-9 items-center justify-center rounded-lg px-2.5 py-2 text-sm font-medium';

export function Pagination({
  page,
  totalPages,
  basePath,
  searchParams,
  perPage,
  totalItems,
  param = 'pagina',
  className,
}: PaginationProps) {
  const summary =
    perPage !== undefined && totalItems !== undefined
      ? rangeSummary(page, perPage, totalItems)
      : null;
  if (totalPages <= 1) {
    return summary === null ? null : (
      <p className={cn('text-sm text-slate-500 dark:text-slate-400', className)}>{summary}</p>
    );
  }
  const href = (p: number) => pageHref(basePath, p, searchParams, param);
  const linkClass = cn(
    ITEM,
    'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
  );
  const disabledClass = cn(
    ITEM,
    'cursor-not-allowed text-slate-300 outline-none focus-visible:outline-2 focus-visible:outline-brand-600 dark:text-slate-700',
  );
  const previousId = `${param}-anterior`;
  const nextId = `${param}-proxima`;

  return (
    <nav
      aria-label="Paginação"
      className={cn('flex flex-col items-center gap-2 sm:flex-row sm:justify-between', className)}
    >
      <p className="text-sm text-slate-500 dark:text-slate-400">
        {summary ?? `Página ${page} de ${totalPages}`}
      </p>
      <ul className="flex items-center gap-1">
        <li>
          {page > 1 ? (
            <NextLink
              id={previousId}
              href={href(page - 1)}
              className={linkClass}
              rel="prev"
              {...focusAfterNavigation(previousId)}
            >
              <ChevronLeft aria-hidden="true" size={16} />
              <span>Anterior</span>
            </NextLink>
          ) : (
            // biome-ignore lint/a11y/useSemanticElements: link indisponível, sem destino (um <a> sem href não é link para o leitor de tela)
            <span
              id={previousId}
              role="link"
              tabIndex={-1}
              className={disabledClass}
              aria-disabled="true"
            >
              <ChevronLeft aria-hidden="true" size={16} />
              <span>Anterior</span>
            </span>
          )}
        </li>
        {paginationItems(page, totalPages).map((item) =>
          item.type === 'gap' ? (
            <li key={item.key} className="hidden px-1 text-slate-400 sm:block" aria-hidden="true">
              …
            </li>
          ) : (
            <li key={item.page} className={item.current ? undefined : 'hidden sm:block'}>
              <NextLink
                href={href(item.page)}
                aria-current={item.current ? 'page' : undefined}
                aria-label={`Página ${item.page}`}
                className={cn(
                  linkClass,
                  item.current &&
                    'bg-brand-50 text-brand-700 hover:bg-brand-50 dark:bg-brand-500/10 dark:text-brand-300',
                )}
              >
                {item.page}
              </NextLink>
            </li>
          ),
        )}
        <li>
          {page < totalPages ? (
            <NextLink
              id={nextId}
              href={href(page + 1)}
              className={linkClass}
              rel="next"
              {...focusAfterNavigation(nextId)}
            >
              <span>Próxima</span>
              <ChevronRight aria-hidden="true" size={16} />
            </NextLink>
          ) : (
            // biome-ignore lint/a11y/useSemanticElements: link indisponível, sem destino (um <a> sem href não é link para o leitor de tela)
            <span
              id={nextId}
              role="link"
              tabIndex={-1}
              className={disabledClass}
              aria-disabled="true"
            >
              <span>Próxima</span>
              <ChevronRight aria-hidden="true" size={16} />
            </span>
          )}
        </li>
      </ul>
    </nav>
  );
}
