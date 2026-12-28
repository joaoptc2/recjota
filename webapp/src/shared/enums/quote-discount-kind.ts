import { defineEnum } from './define';

/**
 * Desconto geral do orçamento (ESPEC-FASES-2-4, G.3.2, `quote_versions.discount_kind`): nenhum,
 * percentual (`discount_bps`) ou valor (`discount_cents`), só sobre os itens de cobrança única.
 */
const base = defineEnum(
  'QuoteDiscountKind',
  { None: 'none', Percent: 'percent', Amount: 'amount' },
  { none: 'Sem desconto', percent: 'Percentual (%)', amount: 'Valor (R$)' },
);
export type QuoteDiscountKind = (typeof base.values)[number];

export const QuoteDiscountKind = base;
