import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { commentPolicy, postPolicy } from '@/server/authz/policies';
import { assertCan, can, isClient } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { comments, MorphType } from '@/server/db/schema';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { parseInput } from '@/server/lib/validation';
import { findPostByUlid } from '@/server/modules/posts/records';
import { POST_MESSAGES } from '@/server/modules/posts/rules';
import { ApprovalRole } from '@/shared/enums';
import { isPostVisibleToClient, QUEUE_MESSAGES } from '@/shared/rules/approval-queue';
import { APPROVAL_ROLE_MESSAGES } from '@/shared/rules/approval-roles';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import { commentSchema } from '@/shared/schemas/approvals';
import { assertPortalCan } from '../portal-access';
import { clientBasics } from '../records';

/**
 * Comentário na conversa do post (`ApprovalQueue::comment`, APROVACAO-058):
 * `view` no post **e** `comments.create` (a fila do Laravel só conferia o
 * `view`, APROVACAO-310); texto obrigatório até 2000 caracteres, sem
 * controles; preso à versão atual. "Interno" só vale com `comments.internal`
 * (owner, admin, gestor, criador): o usuário do cliente que marca a caixa
 * por fora grava um comentário normal, sem erro (APROVACAO-104). Criar
 * comentário não notifica ninguém (APROVACAO-059). Comentário interno nunca
 * chega ao cliente: as consultas do link mágico, do portal e dos e-mails
 * filtram `is_internal` (APROVACAO-103). O usuário do cliente não comenta
 * em rascunho nem em revisão interna, que o portal não mostra (404, como a
 * página do post do portal; no Laravel comentava em qualquer post do
 * cliente pelo id, APROVACAO-328). Post de cliente arquivado → 404
 * (`clientArchivedEdit`), sem gravar: o usuário do cliente já recebe o 404
 * do perfil inativo no `assertPortalCan`; owner/admin, que alcançam o
 * arquivado, também não comentam (como a edição, seção 19).
 *
 * Fase 5 (A.6, A-D11): a regra é `postPolicy.comment` — `comments.create` na área `conteudo` e,
 * para o usuário do cliente, papel diferente de "Acompanha"; quem acompanha recebe 403 com o que
 * fazer (pedir o papel Revisa), sem gravar.
 */
export async function createPostComment(
  ctx: RequestContext,
  input: unknown,
): Promise<{ internal: boolean; message: string }> {
  const data = parseInput(commentSchema, input);
  return withTransaction(async (tx) => {
    const post = await findPostByUlid(data.postUlid, tx);
    await assertPortalCan(ctx, 'view', post, tx);
    if (isClient(ctx) && !isPostVisibleToClient(post.status)) {
      throw new NotFoundError(QUEUE_MESSAGES.portalPostInPreparation);
    }
    if (isClient(ctx) && ctx.approvalRoles.get(post.clientId) === ApprovalRole.Follower) {
      throw new ForbiddenError(APPROVAL_ROLE_MESSAGES.followerCannotComment);
    }
    assertCan(ctx, postPolicy, 'comment', post);
    if ((await clientBasics(post.clientId, tx)).deletedAt !== null) {
      throw new NotFoundError(POST_MESSAGES.clientArchivedEdit);
    }
    const internal = data.internal && can(ctx, commentPolicy, 'createInternal');
    await tx.insert(comments).values({
      clientId: post.clientId,
      commentableType: MorphType.Post,
      commentableId: post.id,
      userId: ctx.user?.id ?? null,
      body: data.body,
      isInternal: internal,
      postVersion: post.currentVersion,
    });
    return {
      internal,
      message: internal ? APPROVAL_MESSAGES.internalCommentSaved : APPROVAL_MESSAGES.commentSaved,
    };
  });
}
