import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { auditModelChange } from '@/server/audit';
import type { RequestContext } from '@/server/authz/context';
import { postPolicy } from '@/server/authz/policies';
import { assertCan } from '@/server/authz/policy';
import { withTransaction } from '@/server/db/client';
import { clients, posts } from '@/server/db/schema';
import { DomainError, NotFoundError } from '@/server/lib/errors';
import { findPostByUlid } from '@/server/modules/posts/records';
import { POST_MESSAGES } from '@/server/modules/posts/rules';
import { postScopes } from '@/server/modules/posts/scopes';
import { transitionPost } from '@/server/modules/posts/transition';
import { PostStatus } from '@/shared/enums';
import {
  isApprovedVersionCurrent,
  isLocked,
  requiresApproval,
} from '@/shared/rules/post-lifecycle';
import { cancelDuePostSchema } from '@/shared/schemas/publishing';

export const CANCEL_DUE_MESSAGES = Object.freeze({
  notDue: (status: PostStatus) =>
    `Este post não seria publicado pelo worker, nem agora nem na data marcada (situação: ${PostStatus.label(status)}): não há o que cancelar. A lista do que sairia agora está em cli posts:due. Se ele já está no Instagram (publicado depois do ponto para o qual o banco voltou), o cliente ainda pode aprová-lo de novo: cancele com cli posts:cancel --ja-publicado <ULID>.`,
  locked:
    'O worker está publicando este post agora. Pare o worker (docker compose stop worker), confira o perfil do cliente no Instagram e rode de novo daqui a 15 minutos, se ainda precisar.',
});

/**
 * Tira da fila de publicação um post que o despachante enfileiraria, agora (`posts:due`) ou na
 * data marcada, porque ele já está no Instagram: depois de restaurar um backup do banco (DEPLOY.md
 * 8.4) ou de recomeçar a importação com o worker já tendo rodado (6.9), o post publicado depois
 * volta "Agendado" (ou "Falhou" com retry, ou "Publicando" sem container) — com a data vencida,
 * ou ainda por vir se ele saiu antes da hora — e sairia de novo. Além do Laravel, que não tinha
 * caminho para "Cancelado" (POSTS-323); decisão na ARQUITETURA, seção 32.
 *
 * Só o que o despachante pegaria agora ou mais tarde (`postScopes.pendingPublication`), de
 * cliente não arquivado, e sem a aprovação de outra versão; o resto → 409 dizendo a situação.
 * Travado pelo motor (lock de 15 min) → 409. "Publicando" sem container passa por "Falhou"
 * (permanente, sem retry) antes de "Cancelado", as duas transições legais; o resto vai direto.
 * Na mesma transação, com o post travado, e auditado. ULID inválido ou inexistente → 404.
 */
export async function cancelDuePost(
  ctx: RequestContext,
  input: { postUlid: unknown },
  now: Date = new Date(),
): Promise<{ ulid: string; clientName: string; previousStatus: PostStatus }> {
  const parsed = cancelDuePostSchema.safeParse(input);
  if (!parsed.success) {
    throw new NotFoundError(POST_MESSAGES.postNotFound);
  }
  return withTransaction(async (tx) => {
    const before = await findPostByUlid(parsed.data.postUlid, tx, { forUpdate: true });
    assertCan(ctx, postPolicy, 'reschedule', before);
    const [eligible] = await tx
      .select({ clientName: clients.name })
      .from(posts)
      .innerJoin(clients, eq(clients.id, posts.clientId))
      .where(
        and(eq(posts.id, before.id), isNull(clients.deletedAt), postScopes.pendingPublication()),
      )
      .limit(1);
    if (eligible === undefined || (requiresApproval(before) && !isApprovedVersionCurrent(before))) {
      throw new DomainError(CANCEL_DUE_MESSAGES.notDue(before.status), {
        code: 'post_not_due',
        status: 409,
      });
    }
    if (isLocked(before, now)) {
      throw new DomainError(CANCEL_DUE_MESSAGES.locked, { code: 'post_locked', status: 409 });
    }
    const cleared = { nextAttemptAt: null, lockedAt: null };
    let current = before;
    if (current.status === PostStatus.Publishing) {
      current = await transitionPost(tx, current, PostStatus.Failed, {
        ...cleared,
        lastErrorIsPermanent: true,
      });
    }
    const after = await transitionPost(tx, current, PostStatus.Canceled, cleared);
    await auditModelChange(
      { model: 'Post', event: 'updated', subjectId: before.id, before, after, causer: ctx },
      tx,
    );
    return { ulid: after.ulid, clientName: eligible.clientName, previousStatus: before.status };
  });
}
