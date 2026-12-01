import 'server-only';
import { cache } from 'react';
import type { AuthUser } from '@/server/auth/auth-user';
import { requireUser } from '@/server/auth/current-user';
import { type DbOrTx, getDb } from '@/server/db/client';
import { ForbiddenError } from '@/server/lib/errors';
import { isClientUser, type RoleName, rolesOf } from './roles';
import { canAccessClient, clientIdsFor } from './tenancy';

/**
 * Contexto de quem age, passado a todo caso de uso (`(ctx, input)`) e a toda
 * policy. Equivale ao `TenantContext` + usuário autenticado do Laravel.
 *
 * - `accessibleClientIds`: `'all'` para owner/admin da agência; senão os
 *   clientes vinculados (lista vazia = não enxerga nada).
 * - `activeClientId`: filtro de cliente ativo. Usuário do cliente com
 *   exatamente 1 cliente fica travado nele (AUTH-084).
 * - `system`: contexto de jobs e scripts (`systemContext()`), irrestrito e
 *   **sempre explícito** — no Laravel, requisição sem usuário era irrestrita
 *   por padrão; aqui não existe contexto implícito.
 */
export interface RequestContext {
  readonly user: AuthUser | null;
  readonly roles: readonly RoleName[];
  readonly accessibleClientIds: readonly number[] | 'all';
  readonly activeClientId: number | null;
  readonly system: boolean;
}

/** Monta o contexto do usuário (consulta os vínculos com clientes). */
export async function buildRequestContext(
  user: AuthUser,
  db: DbOrTx = getDb(),
): Promise<RequestContext> {
  const accessibleClientIds = await clientIdsFor(user, db);
  const first = accessibleClientIds === 'all' ? undefined : accessibleClientIds[0];
  const activeClientId =
    isClientUser(user) &&
    accessibleClientIds !== 'all' &&
    accessibleClientIds.length === 1 &&
    first !== undefined
      ? first
      : null;
  return Object.freeze({
    user,
    roles: rolesOf(user),
    accessibleClientIds:
      accessibleClientIds === 'all' ? 'all' : Object.freeze([...accessibleClientIds]),
    activeClientId,
    system: false,
  });
}

/**
 * Contexto do usuário logado nesta requisição (memoizado por requisição).
 * Sem sessão válida, redireciona para o login (ver `requireUser`).
 */
export const getRequestContext = cache(async (): Promise<RequestContext> => {
  const user = await requireUser();
  return buildRequestContext(user);
});

const SYSTEM_CONTEXT: RequestContext = Object.freeze({
  user: null,
  roles: Object.freeze([]) as readonly RoleName[],
  accessibleClientIds: 'all',
  activeClientId: null,
  system: true,
});

/**
 * Contexto de sistema para jobs do worker e scripts de CLI: alcança todos os
 * clientes e passa nas checagens de cliente/permissão das policies
 * (equivalente ao `withoutRestriction` do Laravel, AUTH-077).
 */
export function systemContext(): RequestContext {
  return SYSTEM_CONTEXT;
}

/**
 * Contexto travado num único cliente e sem usuário — o link mágico de
 * aprovação (`restrictToClient`, AUTH-075). As policies negam (não há
 * usuário); o caso de uso confere o próprio link.
 */
export function clientRestrictedContext(clientId: number): RequestContext {
  return Object.freeze({
    user: null,
    roles: Object.freeze([]) as readonly RoleName[],
    accessibleClientIds: Object.freeze([clientId]),
    activeClientId: null,
    system: false,
  });
}

/**
 * Aplica o filtro de "cliente ativo" escolhido na interface. O cliente
 * precisa estar ao alcance do contexto.
 */
export function withActiveClient(ctx: RequestContext, clientId: number | null): RequestContext {
  if (clientId !== null && !canAccessClient(ctx, clientId)) {
    throw new ForbiddenError(undefined, { details: { clientId } });
  }
  return Object.freeze({ ...ctx, activeClientId: clientId });
}

/** O contexto tem usuário? (Para casos de uso que exigem alguém logado.) */
export function requireContextUser(ctx: RequestContext): AuthUser {
  if (ctx.user === null) {
    throw new ForbiddenError();
  }
  return ctx.user;
}
