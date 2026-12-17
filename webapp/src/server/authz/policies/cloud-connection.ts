import 'server-only';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientOwned } from './records';

/** ../app/Policies/CloudConnectionPolicy.php */
export const cloudConnectionPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.MediaView),
  view: (ctx, record: ClientOwned) => allows(ctx, Permission.MediaView, record.clientId),
  create: (ctx) => allowsGlobally(ctx, Permission.IntegrationsManage),
  update: (ctx, record: ClientOwned) => allows(ctx, Permission.IntegrationsManage, record.clientId),
  delete: (ctx, record: ClientOwned) => allows(ctx, Permission.IntegrationsManage, record.clientId),
  restore: (ctx, record: ClientOwned) =>
    allows(ctx, Permission.IntegrationsManage, record.clientId),
  forceDelete: (ctx, record: ClientOwned) =>
    allows(ctx, Permission.IntegrationsManage, record.clientId),
});
