/**
 * Lógica pura da paginação (testada em tests/unit/ui): quais números de
 * página mostrar, onde entram as reticências, o resumo "Mostrando x–y de z"
 * e o link de cada página preservando os outros filtros da URL.
 */

export type PageItem =
  | { type: 'page'; page: number; current: boolean }
  | { type: 'gap'; key: string };

/** Página válida (1..total), a partir do valor cru da query string. */
export function clampPage(value: unknown, totalPages: number): number {
  const total = Math.max(1, Math.floor(totalPages));
  const raw =
    typeof value === 'string'
      ? Number.parseInt(value, 10)
      : typeof value === 'number'
        ? value
        : Number.NaN;
  if (!Number.isFinite(raw) || raw < 1) {
    return 1;
  }
  return Math.min(Math.floor(raw), total);
}

export function totalPagesFor(totalItems: number, perPage: number): number {
  if (perPage <= 0) {
    throw new RangeError('perPage precisa ser maior que zero.');
  }
  return Math.max(1, Math.ceil(Math.max(0, totalItems) / perPage));
}

/**
 * Sempre a primeira e a última, a atual e `siblings` vizinhas de cada lado;
 * o resto vira reticência. Uma reticência nunca esconde uma página só
 * (nesse caso mostra o número).
 */
export function paginationItems(current: number, totalPages: number, siblings = 1): PageItem[] {
  const total = Math.max(1, Math.floor(totalPages));
  const page = Math.min(Math.max(1, Math.floor(current)), total);
  const wanted = new Set<number>([1, total]);
  for (let p = page - siblings; p <= page + siblings; p++) {
    if (p >= 1 && p <= total) {
      wanted.add(p);
    }
  }
  const sorted = [...wanted].sort((a, b) => a - b);
  const items: PageItem[] = [];
  let previous = 0;
  for (const p of sorted) {
    if (p - previous === 2) {
      items.push({ type: 'page', page: p - 1, current: p - 1 === page });
    } else if (p - previous > 2) {
      items.push({ type: 'gap', key: `gap-${previous}-${p}` });
    }
    items.push({ type: 'page', page: p, current: p === page });
    previous = p;
  }
  return items;
}

/** "Mostrando 21–40 de 57" (ou `null` sem itens). */
export function rangeSummary(page: number, perPage: number, totalItems: number): string | null {
  if (totalItems <= 0) {
    return null;
  }
  const first = (page - 1) * perPage + 1;
  const last = Math.min(page * perPage, totalItems);
  const fmt = new Intl.NumberFormat('pt-BR');
  return `Mostrando ${fmt.format(first)}–${fmt.format(last)} de ${fmt.format(totalItems)}`;
}

export type SearchParamsInput =
  | URLSearchParams
  | Record<string, string | string[] | undefined>
  | undefined;

/** Link da página `page`, mantendo os demais parâmetros; página 1 sai da URL. */
export function pageHref(
  basePath: string,
  page: number,
  searchParams?: SearchParamsInput,
  param = 'pagina',
): string {
  const params = new URLSearchParams();
  if (searchParams instanceof URLSearchParams) {
    for (const [key, value] of searchParams) {
      params.append(key, value);
    }
  } else if (searchParams !== undefined) {
    for (const [key, value] of Object.entries(searchParams)) {
      if (Array.isArray(value)) {
        for (const item of value) {
          params.append(key, item);
        }
      } else if (value !== undefined) {
        params.append(key, value);
      }
    }
  }
  params.delete(param);
  if (page > 1) {
    params.set(param, String(page));
  }
  const query = params.toString();
  return query === '' ? basePath : `${basePath}?${query}`;
}
