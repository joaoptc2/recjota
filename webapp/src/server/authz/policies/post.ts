import 'server-only';
import { PostStatus } from '@/shared/enums';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy } from '../policy';
import type { PostRecord } from './records';

/**
 * ../app/Policies/PostPolicy.php (AUTH-153, AUTH-154). Editar exige status
 * editável; excluir, status diferente de publicado. Negar por estado em
 * ações de fluxo (ex.: reagendar publicado) é frase do caso de uso, não 403.
 */
function remove(ctx: RequestContext, post: PostRecord): boolean {
  return allows(ctx, Permission.PostsDelete, post.clientId) && post.status !== PostStatus.Published;
}

function schedule(ctx: RequestContext, post: PostRecord): boolean {
  return allows(ctx, Permission.PostsSchedule, post.clientId);
}

export const postPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.PostsView),
  view: (ctx, post: PostRecord) => allows(ctx, Permission.PostsView, post.clientId),
  create: (ctx) => allowsGlobally(ctx, Permission.PostsCreate),
  update: (ctx, post: PostRecord) =>
    allows(ctx, Permission.PostsUpdate, post.clientId) && PostStatus.isEditable(post.status),
  delete: remove,
  restore: remove,
  forceDelete: remove,
  schedule,
  reschedule: schedule,
  publish: (ctx, post: PostRecord) => allows(ctx, Permission.PostsPublish, post.clientId),
  reviewInternally: (ctx, post: PostRecord) =>
    allows(ctx, Permission.PostsReviewInternal, post.clientId),
  requestApproval: (ctx, post: PostRecord) =>
    allows(ctx, Permission.ApprovalsRequest, post.clientId),
  decide: (ctx, post: PostRecord) => allows(ctx, Permission.ApprovalsDecide, post.clientId),
});
