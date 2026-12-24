import type { BillingKind } from '../../enums/billing-kind';
import type { QuoteDiscountKind } from '../../enums/quote-discount-kind';
import { applyBpsHalfUp, BPS_HUNDRED_PERCENT, multiplyMilliHalfUp } from '../money';

/**
 * Totais do orçamento (ESPEC-FASES-2-4, G.1 E3, G.2.2 item 3 e G.10): a mesma função no navegador
 * (total ao vivo no editor) e no servidor (`saveQuoteDraft` grava o que ela devolve). Código puro.
 *
 * - **Linha:** quantidade (milésimos) × preço unitário (centavos), meio para cima por linha, com
 *   `BigInt` (`multiplyMilliHalfUp`).
 * - **Itens únicos** somam o subtotal; o **desconto geral** (percentual ou valor) vale só sobre
 *   eles e nunca passa do subtotal (o total nunca fica negativo).
 * - **Itens mensais** formam o fee, à parte ("+ R$ 2.900,00/mês"), sem desconto.
 * - **Grupos:** subtotal por rótulo de grupo, na ordem em que aparecem (o documento mostra
 *   "Subtotal por grupo").
 */

export const QUOTE_LIMITS = Object.freeze({
  itemsMax: 60,
  installmentsMax: 24,
  recipientsMax: 3,
  titleMax: 160,
  subtitleMax: 240,
  itemNameMax: 120,
  itemDescriptionMax: 2000,
  groupLabelMax: 80,
  unitLabelMax: 40,
  /** Preço unitário até R$ 10.000.000,00 (1e9 centavos), como o catálogo. */
  unitPriceMaxCents: 1_000_000_000,
  revisionRoundsMax: 20,
  deliveryBusinessDaysMax: 365,
  monthsMax: 60,
});

export interface QuoteLineInput {
  quantityMilli: number;
  unitPriceCents: number;
  billing: BillingKind;
  groupLabel?: string | null;
}

export interface QuoteDiscountInput {
  kind: QuoteDiscountKind;
  /** Percentual em pontos-base (só com `percent`). */
  bps?: number;
  /** Valor em centavos (só com `amount`). */
  cents?: number;
}

export interface QuoteGroupTotal {
  /** Rótulo do grupo; `null` = itens sem grupo. */
  label: string | null;
  onceCents: number;
  monthlyCents: number;
  itemCount: number;
}

export interface QuoteTotals {
  /** Total de cada linha, na ordem dos itens (o `line_total_cents`). */
  lineTotals: number[];
  groups: QuoteGroupTotal[];
  /** Soma dos itens únicos, antes do desconto. */
  subtotalCents: number;
  discountTotalCents: number;
  /** Subtotal − desconto (o "Total" do documento). */
  totalOnceCents: number;
  /** Soma dos itens mensais (o fee). */
  totalMonthlyCents: number;
}

function safeSum(values: readonly number[], what: string): number {
  const total = values.reduce((sum, value) => sum + BigInt(value), 0n);
  const result = Number(total);
  if (!Number.isSafeInteger(result)) {
    throw new RangeError(`${what} passou do maior inteiro seguro.`);
  }
  return result;
}

/** Total da linha: quantidade × preço, meio para cima. */
export function lineTotalCents(quantityMilli: number, unitPriceCents: number): number {
  return multiplyMilliHalfUp(unitPriceCents, quantityMilli);
}

/** Desconto em centavos sobre o subtotal dos itens únicos, limitado ao subtotal. */
export function discountCents(subtotalCents: number, discount: QuoteDiscountInput): number {
  switch (discount.kind) {
    case 'none':
      return 0;
    case 'percent': {
      const bps = discount.bps ?? 0;
      if (!Number.isSafeInteger(bps) || bps < 0 || bps > BPS_HUNDRED_PERCENT) {
        throw new RangeError(`Desconto de ${bps} pontos-base fora de 0 a 100%.`);
      }
      return Math.min(applyBpsHalfUp(subtotalCents, bps), subtotalCents);
    }
    case 'amount': {
      const cents = discount.cents ?? 0;
      if (!Number.isSafeInteger(cents) || cents < 0) {
        throw new RangeError(`Desconto de ${cents} centavos inválido.`);
      }
      return Math.min(cents, subtotalCents);
    }
  }
}

/** Os totais do orçamento a partir dos itens e do desconto geral. */
export function computeQuoteTotals(input: {
  items: readonly QuoteLineInput[];
  discount: QuoteDiscountInput;
}): QuoteTotals {
  const lineTotals = input.items.map((item) =>
    lineTotalCents(item.quantityMilli, item.unitPriceCents),
  );
  const groups: QuoteGroupTotal[] = [];
  const once: number[] = [];
  const monthly: number[] = [];
  input.items.forEach((item, index) => {
    const total = lineTotals[index] as number;
    const label = item.groupLabel?.trim() || null;
    let group = groups.find((entry) => entry.label === label);
    if (group === undefined) {
      group = { label, onceCents: 0, monthlyCents: 0, itemCount: 0 };
      groups.push(group);
    }
    group.itemCount += 1;
    if (item.billing === 'monthly') {
      monthly.push(total);
      group.monthlyCents = safeSum([group.monthlyCents, total], 'O subtotal do grupo');
    } else {
      once.push(total);
      group.onceCents = safeSum([group.onceCents, total], 'O subtotal do grupo');
    }
  });
  const subtotalCents = safeSum(once, 'O subtotal');
  const discountTotalCents = discountCents(subtotalCents, input.discount);
  return {
    lineTotals,
    groups,
    subtotalCents,
    discountTotalCents,
    totalOnceCents: subtotalCents - discountTotalCents,
    totalMonthlyCents: safeSum(monthly, 'O fee mensal'),
  };
}
