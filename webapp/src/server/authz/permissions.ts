import 'server-only';
import { Permission, WebappPermission } from '@/shared/enums';
import type { RoleName } from './roles';

/**
 * Permissões e matriz por papel. A fonte é `src/shared/enums/permission.ts`,
 * idêntica a `../app/Support/Enums/Permission.php` (paridade testada contra
 * `tests/fixtures/laravel/enums.json`). Aqui só há atalhos — a matriz não é
 * redefinida.
 *
 * As permissões das áreas que só o webapp tem (galerias, comercial, financeiro) moram em
 * `src/shared/enums/webapp-permission.ts`, com matriz própria (ESPEC-FASES-2-4, A.1): o catálogo
 * do Laravel não muda. `AnyPermission` junta os dois para as policies.
 */
export { Permission, WebappPermission };

/** Permissão de qualquer catálogo: a do Laravel ou a do webapp. */
export type AnyPermission = Permission | WebappPermission;

/** Permissões do papel (nenhuma para usuário sem papel, como no Laravel). Só o catálogo do Laravel. */
export function permissionsFor(role: RoleName | null | undefined): readonly Permission[] {
  return role ? Permission.forRole(role) : [];
}

/** O papel tem a permissão? Decide pela origem: matriz do Laravel ou a do webapp. */
function roleHasPermission(role: RoleName, permission: AnyPermission): boolean {
  if (Permission.is(permission)) {
    return Permission.roleHas(role, permission);
  }
  return WebappPermission.is(permission) && WebappPermission.roleHas(role, permission);
}

/** Algum dos papéis tem a permissão? (O Laravel permitia vários papéis: as permissões somam.) */
export function rolesHavePermission(
  roles: readonly RoleName[],
  permission: AnyPermission,
): boolean {
  return roles.some((role) => roleHasPermission(role, permission));
}
