import 'server-only';
import { Permission } from '@/shared/enums';
import type { RoleName } from './roles';

/**
 * Permissões e matriz por papel. A fonte é `src/shared/enums/permission.ts`,
 * idêntica a `../app/Support/Enums/Permission.php` (paridade testada contra
 * `tests/fixtures/laravel/enums.json`). Aqui só há atalhos — a matriz não é
 * redefinida.
 */
export { Permission };

/** Permissões do papel (nenhuma para usuário sem papel, como no Laravel). */
export function permissionsFor(role: RoleName | null | undefined): readonly Permission[] {
  return role ? Permission.forRole(role) : [];
}

/** Algum dos papéis tem a permissão? (O Laravel permitia vários papéis: as permissões somam.) */
export function rolesHavePermission(roles: readonly RoleName[], permission: Permission): boolean {
  return roles.some((role) => Permission.roleHas(role, permission));
}
