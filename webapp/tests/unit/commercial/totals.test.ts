import { describe, expect, it } from 'vitest';
import {
  computeQuoteTotals,
  discountCents,
  lineTotalCents,
  QUOTE_LIMITS,
  type QuoteLineInput,
} from '@/shared/rules/commercial/totals';

/** Totais do orçamento (ESPEC-FASES-2-4, G.10): BigInt, meio para cima por linha. */

const once = (
  quantityMilli: number,
  unitPriceCents: number,
  groupLabel?: string,
): QuoteLineInput => ({
  quantityMilli,
  unitPriceCents,
  billing: 'once',
  groupLabel: groupLabel ?? null,
});

describe('lineTotalCents', () => {
  it('meio para cima por linha', () => {
    expect(lineTotalCents(1500, 3333)).toBe(5000); // 49,995 → 50,00
    expect(lineTotalCents(1000, 120_000)).toBe(120_000);
    expect(lineTotalCents(333, 100)).toBe(33); // 33,3 → 33
    expect(lineTotalCents(335, 100)).toBe(34); // 33,5 → 34
  });
});

describe('computeQuoteTotals', () => {
  it('fecha o exemplo do G.2: Total R$ 8.400,00 e fee R$ 2.900,00/mês', () => {
    const totals = computeQuoteTotals({
      items: [
        once(2000, 250_000, 'Produção'), // 2 diárias de R$ 2.500,00
        once(1000, 340_000, 'Produção'),
        { quantityMilli: 1000, unitPriceCents: 290_000, billing: 'monthly', groupLabel: 'Fee' },
      ],
      discount: { kind: 'none' },
    });
    expect(totals).toEqual({
      lineTotals: [500_000, 340_000, 290_000],
      groups: [
        { label: 'Produção', onceCents: 840_000, monthlyCents: 0, itemCount: 2 },
        { label: 'Fee', onceCents: 0, monthlyCents: 290_000, itemCount: 1 },
      ],
      subtotalCents: 840_000,
      discountTotalCents: 0,
      totalOnceCents: 840_000,
      totalMonthlyCents: 290_000,
    });
  });

  it('desconto percentual e em valor só sobre os itens únicos (o fee não muda)', () => {
    const items: QuoteLineInput[] = [
      once(1000, 100_000),
      { quantityMilli: 1000, unitPriceCents: 50_000, billing: 'monthly' },
    ];
    const percent = computeQuoteTotals({ items, discount: { kind: 'percent', bps: 1000 } });
    expect(percent.discountTotalCents).toBe(10_000);
    expect(percent.totalOnceCents).toBe(90_000);
    expect(percent.totalMonthlyCents).toBe(50_000);
    const amount = computeQuoteTotals({ items, discount: { kind: 'amount', cents: 25_050 } });
    expect(amount.totalOnceCents).toBe(74_950);
    expect(amount.totalMonthlyCents).toBe(50_000);
  });

  it('desconto nunca deixa o total negativo', () => {
    const items = [once(1000, 10_000)];
    expect(
      computeQuoteTotals({ items, discount: { kind: 'amount', cents: 99_999 } }),
    ).toMatchObject({
      discountTotalCents: 10_000,
      totalOnceCents: 0,
    });
    expect(
      computeQuoteTotals({ items, discount: { kind: 'percent', bps: 10_000 } }).totalOnceCents,
    ).toBe(0);
    expect(discountCents(0, { kind: 'amount', cents: 500 })).toBe(0);
  });

  it('percentual com meio para cima sobre o subtotal', () => {
    // 4,62% de R$ 10,00 = 46,2 centavos → 46
    expect(discountCents(1000, { kind: 'percent', bps: 462 })).toBe(46);
    // 2,5% de R$ 0,30 = 0,75 centavo → 1
    expect(discountCents(30, { kind: 'percent', bps: 250 })).toBe(1);
  });

  it('itens sem grupo ficam juntos (rótulo nulo) e a ordem é a de aparição', () => {
    const totals = computeQuoteTotals({
      items: [once(1000, 100, '  '), once(1000, 200, 'B'), once(1000, 300)],
      discount: { kind: 'none' },
    });
    expect(totals.groups.map((group) => [group.label, group.onceCents])).toEqual([
      [null, 400],
      ['B', 200],
    ]);
  });

  it('60 itens no teto de preço e quantidade cabem em inteiro seguro', () => {
    const items = Array.from({ length: QUOTE_LIMITS.itemsMax }, () =>
      once(100_000_000, QUOTE_LIMITS.unitPriceMaxCents),
    );
    const totals = computeQuoteTotals({ items, discount: { kind: 'none' } });
    expect(totals.subtotalCents).toBe(6_000_000_000_000_000);
    expect(Number.isSafeInteger(totals.totalOnceCents)).toBe(true);
  });

  it('desconto fora da faixa é bug de quem chamou', () => {
    expect(() => discountCents(100, { kind: 'percent', bps: 10_001 })).toThrow(RangeError);
    expect(() => discountCents(100, { kind: 'amount', cents: -1 })).toThrow(RangeError);
  });
});
