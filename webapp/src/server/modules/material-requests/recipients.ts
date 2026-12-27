import 'server-only';
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';
import { moduleGrantedSql, rolesWithPermission } from '@/server/authz/modules';
import type { DbOrTx } from '@/server/db/client';
import { clients, clientUser, users } from '@/server/db/schema';
import { byName } from '@/server/modules/clients/queries';
import { AppModule, Permission, RoleName, UserType } from '@/shared/enums';

/**
 * Quem recebe os avisos dos pedidos de material (ESPEC-FASE-5, A-D24, A-D25 e A.5): sempre com o
 * módulo `briefings` (P-D14, `moduleGrantedSql`), ativos e não excluídos. O papel que vale é o da
 * conta (o mesmo das policies); o vínculo com o cliente diz quem alcança o cliente.
 */

export interface MaterialRecipient {
  id: number;
  name: string;
  email: string;
}

const columns = { id: users.id, name: users.name, email: users.email };
const activeUser = and(eq(users.isActive, true), isNull(users.deletedAt));

/** Papéis do portal que enviam material: `briefs.create` **e** `media.upload` (hoje, o client_admin). */
export function clientSenderRoles(): RoleName[] {
  const upload = new Set(rolesWithPermission(Permission.MediaUpload));
  return rolesWithPermission(Permission.BriefsCreate).filter(
    (role) => upload.has(role) && RoleName.userType(role) === UserType.Client,
  );
}

/**
 * Pessoas do cliente que podem enviar o material pelo portal (A-D21): usuário do cliente vinculado,
 * com papel que envia e o módulo Pedidos. Cliente arquivado: ninguém.
 */
export async function clientSendersOf(db: DbOrTx, clientId: number): Promise<MaterialRecipient[]> {
  const roles = clientSenderRoles();
  if (roles.length === 0) {
    return [];
  }
  return db
    .select(columns)
    .from(clientUser)
    .innerJoin(users, eq(users.id, clientUser.userId))
    .innerJoin(clients, and(eq(clients.id, clientUser.clientId), isNull(clients.deletedAt)))
    .where(
      and(
        eq(clientUser.clientId, clientId),
        eq(users.type, UserType.Client),
        inArray(users.role, roles),
        activeUser,
        moduleGrantedSql(users.modules, AppModule.Briefings),
      ),
    )
    .orderBy(byName(users.name), asc(users.id));
}

/**
 * A equipe avisada quando o cliente responde (A-D25): quem criou o pedido e os gestores vinculados
 * ao cliente, todos da agência e com o módulo Pedidos. Quem criou só se ainda alcança o cliente
 * (owner e admin alcançam todos; o gestor, se ainda vinculado).
 */
export async function agencyNoticeRecipients(
  db: DbOrTx,
  input: { clientId: number; createdBy: number | null },
): Promise<MaterialRecipient[]> {
  const linked = db
    .select({ userId: clientUser.userId })
    .from(clientUser)
    .where(eq(clientUser.clientId, input.clientId));
  const gestor = and(eq(users.role, RoleName.Gestor), inArray(users.id, linked));
  const creator =
    input.createdBy === null
      ? undefined
      : and(
          eq(users.id, input.createdBy),
          or(inArray(users.role, [RoleName.Owner, RoleName.Admin]), inArray(users.id, linked)),
        );
  return db
    .select(columns)
    .from(users)
    .where(
      and(
        eq(users.type, UserType.Agency),
        activeUser,
        moduleGrantedSql(users.modules, AppModule.Briefings),
        creator === undefined ? gestor : or(gestor, creator),
      ),
    )
    .orderBy(byName(users.name), asc(users.id));
}
