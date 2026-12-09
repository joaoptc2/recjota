import 'server-only';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { postPolicy } from '@/server/authz/policies';
import type { PostRecord } from '@/server/authz/policies/records';
import { assertCan } from '@/server/authz/policy';
import { isClientUser } from '@/server/authz/roles';
import type { DbOrTx } from '@/server/db/client';
import { clients, clientUser } from '@/server/db/schema';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { QUEUE_MESSAGES } from '@/shared/rules/approval-queue';

/**
 * `view`/`decide` de um post para o usuário do cliente, com a frase própria
 * do perfil arquivado. O contexto já tira o cliente arquivado dos clientes
 * acessíveis (`linkedClientIds`), então a policy nega com o 403 genérico
 * ("peça a um gestor da agência para revisar o seu papel"), que não ajuda
 * quem teve o perfil arquivado. A autorização não muda: só **depois** de a
 * policy negar, e só para o usuário do cliente que **tem vínculo** com o
 * cliente arquivado do post, a recusa vira 404 com "Este perfil não está
 * mais ativo no sistema…" (`QUEUE_MESSAGES.portalArchivedClient`). Quem não
 * tinha vínculo continua recebendo o 403 da policy: a frase não revela a
 * ninguém de fora que o post (ou o cliente) existe. Equipe da agência fica
 * com o 403 (a frase fala em procurar a agência).
 */
export async function assertPortalCan(
  ctx: RequestContext,
  ability: 'view' | 'decide',
  post: PostRecord,
  db: DbOrTx,
): Promise<void> {
  try {
    assertCan(ctx, postPolicy, ability, post);
  } catch (error) {
    if (
      error instanceof ForbiddenError &&
      ctx.user !== null &&
      isClientUser(ctx.user) &&
      (await wasLinkedToArchivedClient(ctx.user.id, post.clientId, db))
    ) {
      throw new NotFoundError(QUEUE_MESSAGES.portalArchivedClient);
    }
    throw error;
  }
}

/** O usuário tem vínculo (`client_user`) com o cliente, e o cliente está arquivado? */
async function wasLinkedToArchivedClient(
  userId: number,
  clientId: number,
  db: DbOrTx,
): Promise<boolean> {
  const [row] = await db
    .select({ id: clientUser.id })
    .from(clientUser)
    .innerJoin(clients, eq(clients.id, clientUser.clientId))
    .where(
      and(
        eq(clientUser.userId, userId),
        eq(clientUser.clientId, clientId),
        isNotNull(clients.deletedAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}
