import 'server-only';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientOwned } from './records';

/** ../app/Policies/HashtagSetPolicy.php */
export const hashtagSetPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.PostsView),
  view: (ctx, record: ClientOwned) => allows(ctx, Permission.PostsView, record.clientId),
  create: (ctx) => allowsGlobally(ctx, Permission.PostsCreate),
  update: (ctx, record: ClientOwned) => allows(ctx, Permission.PostsUpdate, record.clientId),
  delete: (ctx, record: ClientOwned) => allows(ctx, Permission.PostsUpdate, record.clientId),
});
