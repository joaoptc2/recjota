import 'server-only';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientOwned } from './records';

/** ../app/Policies/TaskPolicy.php */
export const taskPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.TasksView),
  view: (ctx, record: ClientOwned) => allows(ctx, Permission.TasksView, record.clientId),
  create: (ctx) => allowsGlobally(ctx, Permission.TasksManage),
  update: (ctx, record: ClientOwned) => allows(ctx, Permission.TasksManage, record.clientId),
  delete: (ctx, record: ClientOwned) => allows(ctx, Permission.TasksManage, record.clientId),
  restore: (ctx, record: ClientOwned) => allows(ctx, Permission.TasksManage, record.clientId),
  forceDelete: (ctx, record: ClientOwned) => allows(ctx, Permission.TasksManage, record.clientId),
});
