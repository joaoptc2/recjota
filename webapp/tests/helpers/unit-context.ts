import type { AuthUser } from '@/server/auth/auth-user';
import type { RequestContext } from '@/server/authz/context';
import type { ApprovalRole } from '@/shared/enums';
import { effectiveApprovalRole } from '@/shared/rules/approval-roles';
import { effectiveModules } from '@/shared/rules/modules';

/**
 * Os campos do contexto que a Fase 5 acrescentou (ESPEC-FASE-5, P.3 e A.6), calculados como o
 * `buildRequestContext` faria, para os testes unitários que montam o `RequestContext` à mão: os
 * módulos efetivos (papel ∩ `user.modules`) e o papel na aprovação por cliente (com as colunas do
 * vínculo nulas, o comportamento de hoje).
 */
export function contextExtras(
  user: AuthUser,
  clientIds: readonly number[] | 'all',
  approvalRoles: Readonly<Record<number, ApprovalRole | null>> = {},
): Pick<RequestContext, 'modules' | 'approvalRoles'> {
  const roles = new Map<number, ApprovalRole>();
  if (user.type === 'client' && clientIds !== 'all') {
    for (const clientId of clientIds) {
      const role = effectiveApprovalRole({
        accountRole: user.role,
        approvalRole: approvalRoles[clientId] ?? null,
      });
      if (role !== null) {
        roles.set(clientId, role);
      }
    }
  }
  return {
    modules: new Set(effectiveModules({ type: user.type, role: user.role, modules: user.modules })),
    approvalRoles: roles,
  };
}
