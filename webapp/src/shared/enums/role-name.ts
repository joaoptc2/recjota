import { defineEnum, frozenList } from './define';
import { UserType } from './user-type';

/**
 * Papéis do sistema (`../app/Support/Enums/RoleName.php`, Seção 4.2). Os
 * quatro primeiros pertencem à agência, os dois últimos ao cliente.
 */
const base = defineEnum(
  'RoleName',
  {
    Owner: 'owner',
    Admin: 'admin',
    Gestor: 'gestor',
    Criador: 'criador',
    ClientAdmin: 'client_admin',
    ClientViewer: 'client_viewer',
  },
  {
    owner: 'Proprietário',
    admin: 'Administrador',
    gestor: 'Gestor de contas',
    criador: 'Criador de conteúdo',
    client_admin: 'Aprovador do cliente',
    client_viewer: 'Visualizador do cliente',
  },
);
export type RoleName = (typeof base.values)[number];

const AGENCY_ROLES = frozenList<RoleName>(base.Owner, base.Admin, base.Gestor, base.Criador);
const CLIENT_ROLES = frozenList<RoleName>(base.ClientAdmin, base.ClientViewer);

export const RoleName = Object.freeze({
  ...base,

  userType(role: RoleName): UserType {
    return CLIENT_ROLES.includes(role) ? UserType.Client : UserType.Agency;
  },

  /** Papéis que enxergam todos os clientes da agência sem vínculo explícito. */
  seesEveryClient(role: RoleName): boolean {
    return role === base.Owner || role === base.Admin;
  },

  agencyRoles(): readonly RoleName[] {
    return AGENCY_ROLES;
  },

  clientRoles(): readonly RoleName[] {
    return CLIENT_ROLES;
  },
});
