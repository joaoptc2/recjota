import 'server-only';
import { AppModule } from '@/shared/enums';
import { hasModule } from '../modules';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientOwned } from './records';

/**
 * ../app/Policies/ApprovalPolicy.php (AUTH-137). Decidir usa `approvals.decide` na área
 * `aprovacoes` (ESPEC-FASE-5, A.3). `viewQueue` (P-D6): a fila de aprovações (agência e portal) é uma
 * lista de posts (`posts.view`) e exige também o módulo Aprovações. `manageRounds` (V-D8): "Não
 * contar esta rodada" é de quem pede aprovação (`approvals.request`) no cliente.
 */
export const approvalPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.PostsView),
  viewQueue: (ctx) =>
    allowsGlobally(ctx, Permission.PostsView) && hasModule(ctx, AppModule.Aprovacoes),
  view: (ctx, approval: ClientOwned) => allows(ctx, Permission.PostsView, approval.clientId),
  create: (ctx) => allowsGlobally(ctx, Permission.ApprovalsRequest),
  update: (ctx, approval: ClientOwned) =>
    allows(ctx, Permission.ApprovalsDecide, approval.clientId, AppModule.Aprovacoes),
  delete: (ctx, approval: ClientOwned) =>
    allows(ctx, Permission.ApprovalsRequest, approval.clientId),
  decide: (ctx, approval: ClientOwned) =>
    allows(ctx, Permission.ApprovalsDecide, approval.clientId, AppModule.Aprovacoes),
  manageRounds: (ctx, approval: ClientOwned) =>
    allows(ctx, Permission.ApprovalsRequest, approval.clientId),
});
