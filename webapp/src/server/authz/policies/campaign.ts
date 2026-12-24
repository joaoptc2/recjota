import 'server-only';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientOwned } from './records';

/** ../app/Policies/CampaignPolicy.php */
export const campaignPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.PostsView),
  view: (ctx, record: ClientOwned) => allows(ctx, Permission.PostsView, record.clientId),
  create: (ctx) => allowsGlobally(ctx, Permission.CampaignsManage),
  update: (ctx, record: ClientOwned) => allows(ctx, Permission.CampaignsManage, record.clientId),
  delete: (ctx, record: ClientOwned) => allows(ctx, Permission.CampaignsManage, record.clientId),
  restore: (ctx, record: ClientOwned) => allows(ctx, Permission.CampaignsManage, record.clientId),
  forceDelete: (ctx, record: ClientOwned) =>
    allows(ctx, Permission.CampaignsManage, record.clientId),
});
