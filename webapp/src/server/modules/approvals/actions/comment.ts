import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { commentPolicy, postPolicy } from '@/server/authz/policies';
import { assertCan, can } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { comments, MorphType } from '@/server/db/schema';
import { parseInput } from '@/server/lib/validation';
import { findPostByUlid } from '@/server/modules/posts/records';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import { commentSchema } from '@/shared/schemas/approvals';

/**
 * Comentário na conversa do post (`ApprovalQueue::comment`, APROVACAO-058):
 * `view` no post **e** `comments.create` (a fila do Laravel só conferia o
 * `view`, APROVACAO-310); texto obrigatório até 2000 caracteres, sem
 * controles; preso à versão atual. "Interno" só vale com `comments.internal`
 * (owner, admin, gestor, criador): o usuário do cliente que marca a caixa
 * por fora grava um comentário normal, sem erro (APROVACAO-104). Criar
 * comentário não notifica ninguém (APROVACAO-059). Comentário interno nunca
 * chega ao cliente: as consultas do link mágico, do portal e dos e-mails
 * filtram `is_internal` (APROVACAO-103).
 */
export async function createPostComment(
  ctx: RequestContext,
  input: unknown,
): Promise<{ internal: boolean; message: string }> {
  const data = parseInput(commentSchema, input);
  return withTransaction(async (tx) => {
    const post = await findPostByUlid(data.postUlid, tx);
    assertCan(ctx, postPolicy, 'view', post);
    assertCan(ctx, commentPolicy, 'create');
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
