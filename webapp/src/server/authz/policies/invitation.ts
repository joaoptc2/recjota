import 'server-only';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allowsGlobally, definePolicy, reachesClient, seesEveryClient } from '../policy';
import { RoleName, UserType } from '../roles';
import type { InvitationRecord } from './records';

/**
 * ../app/Policies/InvitationPolicy.php (AUTH-147), sempre com `users.invite`:
 * - convite da agência (sem cliente) é assunto de owner/admin;
 * - convite de **papel de agência** também, mesmo com cliente (divergência do
 *   webapp, docs/ARQUITETURA.md seção 5.1): no Laravel convite da agência
 *   nunca tinha cliente (AUTH-038); aqui o owner/admin pode convidar um
 *   gestor já vinculado a um cliente, e sem esta regra o client_admin ou o
 *   gestor daquele cliente cancelaria ou trocaria (pelo reconvite) uma
 *   decisão de owner/admin;
 * - convite de papel de cliente, de quem alcança o cliente.
 */
function view(ctx: RequestContext, invitation: InvitationRecord): boolean {
  if (!allowsGlobally(ctx, Permission.UsersInvite)) {
    return false;
  }
  if (invitation.clientId === null || RoleName.userType(invitation.role) === UserType.Agency) {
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
