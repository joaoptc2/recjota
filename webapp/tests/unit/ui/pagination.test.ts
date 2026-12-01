import { describe, expect, it } from 'vitest';
import {
  clampPage,
  type PageItem,
  pageHref,
  paginationItems,
  rangeSummary,
  totalPagesFor,
} from '@/components/ui/pagination-logic';

function labels(items: PageItem[]): string[] {
  return items.map((item) =>
    item.type === 'gap' ? '…' : item.current ? `[${item.page}]` : `${item.page}`,
  );
}

describe('paginação', () => {
  it('mostra todas as páginas quando são poucas', () => {
    expect(labels(paginationItems(1, 1))).toEqual(['[1]']);
    expect(labels(paginationItems(2, 3))).toEqual(['1', '[2]', '3']);
    expect(labels(paginationItems(3, 5))).toEqual(['1', '2', '[3]', '4', '5']);
  });

  it('usa reticências nas pontas, sempre com a primeira, a última e as vizinhas da atual', () => {
    expect(labels(paginationItems(1, 10))).toEqual(['[1]', '2', '…', '10']);
    expect(labels(paginationItems(6, 12))).toEqual(['1', '…', '5', '[6]', '7', '…', '12']);
    expect(labels(paginationItems(12, 12))).toEqual(['1', '…', '11', '[12]']);
  });

  it('nunca esconde uma página só atrás de reticências', () => {
    // Entre 1 e 3 falta só a 2: mostra o número.
    expect(labels(paginationItems(4, 9))).toEqual(['1', '2', '3', '[4]', '5', '…', '9']);
  });

  it('aceita mais vizinhas e corrige página fora do intervalo', () => {
    expect(labels(paginationItems(10, 20, 2))).toEqual([
      '1',
      '…',
      '8',
      '9',
      '[10]',
      '11',
      '12',
      '…',
      '20',
    ]);
    expect(labels(paginationItems(99, 3))).toEqual(['1', '2', '[3]']);
    expect(labels(paginationItems(0, 0))).toEqual(['[1]']);
  });

  it('lê a página da query string com segurança', () => {
    expect(clampPage('3', 5)).toBe(3);
    expect(clampPage('9', 5)).toBe(5);
    expect(clampPage('0', 5)).toBe(1);
    expect(clampPage('-2', 5)).toBe(1);
    expect(clampPage('abc', 5)).toBe(1);
    expect(clampPage(undefined, 5)).toBe(1);
    expect(clampPage(['2'], 5)).toBe(1);
  });

  it('conta as páginas e recusa tamanho de página inválido', () => {
    expect(totalPagesFor(0, 20)).toBe(1);
    expect(totalPagesFor(57, 20)).toBe(3);
    expect(totalPagesFor(60, 20)).toBe(3);
    expect(() => totalPagesFor(10, 0)).toThrow(RangeError);
  });

  it('resume o intervalo em pt-BR', () => {
    expect(rangeSummary(2, 20, 57)).toBe('Mostrando 21–40 de 57');
    expect(rangeSummary(3, 20, 57)).toBe('Mostrando 41–57 de 57');
    expect(rangeSummary(1, 500, 1500)).toBe('Mostrando 1–500 de 1.500');
    expect(rangeSummary(1, 20, 0)).toBeNull();
  });

  it('monta o link mantendo os filtros e tirando a página 1 da URL', () => {
    expect(pageHref('/painel/biblioteca', 2, { cliente: '01ABC', pagina: '5' })).toBe(
      '/painel/biblioteca?cliente=01ABC&pagina=2',
    );
    expect(pageHref('/painel/biblioteca', 1, { cliente: '01ABC', pagina: '5' })).toBe(
      '/painel/biblioteca?cliente=01ABC',
    );
    expect(pageHref('/x', 3, new URLSearchParams('tag=a&tag=b'))).toBe('/x?tag=a&tag=b&pagina=3');
    expect(pageHref('/x', 2, { status: ['a', 'b'], vazio: undefined }, 'p')).toBe(
      '/x?status=a&status=b&p=2',
    );
    expect(pageHref('/x', 1)).toBe('/x');
  });
});
