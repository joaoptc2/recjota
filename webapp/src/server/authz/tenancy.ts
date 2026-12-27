import 'server-only';
import { and, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { type DbOrTx, getDb } from '@/server/db/client';
import { clients, clientUser } from '@/server/db/schema';
import { ForbiddenError } from '@/server/lib/errors';
import type { ApprovalRole, RoleName } from '@/shared/enums';
import type { RequestContext } from './context';
import { type RoleSubject, seesEveryClient } from './roles';

/**
 * Multi-tenancy explícito (equivalente ao `ClientScope` + `TenantContext` do
 * Laravel, AUTH-072 a AUTH-086). Toda consulta de tabela com `client_id`
 * passa por `tenantScope(ctx, tabela.clientId)`:
 *
 *   db.select().from(posts).where(and(tenantScope(ctx, posts.clientId), ...))
 *   db.select().from(clients).where(tenantScope(ctx, clients.id))
 *
 * Acesso direto por ULID carrega o registro **sem** escopo e responde 403
 * pela policy (assertCan), não 404.
 */

/**
 * Clientes que o usuário alcança: `'all'` para owner/admin da agência;
 * senão os vinculados em `client_user`, sem os clientes arquivados (soft
 * delete), como `User::accessibleClientIds()` (AUTH-086, AUTH-211).
 */
export async function clientIdsFor(
  user: Pick<RoleSubject, 'type' | 'role'> & { id: number },
  db: DbOrTx = getDb(),
): Promise<readonly number[] | 'all'> {
  if (seesEveryClient(user)) {
    return 'all';
  }
  return linkedClientIds(user.id, db);
}

/** Um vínculo com cliente: o papel do vínculo e o papel na aprovação (ESPEC-FASE-5, A.6). */
export interface ClientLinkRow {
  clientId: number;
  role: RoleName;
  approvalRole: ApprovalRole | null;
  approvalEmails: boolean | null;
}

/**
 * Vínculos (com cliente não arquivado) do usuário, em ordem de vínculo, com o papel do vínculo e as
 * colunas do papel na aprovação (`client_user.approval_role`, `approval_emails`; migration 0017).
 */
export async function linkedClients(
  userId: number,
  db: DbOrTx = getDb(),
): Promise<ClientLinkRow[]> {
  return db
    .select({
      clientId: clientUser.clientId,
      role: clientUser.role,
      approvalRole: clientUser.approvalRole,
      approvalEmails: clientUser.approvalEmails,
    })
    .from(clientUser)
    .innerJoin(clients, eq(clients.id, clientUser.clientId))
    .where(and(eq(clientUser.userId, userId), isNull(clients.deletedAt)))
    .orderBy(clientUser.id);
}

/** Ids dos clientes (não arquivados) vinculados ao usuário, em ordem de vínculo. */
export async function linkedClientIds(userId: number, db: DbOrTx = getDb()): Promise<number[]> {
  const rows = await linkedClients(userId, db);
  return rows.map((row) => row.clientId);
}

/**
 * O contexto alcança o cliente? (`TenantContext::allows`, AUTH-076): nulo →
 * não; contexto de sistema ou irrestrito → sim; senão, se está na lista.
 * Não olha papel nem se a conta está ativa — isso é da policy. O cliente
 * ativo filtra listas (`tenantScope`), mas não muda o que o usuário alcança.
 */
export function canAccessClient(ctx: RequestContext, clientId: number | null | undefined): boolean {
  if (clientId === null || clientId === undefined) {
    return false;
  }
  if (ctx.system || ctx.accessibleClientIds === 'all') {
    return true;
  }
  return ctx.accessibleClientIds.includes(clientId);
}

export function assertCanAccessClient(ctx: RequestContext, clientId: number | null | undefined) {
  if (!canAccessClient(ctx, clientId)) {
    throw new ForbiddenError(undefined, { details: { clientId } });
  }
}

/**
 * Condição SQL do escopo de tenant (AUTH-079):
 * - contexto de sistema ou irrestrito → `true` (mais o filtro de cliente ativo, se houver);
 * - restrito → `coluna in (permitidos)` (mais o cliente ativo);
 * - lista vazia → `false` (nenhuma linha).
 */
export function tenantScope(ctx: RequestContext, column: AnyPgColumn): SQL {
  const conditions: SQL[] = [];
  if (!ctx.system && ctx.accessibleClientIds !== 'all') {
    if (ctx.accessibleClientIds.length === 0) {
      return sql`false`;
    }
    conditions.push(inArray(column, [...ctx.accessibleClientIds]));
  }
  if (ctx.activeClientId !== null) {
    conditions.push(eq(column, ctx.activeClientId));
  }
  if (conditions.length === 0) {
    return sql`true`;
  }
  return and(...conditions) ?? sql`true`;
}
