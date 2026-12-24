import 'server-only';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientOwned } from './records';

/** ../app/Policies/BriefPolicy.php */
export const briefPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.BriefsView),
  view: (ctx, record: ClientOwned) => allows(ctx, Permission.BriefsView, record.clientId),
  create: (ctx) => allowsGlobally(ctx, Permission.BriefsCreate),
  update: (ctx, record: ClientOwned) => allows(ctx, Permission.BriefsManage, record.clientId),
  delete: (ctx, record: ClientOwned) => allows(ctx, Permission.BriefsManage, record.clientId),
  restore: (ctx, record: ClientOwned) => allows(ctx, Permission.BriefsManage, record.clientId),
  forceDelete: (ctx, record: ClientOwned) => allows(ctx, Permission.BriefsManage, record.clientId),
});
