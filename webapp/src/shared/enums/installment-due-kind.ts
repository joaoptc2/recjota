import { defineEnum } from './define';

/**
 * Quando a parcela do plano de pagamento vence (ESPEC-FASES-2-4, G.3.1). A data resolvida está
 * em `resolveInstallmentDueDate` (`src/shared/rules/commercial/payment-plan.ts`).
 */
const base = defineEnum(
  'InstallmentDueKind',
  {
    OnAcceptance: 'on_acceptance',
    DaysAfterAcceptance: 'days_after_acceptance',
    FixedDate: 'fixed_date',
    OnDelivery: 'on_delivery',
  },
  {
    on_acceptance: 'No aceite',
    days_after_acceptance: 'Dias após o aceite',
    fixed_date: 'Data fixa',
    on_delivery: 'Na entrega',
  },
);
export type InstallmentDueKind = (typeof base.values)[number];

export const InstallmentDueKind = base;
