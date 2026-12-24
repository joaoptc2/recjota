import 'server-only';
import { and, asc, eq, inArray, isNull, or } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import { clients, clientUser, users } from '@/server/db/schema';
import { byName } from '@/server/modules/clients/queries';
import { RoleName, UserType } from '@/shared/enums';

/**
 * Quem recebe os avisos das Fases C e D, com as regras do Laravel:
 * `PublishingRecipients` (publicação, cota, conta e nuvem expiradas),
 * `ReportRecipients` (relatório mensal) e os owners do `SystemHealthcheck`.
 * Só usuários ativos e não excluídos (`activeUser`: no Laravel o User usa
 * SoftDeletes e o excluído some de `$client->users()`, `User::query()` e
 * `$post->author`; um importado excluído pode ter `is_active` verdadeiro).
 * Ordem por nome (ICU) e id, para os testes e o log serem estáveis.
 */

export interface Recipient {
  id: number;
  name: string;
  email: string;
  type: UserType;
}

const recipientColumns = { id: users.id, name: users.name, email: users.email, type: users.type };

/** Ativo e não excluído (soft delete). */
const activeUser = and(eq(users.isActive, true), isNull(users.deletedAt));

/**
 * Gestores da agência vinculados ao cliente (`client_user.role = gestor`,
 * tipo agência, ativos); sem nenhum — ou com o cliente arquivado ou sem
 * cliente —, owners e admins ativos da agência: um post que falhou ou uma
 * conta que expirou nunca fica sem dono (`managersForClient`, APROVACAO-162,
 * APROVACAO-171, APROVACAO-174).
 */
export async function publishingManagers(
  db: DbOrTx,
  clientId: number | null,
): Promise<Recipient[]> {
  if (clientId !== null) {
    const [client] = await db
      .select({ deletedAt: clients.deletedAt })
      .from(clients)
      .where(eq(clients.id, clientId))
      .limit(1);
    if (client !== undefined && client.deletedAt === null) {
      const managers = await db
        .select(recipientColumns)
        .from(clientUser)
        .innerJoin(users, eq(users.id, clientUser.userId))
        .where(
          and(
            eq(clientUser.clientId, clientId),
            eq(clientUser.role, RoleName.Gestor),
            eq(users.type, UserType.Agency),
            activeUser,
          ),
        )
        .orderBy(byName(users.name), asc(users.id));
      if (managers.length > 0) {
        return managers;
      }
    }
  }
  return db
    .select(recipientColumns)
    .from(users)
    .where(
      and(
        eq(users.type, UserType.Agency),
        activeUser,
        inArray(users.role, [RoleName.Owner, RoleName.Admin]),
      ),
    )
    .orderBy(byName(users.name), asc(users.id));
}

/**
 * Gestores (ou o reserva owner/admin) mais o autor do post, se ativo e ainda
 * não incluído (`managersAndAuthor`: avisos de publicado e de falha,
 * APROVACAO-162, APROVACAO-165).
 */
export async function publishingManagersAndAuthor(
  db: DbOrTx,
  clientId: number | null,
  authorId: number | null,
): Promise<Recipient[]> {
  const recipients = await publishingManagers(db, clientId);
  if (authorId === null || recipients.some((person) => person.id === authorId)) {
    return recipients;
  }
  const [author] = await db
    .select(recipientColumns)
    .from(users)
    .where(and(eq(users.id, authorId), activeUser))
    .limit(1);
  return author === undefined ? recipients : [...recipients, author];
}

/**
 * Relatório mensal (`ReportRecipients::forClient`, APROVACAO-177): ativos do
 * cliente que são aprovadores do portal (`client_admin`, tipo cliente) ou
 * gestores da agência (`gestor`, tipo agência).
 */
export async function reportRecipients(db: DbOrTx, clientId: number): Promise<Recipient[]> {
  return db
    .select(recipientColumns)
    .from(clientUser)
    .innerJoin(users, eq(users.id, clientUser.userId))
    .where(
      and(
        eq(clientUser.clientId, clientId),
        activeUser,
        or(
          and(eq(users.type, UserType.Client), eq(clientUser.role, RoleName.ClientAdmin)),
          and(eq(users.type, UserType.Agency), eq(clientUser.role, RoleName.Gestor)),
        ),
      ),
    )
    .orderBy(byName(users.name), asc(users.id));
}

/** Owners ativos da agência (admins não recebem o alerta do sistema, APROVACAO-180). */
export async function activeOwners(db: DbOrTx): Promise<Recipient[]> {
  return db
    .select(recipientColumns)
    .from(users)
    .where(and(eq(users.type, UserType.Agency), activeUser, eq(users.role, RoleName.Owner)))
    .orderBy(byName(users.name), asc(users.id));
}
