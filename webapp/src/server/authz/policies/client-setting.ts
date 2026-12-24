import 'server-only';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientOwned } from './records';

/** ../app/Policies/ClientSettingPolicy.php */
export const clientSettingPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.ClientsView),
  view: (ctx, record: ClientOwned) => allows(ctx, Permission.ClientsView, record.clientId),
  create: (ctx) => allowsGlobally(ctx, Permission.ClientsUpdate),
  update: (ctx, record: ClientOwned) => allows(ctx, Permission.ClientsUpdate, record.clientId),
  delete: (ctx, record: ClientOwned) => allows(ctx, Permission.ClientsUpdate, record.clientId),
  restore: (ctx, record: ClientOwned) => allows(ctx, Permission.ClientsUpdate, record.clientId),
  forceDelete: (ctx, record: ClientOwned) => allows(ctx, Permission.ClientsUpdate, record.clientId),
});
