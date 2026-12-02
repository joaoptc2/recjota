import 'server-only';
import { RoleName, UserType } from '@/shared/enums';

/**
 * Papéis e tipos de usuário. A fonte é `src/shared/enums/role-name.ts`
 * (`../app/Support/Enums/RoleName.php`); aqui ficam os atalhos que o Laravel
 * tinha no model User (`seesEveryClient`, `isAgency`, `primaryRole`).
 */
export { RoleName, UserType };

export interface RoleSubject {
  type: UserType;
  role: RoleName | null;
}

export function isAgencyUser(user: Pick<RoleSubject, 'type'>): boolean {
  return user.type === UserType.Agency;
}

export function isClientUser(user: Pick<RoleSubject, 'type'>): boolean {
  return user.type === UserType.Client;
}

/**
 * Owner e admin **da agência** enxergam todos os clientes sem vínculo
 * explícito (AUTH-070). Usuário do tipo cliente com papel owner/admin não
 * enxerga (AUTH-217).
 */
export function seesEveryClient(user: RoleSubject): boolean {
  return isAgencyUser(user) && user.role !== null && RoleName.seesEveryClient(user.role);
}

/** Papéis do usuário (o webapp guarda um só, em `users.role`). */
export function rolesOf(user: Pick<RoleSubject, 'role'>): readonly RoleName[] {
  return user.role === null ? [] : [user.role];
}

/**
 * Rótulo do papel principal (AUTH-059): "Sem papel" na lista de
 * Configurações; o menu lateral passa `fallback = 'Equipe'`.
 */
export function primaryRoleLabel(user: Pick<RoleSubject, 'role'>, fallback = 'Sem papel'): string {
  return user.role === null ? fallback : RoleName.label(user.role);
}

/**
 * Papéis de agência que o usuário pode convidar pela tela de Configurações
 * (AUTH-038): owner, admin, gestor, criador, nessa ordem; `owner` só para
 * quem é owner.
 */
export function invitableAgencyRoles(actor: Pick<RoleSubject, 'role'>): readonly RoleName[] {
  return RoleName.agencyRoles().filter(
    (role) => role !== RoleName.Owner || actor.role === RoleName.Owner,
  );
}

/**
 * Todos os papéis que o usuário pode dar num convite (o que a tela oferece):
 * owner/admin da agência convidam papéis de agência (owner só por owner) e
 * de cliente; os demais (gestor, client_admin) só convidam papéis de cliente
 * — papel de agência é decisão de owner/admin, mesmo com cliente no convite
 * (decisão do webapp, docs/ARQUITETURA.md seção 5.1). O caso de uso
 * `inviteUser` confere de novo pela policy (403).
 */
export function invitableRoles(actor: RoleSubject): readonly RoleName[] {
  if (!seesEveryClient(actor)) {
    return RoleName.clientRoles();
  }
  return [...invitableAgencyRoles(actor), ...RoleName.clientRoles()];
}
