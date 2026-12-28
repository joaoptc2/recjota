import 'server-only';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency, reachesClient, seesEveryClient } from '../policy';
import type { MaybeClientOwned } from './records';

/**
 * ../app/Policies/SettingPolicy.php (AUTH-159): configurações são da agência
 * (na prática owner/admin); a da agência (sem cliente) exige enxergar todos
 * os clientes.
 *
 * Fase 4 (ESPEC-FASES-2-4, H.4): `manageFinance` — chave Pix, alíquota e régua de cobrança — exige
 * `billing.manage` do Laravel (só o owner); a troca da chave Pix ainda pede a senha no caso de uso.
 */
function viewAny(ctx: RequestContext): boolean {
  return isAgency(ctx) && allowsGlobally(ctx, Permission.SettingsManage);
}

function view(ctx: RequestContext, setting: MaybeClientOwned): boolean {
  if (!viewAny(ctx)) {
    return false;
  }
  return setting.clientId === null ? seesEveryClient(ctx) : reachesClient(ctx, setting.clientId);
}

export const settingPolicy = definePolicy({
  viewAny,
  view,
  create: viewAny,
  update: view,
  delete: view,
  manageFinance: (ctx: RequestContext) =>
    isAgency(ctx) && allowsGlobally(ctx, Permission.BillingManage),
});
