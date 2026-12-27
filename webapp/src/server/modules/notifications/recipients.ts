import 'server-only';
import { and, asc, eq, inArray, isNull, or, type SQL } from 'drizzle-orm';
import { moduleGrantedSql } from '@/server/authz/modules';
import type { DbOrTx } from '@/server/db/client';
import { clients, clientUser, users } from '@/server/db/schema';
import { byName } from '@/server/modules/clients/queries';
import { AppModule, RoleName, UserType } from '@/shared/enums';

/**
 * Quem recebe os avisos das Fases C e D, com as regras do Laravel:
 * `PublishingRecipients` (publicação, cota, conta e nuvem expiradas),
 * `ReportRecipients` (relatório mensal) e os owners do `SystemHealthcheck`.
 * Só usuários ativos e não excluídos (`activeUser`: no Laravel o User usa
 * SoftDeletes e o excluído some de `$client->users()`, `User::query()` e
 * `$post->author`; um importado excluído pode ter `is_active` verdadeiro).
 * Ordem por nome (ICU) e id, para os testes e o log serem estáveis.
 *
 * Módulos (ESPEC-FASE-5, P-D14 e A.5; trilha P2): quem não tem o módulo do aviso não recebe
 * e-mail, push nem notificação dele. O filtro passa por `moduleGrantedSql` (lista nula = o padrão
 * do papel; o proprietário tem sempre lista nula e nunca é cortado, então a reserva owner/admin
 * nunca fica vazia enquanto houver owner ativo). Publicação e cota → Calendário e posts; conta e
 * nuvem expiradas → Integrações; relatório mensal → Relatórios; orçamentos e contratos →
 * Comercial; alerta do sistema → só os owners, sem mudança.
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

/** "Tem o módulo do aviso" (sem módulo: sem filtro — só os chamadores das galerias, por enquanto). */
function withModule(module: AppModule | undefined): SQL | undefined {
  return module === undefined ? undefined : moduleGrantedSql(users.modules, module);
}

/**
 * Gestores da agência vinculados ao cliente (`client_user.role = gestor`,
 * tipo agência, ativos); sem nenhum — ou com o cliente arquivado ou sem
 * cliente —, owners e admins ativos da agência: um post que falhou ou uma
 * conta que expirou nunca fica sem dono (`managersForClient`, APROVACAO-162,
 * APROVACAO-171, APROVACAO-174).
 *
 * `module` (P-D14): só quem tem o módulo do aviso. Gestores vinculados sem o módulo contam como
 * "sem gestor" e o aviso vai para a reserva (owner/admin com o módulo; o owner nunca é cortado).
 * Os avisos das galerias ainda chamam sem módulo (trilhas G1 e G2 passam `galerias`).
 */
export async function publishingManagers(
  db: DbOrTx,
  clientId: number | null,
  module?: AppModule,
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
            withModule(module),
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
        withModule(module),
      ),
    )
    .orderBy(byName(users.name), asc(users.id));
}

/**
 * Gestores (ou o reserva owner/admin) mais o autor do post, se ativo e ainda
 * não incluído (`managersAndAuthor`: avisos de publicado e de falha,
 * APROVACAO-162, APROVACAO-165). Com `module`, o autor também precisa dele.
 */
export async function publishingManagersAndAuthor(
  db: DbOrTx,
  clientId: number | null,
  authorId: number | null,
  module?: AppModule,
): Promise<Recipient[]> {
  const recipients = await publishingManagers(db, clientId, module);
  if (authorId === null || recipients.some((person) => person.id === authorId)) {
    return recipients;
  }
  const [author] = await db
    .select(recipientColumns)
    .from(users)
    .where(and(eq(users.id, authorId), activeUser, withModule(module)))
    .limit(1);
  return author === undefined ? recipients : [...recipients, author];
}

/**
 * Relatório mensal (`ReportRecipients::forClient`, APROVACAO-177): ativos do
 * cliente que são aprovadores do portal (`client_admin`, tipo cliente) ou
 * gestores da agência (`gestor`, tipo agência) — e só com o módulo Relatórios
 * (P-D14; o portal e a tela de PDFs leem esta mesma lista para dizer quem recebe).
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
        moduleGrantedSql(users.modules, AppModule.Relatorios),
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
