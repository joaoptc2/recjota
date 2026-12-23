import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency } from '../policy';

/**
 * Conta (banco PJ, caixa, cartão; ESPEC-FASES-2-4, H.4): da agência. Ver com `finance.view`;
 * criar, editar e arquivar com `finance.manage` (owner e admin). O gestor não vê contas, saldo
 * nem caixa. "Apagar" é arquivar: a conta com recebimento nunca sai (`finance_payments` é
 * `restrict`).
 */

function view(ctx: RequestContext): boolean {
  return isAgency(ctx) && allowsGlobally(ctx, WebappPermission.FinanceView);
}

function manage(ctx: RequestContext): boolean {
  return isAgency(ctx) && allowsGlobally(ctx, WebappPermission.FinanceManage);
}

export const financeAccountPolicy = definePolicy({
  viewAny: view,
  view: (ctx, _account: object) => view(ctx),
  create: manage,
  update: (ctx, _account: object) => manage(ctx),
  delete: (ctx, _account: object) => manage(ctx),
  archive: (ctx: RequestContext, _account: object) => manage(ctx),
});
