import 'server-only';
import { AppModule } from '@/shared/enums';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allowsGlobally, definePolicy, isClient, isSelf, seesEveryClient } from '../policy';
import type { UserTarget } from './records';

/**
 * ../app/Policies/UserPolicy.php (AUTH-163, AUTH-164). Ver a si mesmo é
 * sempre permitido (mesmo inativo); cliente não vê usuário da agência; os
 * demais precisam compartilhar ao menos um cliente.
 *
 * Módulos (ESPEC-FASE-5, P.4): `users.manage` e `users.invite` na área `configuracoes` (a equipe em
 * Configurações). O `client_admin` tem as duas na matriz, mas o portal não tem a área: com módulos
 * elas nunca passam para usuário do cliente (P-D20, endurecimento; a matriz não muda).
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
  return manages(ctx) && view(ctx, target);
}

function manages(ctx: RequestContext): boolean {
  return allowsGlobally(ctx, Permission.UsersManage, AppModule.Configuracoes);
}

function remove(ctx: RequestContext, target: UserTarget): boolean {
  return !isSelf(ctx, target) && manages(ctx) && view(ctx, target);
}

export const userPolicy = definePolicy({
  viewAny: (ctx) =>
    manages(ctx) || allowsGlobally(ctx, Permission.UsersInvite, AppModule.Configuracoes),
  view,
  create: (ctx) => allowsGlobally(ctx, Permission.UsersInvite, AppModule.Configuracoes),
  update,
  delete: remove,
  restore: remove,
  forceDelete: remove,
});
