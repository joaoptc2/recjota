import 'server-only';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { ClientOwned } from './records';

/** ../app/Policies/MediaFolderPolicy.php */
export const mediaFolderPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.MediaView),
  view: (ctx, record: ClientOwned) => allows(ctx, Permission.MediaView, record.clientId),
  create: (ctx) => allowsGlobally(ctx, Permission.MediaUpload),
  update: (ctx, record: ClientOwned) => allows(ctx, Permission.MediaUpload, record.clientId),
  delete: (ctx, record: ClientOwned) => allows(ctx, Permission.MediaUpload, record.clientId),
  restore: (ctx, record: ClientOwned) => allows(ctx, Permission.MediaUpload, record.clientId),
  forceDelete: (ctx, record: ClientOwned) => allows(ctx, Permission.MediaUpload, record.clientId),
});
