import 'server-only';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency } from '../policy';
import type { ClientOwned } from './records';

/** ../app/Policies/SocialAccountPolicy.php (AUTH-160): objeto técnico, só agência. */
function view(ctx: RequestContext, account: ClientOwned): boolean {
  return isAgency(ctx) && allows(ctx, Permission.IntegrationsManage, account.clientId);
}

export const socialAccountPolicy = definePolicy({
  viewAny: (ctx) => isAgency(ctx) && allowsGlobally(ctx, Permission.IntegrationsManage),
  view,
  create: (ctx) => isAgency(ctx) && allowsGlobally(ctx, Permission.IntegrationsManage),
  update: view,
  delete: view,
  restore: view,
  forceDelete: view,
  reconnect: view,
});
