import 'server-only';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientOwned } from './records';

/** ../app/Policies/CalendarEventPolicy.php */
export const calendarEventPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.PostsView),
  view: (ctx, record: ClientOwned) => allows(ctx, Permission.PostsView, record.clientId),
  create: (ctx) => allowsGlobally(ctx, Permission.CalendarManage),
  update: (ctx, record: ClientOwned) => allows(ctx, Permission.CalendarManage, record.clientId),
  delete: (ctx, record: ClientOwned) => allows(ctx, Permission.CalendarManage, record.clientId),
  restore: (ctx, record: ClientOwned) => allows(ctx, Permission.CalendarManage, record.clientId),
  forceDelete: (ctx, record: ClientOwned) =>
    allows(ctx, Permission.CalendarManage, record.clientId),
});
