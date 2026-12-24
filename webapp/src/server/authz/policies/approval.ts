import 'server-only';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientOwned } from './records';

/** ../app/Policies/ApprovalPolicy.php (AUTH-137) */
export const approvalPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.PostsView),
  view: (ctx, approval: ClientOwned) => allows(ctx, Permission.PostsView, approval.clientId),
  create: (ctx) => allowsGlobally(ctx, Permission.ApprovalsRequest),
  update: (ctx, approval: ClientOwned) =>
    allows(ctx, Permission.ApprovalsDecide, approval.clientId),
  delete: (ctx, approval: ClientOwned) =>
    allows(ctx, Permission.ApprovalsRequest, approval.clientId),
  decide: (ctx, approval: ClientOwned) =>
    allows(ctx, Permission.ApprovalsDecide, approval.clientId),
});
