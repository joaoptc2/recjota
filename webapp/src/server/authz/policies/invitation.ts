import 'server-only';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allowsGlobally, definePolicy, reachesClient, seesEveryClient } from '../policy';
import type { MaybeClientOwned } from './records';

/**
 * ../app/Policies/InvitationPolicy.php (AUTH-147). Convite da agência (sem
 * cliente) é assunto de owner/admin; convite de cliente, de quem alcança o
 * cliente — sempre com `users.invite`.
 */
function view(ctx: RequestContext, invitation: MaybeClientOwned): boolean {
  if (!allowsGlobally(ctx, Permission.UsersInvite)) {
    return false;
  }
  if (invitation.clientId === null) {
    return seesEveryClient(ctx);
  }
  return reachesClient(ctx, invitation.clientId);
}

export const invitationPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.UsersInvite),
  view,
  create: (ctx) => allowsGlobally(ctx, Permission.UsersInvite),
  update: view,
  delete: view,
  revoke: view,
});
