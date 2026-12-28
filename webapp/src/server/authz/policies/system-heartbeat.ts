import 'server-only';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency } from '../policy';

/** ../app/Policies/SystemHeartbeatPolicy.php (AUTH-161): saúde do sistema, só leitura. */
function viewAny(ctx: RequestContext): boolean {
  return isAgency(ctx) && allowsGlobally(ctx, Permission.SettingsManage);
}

export const systemHeartbeatPolicy = definePolicy({
  viewAny,
  view: (ctx, _heartbeat: object) => viewAny(ctx),
  create: () => false,
  update: (_ctx, _heartbeat: object) => false,
  delete: (_ctx, _heartbeat: object) => false,
});
