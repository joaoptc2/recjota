import 'server-only';
import { cache } from 'react';
import type { AuthUser } from '@/server/auth/auth-user';
import { requireUser } from '@/server/auth/current-user';
import { type DbOrTx, getDb } from '@/server/db/client';
import { ForbiddenError } from '@/server/lib/errors';
import type { AppModule, ApprovalRole } from '@/shared/enums';
import { effectiveApprovalRole } from '@/shared/rules/approval-roles';
import { effectiveModules } from '@/shared/rules/modules';
import { isClientUser, type RoleName, rolesOf, seesEveryClient } from './roles';
import { canAccessClient, linkedClients } from './tenancy';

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
 * - `modules` (ESPEC-FASE-5, P.3): os módulos que a pessoa abre agora (papel ∩ módulos,
 *   `effectiveModules`); `'all'` só no `systemContext()`; conjunto vazio no
 *   `clientRestrictedContext()` (o link público é a credencial e não passa por módulo).
 * - `approvalRoles` (A.6): o papel efetivo na aprovação por cliente vinculado, para o usuário do
 *   cliente (`effectiveApprovalRole` com o papel **global** da conta como teto, o mesmo que decide
 *   hoje); vazio para a agência, o sistema e o link.
 */
export interface RequestContext {
  readonly user: AuthUser | null;
  readonly roles: readonly RoleName[];
  readonly accessibleClientIds: readonly number[] | 'all';
  readonly activeClientId: number | null;
  readonly system: boolean;
  readonly modules: ReadonlySet<AppModule> | 'all';
  readonly approvalRoles: ReadonlyMap<number, ApprovalRole>;
}

const NO_MODULES: ReadonlySet<AppModule> = Object.freeze(new Set<AppModule>());
const NO_APPROVAL_ROLES: ReadonlyMap<number, ApprovalRole> = Object.freeze(
  new Map<number, ApprovalRole>(),
);

/** Monta o contexto do usuário (consulta os vínculos com clientes). */
export async function buildRequestContext(
  user: AuthUser,
  db: DbOrTx = getDb(),
): Promise<RequestContext> {
  const links = seesEveryClient(user) ? null : await linkedClients(user.id, db);
  const accessibleClientIds = links === null ? 'all' : links.map((link) => link.clientId);
  const first = accessibleClientIds === 'all' ? undefined : accessibleClientIds[0];
  const approvalRoles = new Map<number, ApprovalRole>();
  if (isClientUser(user) && links !== null) {
    for (const link of links) {
      const role = effectiveApprovalRole({
        accountRole: user.role,
        approvalRole: link.approvalRole,
      });
      if (role !== null) {
        approvalRoles.set(link.clientId, role);
      }
    }
  }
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
    modules: Object.freeze(
      new Set(effectiveModules({ type: user.type, role: user.role, modules: user.modules })),
    ),
    approvalRoles: Object.freeze(approvalRoles),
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
  modules: 'all',
  approvalRoles: NO_APPROVAL_ROLES,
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
    modules: NO_MODULES,
    approvalRoles: NO_APPROVAL_ROLES,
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
