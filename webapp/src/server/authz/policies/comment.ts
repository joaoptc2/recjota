import 'server-only';
import { AppModule } from '@/shared/enums';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency, isClient, isSelf } from '../policy';
import type { CommentRecord } from './records';

/**
 * ../app/Policies/CommentPolicy.php (AUTH-144, AUTH-145). Comentário interno
 * nunca é visível para usuário do tipo cliente.
 */
function view(ctx: RequestContext, comment: CommentRecord): boolean {
  if (comment.isInternal && isClient(ctx)) {
    return false;
  }
  return allows(ctx, Permission.PostsView, comment.clientId);
}

function update(ctx: RequestContext, comment: CommentRecord): boolean {
  return view(ctx, comment) && comment.userId !== null && isSelf(ctx, { id: comment.userId });
}

function remove(ctx: RequestContext, comment: CommentRecord): boolean {
  return update(ctx, comment) || allows(ctx, Permission.PostsDelete, comment.clientId);
}

export const commentPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.PostsView),
  view,
  /** Comentar em post (portal, fila, página do post): `comments.create` na área `conteudo`. */
  create: (ctx) => allowsGlobally(ctx, Permission.CommentsCreate, AppModule.Conteudo),
  /** Marcar como interno: quem não pode tem a flag ignorada sem erro (AUTH-170). */
  createInternal: (ctx) => allowsGlobally(ctx, Permission.CommentsInternal),
  update,
  delete: remove,
  restore: remove,
  forceDelete: remove,
  resolve: (ctx, comment: CommentRecord) => view(ctx, comment) && isAgency(ctx),
});
