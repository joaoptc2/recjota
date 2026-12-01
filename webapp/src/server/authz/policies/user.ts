import 'server-only';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allowsGlobally, definePolicy, isClient, isSelf, seesEveryClient } from '../policy';
import type { UserTarget } from './records';

/**
 * ../app/Policies/UserPolicy.php (AUTH-163, AUTH-164). Ver a si mesmo é
 * sempre permitido (mesmo inativo); cliente não vê usuário da agência; os
 * demais precisam compartilhar ao menos um cliente.
 */
function view(ctx: RequestContext, target: UserTarget): boolean {
  if (isSelf(ctx, target)) {
    return true;
  }
  if (ctx.system) {
    return true;
  }
  if (ctx.user === null || !ctx.user.isActive) {
    return false;
  }
  if (seesEveryClient(ctx)) {
    return true;
  }
  if (isClient(ctx) && target.type === 'agency') {
    return false;
  }
  const mine = ctx.accessibleClientIds;
  if (mine === 'all') {
    return true;
  }
  return target.clientIds.some((clientId) => mine.includes(clientId));
}

function update(ctx: RequestContext, target: UserTarget): boolean {
  if (isSelf(ctx, target)) {
    return true;
  }
  return allowsGlobally(ctx, Permission.UsersManage) && view(ctx, target);
}

function remove(ctx: RequestContext, target: UserTarget): boolean {
  return !isSelf(ctx, target) && allowsGlobally(ctx, Permission.UsersManage) && view(ctx, target);
}

export const userPolicy = definePolicy({
  viewAny: (ctx) =>
    allowsGlobally(ctx, Permission.UsersManage) || allowsGlobally(ctx, Permission.UsersInvite),
  view,
  create: (ctx) => allowsGlobally(ctx, Permission.UsersInvite),
  update,
  delete: remove,
  restore: remove,
  forceDelete: remove,
});
