import 'server-only';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency, reachesClient, seesEveryClient } from '../policy';
import type { MaybeClientOwned } from './records';

/**
 * ../app/Policies/SettingPolicy.php (AUTH-159): configurações são da agência
 * (na prática owner/admin); a da agência (sem cliente) exige enxergar todos
 * os clientes.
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
});
