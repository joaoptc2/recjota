import 'server-only';
import { and, asc, eq, isNull, notInArray, sql } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { tenantScope } from '@/server/authz/tenancy';
import { getDb } from '@/server/db/client';
import { clients, posts, socialAccounts } from '@/server/db/schema';
import { postScopes } from '@/server/modules/posts/scopes';
import { PostStatus, type PostType } from '@/shared/enums';
import { isApprovedVersionCurrent, requiresApproval } from '@/shared/rules/post-lifecycle';

export interface DuePost {
  ulid: string;
  clientName: string;
  accountUsername: string | null;
  /** O formato: um Story some do perfil em 24 h, então não dá para conferi-lo pelo perfil. */
  type: PostType;
  status: PostStatus;
  scheduledAt: Date | null;
  caption: string | null;
}

/**
 * O que o despachante enfileiraria agora (ou assim que o lock vencer): os posts elegíveis
 * (`postScopes.eligibleForPublishing`, o mesmo escopo do `dispatchDuePosts`) de cliente não
 * arquivado, menos os com a aprovação de outra versão (que o despachante pula). Sem o filtro do
 * lock: um post travado sai quando o lock vence (15 min). Na ordem do despachante.
 *
 * Para conferir antes de religar o worker depois de restaurar um backup do banco (DEPLOY.md 8.4,
 * `cli posts:due`): o post publicado depois da hora do backup volta com o estado daquela hora
 * ("Agendado" com a data vencida) e sairia de novo.
 */
export async function listPostsDueForPublishing(
  ctx: RequestContext,
  now: Date,
  limit: number,
): Promise<{ posts: DuePost[]; truncated: boolean }> {
  const rows = await getDb()
    .select({
      ulid: posts.ulid,
      clientName: clients.name,
      accountUsername: socialAccounts.username,
      type: posts.type,
      status: posts.status,
      scheduledAt: posts.scheduledAt,
      caption: posts.caption,
      currentVersion: posts.currentVersion,
      approvedVersion: posts.approvedVersion,
      approvalStatus: posts.approvalStatus,
    })
    .from(posts)
    .innerJoin(clients, eq(clients.id, posts.clientId))
    .leftJoin(
      socialAccounts,
      and(eq(socialAccounts.id, posts.socialAccountId), isNull(socialAccounts.deletedAt)),
    )
    .where(
      and(
        tenantScope(ctx, posts.clientId),
        postScopes.notDeleted(),
        isNull(clients.deletedAt),
        postScopes.eligibleForPublishing(now),
      ),
    )
    .orderBy(sql`${posts.scheduledAt} asc nulls first`, asc(posts.id))
    .limit(limit + 1);
  const due = rows
    .filter((row) => !(requiresApproval(row) && !isApprovedVersionCurrent(row)))
    .map(({ ulid, clientName, accountUsername, type, status, scheduledAt, caption }) => ({
      ulid,
      clientName,
      accountUsername,
      type,
      status,
      scheduledAt,
      caption,
    }));
  return { posts: due.slice(0, limit), truncated: rows.length > limit };
}

/**
 * Tudo o que ainda pode sair, sem a lista do `posts:before-restore` (o banco antigo se perdeu,
 * DEPLOY.md 8.4; `cli posts:due --sem-lista`): todo post não excluído, de cliente não arquivado, que
 * não está "Publicado" nem "Cancelado" — o que o worker publicaria agora ou na data, e o que sairia
 * por uma aprovação do cliente (aguardando, em revisão, com ajustes pedidos, reprovado ou rascunho
 * reenviado; sem data, sai assim que aprovado). Restaurado de um backup, um post publicado depois
 * dele volta num desses estados.
 */
export async function listPostsThatMayStillGoOut(
  ctx: RequestContext,
  limit: number,
): Promise<{ posts: DuePost[]; truncated: boolean }> {
  const rows = await getDb()
    .select({
      ulid: posts.ulid,
      clientName: clients.name,
      accountUsername: socialAccounts.username,
      type: posts.type,
      status: posts.status,
      scheduledAt: posts.scheduledAt,
      caption: posts.caption,
    })
    .from(posts)
    .innerJoin(clients, eq(clients.id, posts.clientId))
    .leftJoin(
      socialAccounts,
      and(eq(socialAccounts.id, posts.socialAccountId), isNull(socialAccounts.deletedAt)),
    )
    .where(
      and(
        tenantScope(ctx, posts.clientId),
        postScopes.notDeleted(),
        isNull(clients.deletedAt),
        notInArray(posts.status, [PostStatus.Published, PostStatus.Canceled]),
      ),
    )
    .orderBy(sql`${posts.scheduledAt} asc nulls first`, asc(posts.id))
    .limit(limit + 1);
  return { posts: rows.slice(0, limit), truncated: rows.length > limit };
}
