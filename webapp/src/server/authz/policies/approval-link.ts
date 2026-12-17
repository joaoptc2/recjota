import 'server-only';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientOwned } from './records';

/** ../app/Policies/ApprovalLinkPolicy.php (AUTH-136) */
const manage = (ctx: Parameters<typeof allows>[0], link: ClientOwned) =>
  allows(ctx, Permission.ApprovalsRequest, link.clientId);

export const approvalLinkPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.ApprovalsRequest),
  view: manage,
  create: (ctx) => allowsGlobally(ctx, Permission.ApprovalsRequest),
  update: manage,
  delete: manage,
  revoke: manage,
});
