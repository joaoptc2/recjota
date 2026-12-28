import 'server-only';
import type { RequestContext } from '../context';
import { Permission, WebappPermission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency } from '../policy';
import type { ClientOwned } from './records';

/**
 * Conferência de publicidade médica do post (ESPEC-FASE-5, CFM-D5 a CFM-D8 e C.4; só do webapp).
 * Só a agência (CFM-D14): o cliente vê o resumo pela `postPolicy`, nunca a conferência.
 *
 * - `view`: `posts.view` no cliente.
 * - `fill` (salvar respostas no rascunho): `posts.update` no cliente.
 * - `confirm`: `compliance.check` no cliente (owner, admin e gestor).
 * - As básicas: `create` → `fill`, `update` → `confirm`, `delete` → nunca (a confirmada é prova; o
 *   papel de runtime nem tem DELETE na tabela).
 */
function fill(ctx: RequestContext, record: ClientOwned): boolean {
  return isAgency(ctx) && allows(ctx, Permission.PostsUpdate, record.clientId);
}

function confirm(ctx: RequestContext, record: ClientOwned): boolean {
  return isAgency(ctx) && allows(ctx, WebappPermission.ComplianceCheck, record.clientId);
}

export const postCompliancePolicy = definePolicy({
  viewAny: (ctx) => isAgency(ctx) && allowsGlobally(ctx, Permission.PostsView),
  view: (ctx, record: ClientOwned) =>
    isAgency(ctx) && allows(ctx, Permission.PostsView, record.clientId),
  create: (ctx, record?: ClientOwned) =>
    record === undefined
      ? isAgency(ctx) && allowsGlobally(ctx, Permission.PostsUpdate)
      : fill(ctx, record),
  update: confirm,
  delete: (_ctx: RequestContext, _record: ClientOwned) => false,
  fill,
  confirm,
});
