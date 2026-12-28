import { defineEnum } from './define';

/** Cobrança do serviço e do item: uma vez ou todo mês (o fee). ESPEC-FASES-2-4, G.3.1. */
const base = defineEnum(
  'BillingKind',
  { Once: 'once', Monthly: 'monthly' },
  { once: 'Uma vez', monthly: 'Todo mês' },
);
export type BillingKind = (typeof base.values)[number];

export const BillingKind = base;
