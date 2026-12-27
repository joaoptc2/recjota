import 'server-only';
import { AppModule, PostStatus } from '@/shared/enums';
import { approvalRoleComments, approvalRoleDecides } from '@/shared/rules/approval-roles';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency } from '../policy';
import type { PostRecord } from './records';

/**
 * ../app/Policies/PostPolicy.php (AUTH-153, AUTH-154). Editar exige status
 * editável; excluir, status diferente de publicado. Negar por estado em
 * ações de fluxo (ex.: reagendar publicado) é frase do caso de uso, não 403.
 */
function remove(ctx: RequestContext, post: PostRecord): boolean {
  return allows(ctx, Permission.PostsDelete, post.clientId) && post.status !== PostStatus.Published;
}

/**
 * Decidir o post (ESPEC-FASE-5, A.6 e FA.4): `approvals.decide` na área `aprovacoes` e, para o
 * usuário do cliente, o papel efetivo "Decide" naquele cliente (`ctx.approvalRoles`). Com as colunas
 * do papel nulas, o `client_admin` é Decide: nada muda para quem usa hoje.
 */
function decide(ctx: RequestContext, post: PostRecord): boolean {
  if (!allows(ctx, Permission.ApprovalsDecide, post.clientId, AppModule.Aprovacoes)) {
    return false;
  }
  return isAgency(ctx) || approvalRoleDecides(ctx.approvalRoles.get(post.clientId) ?? null);
}

/**
 * Comentar no post (A.6): `comments.create` na área `conteudo` e, para o usuário do cliente, papel
 * diferente de "Acompanha". Com as colunas nulas, quem comenta hoje continua comentando.
 */
function comment(ctx: RequestContext, post: PostRecord): boolean {
  if (!allows(ctx, Permission.CommentsCreate, post.clientId, AppModule.Conteudo)) {
    return false;
  }
  return isAgency(ctx) || approvalRoleComments(ctx.approvalRoles.get(post.clientId) ?? null);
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
  decide,
  comment,
});
