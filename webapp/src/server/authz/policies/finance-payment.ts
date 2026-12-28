import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency } from '../policy';
import { agencyManagesFinanceEntry, financeEntryPolicy } from './finance-entry';
import type { FinanceEntryRecord, FinancePaymentRecord } from './records';

/**
 * Recebimento ou pagamento (ESPEC-FASES-2-4, H.4): ver como o título; registrar e estornar com
 * `finance.manage` (owner e admin; o gestor só vê). Imutável: o único UPDATE é o estorno
 * (`voidPayment`, uma vez só) e nunca se apaga — o mesmo que o trigger `finance_payments_guard`
 * garante no banco.
 */

export const financePaymentPolicy = definePolicy({
  viewAny: (ctx) => financeEntryPolicy.viewAny(ctx),
  view: (ctx, payment: FinancePaymentRecord) =>
    payment.entry !== null && financeEntryPolicy.view(ctx, payment.entry),
  /** Registrar: `finance.manage`; com o título informado, o título em aberto e alcançado. */
  create: (ctx: RequestContext, entry?: FinanceEntryRecord) =>
    entry === undefined
      ? isAgency(ctx) && allowsGlobally(ctx, WebappPermission.FinanceManage)
      : financeEntryPolicy.registerPayment(ctx, entry),
  update: (_ctx, _payment: FinancePaymentRecord) => false,
  delete: (_ctx, _payment: FinancePaymentRecord) => false,
  voidPayment: (ctx: RequestContext, payment: FinancePaymentRecord) =>
    payment.entry !== null &&
    payment.voidedAt === null &&
    agencyManagesFinanceEntry(ctx, payment.entry),
});
