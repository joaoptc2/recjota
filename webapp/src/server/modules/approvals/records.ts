import 'server-only';
import { aliasedTable, and, asc, desc, eq, inArray, isNull, notExists, or } from 'drizzle-orm';
import { isWellFormedToken } from '@/server/auth/tokens';
import { moduleGrantedSql } from '@/server/authz/modules';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  approvalLinks,
  approvals,
  clientSettings,
  clients,
  clientUser,
  posts,
  users,
} from '@/server/db/schema';
import { sha256Hex } from '@/server/lib/crypto';
import { NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { byName } from '@/server/modules/clients/queries';
import { AppModule, ApprovalStatus, RoleName, UserType } from '@/shared/enums';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import {
  type ApprovalPerson,
  approvalPeopleByClient,
  approvalPeopleOf,
  emailRecipients,
  isEffectiveDecider,
} from './people';

/**
 * Leituras do módulo de aprovação. Pedidos e links são carregados **sem**
 * escopo de tenant: quem chama já tem o post (autorizado pela policy) ou o
 * link (resolvido pelo hash do token, que é a própria credencial do
 * visitante, APROVACAO-032).
 */

export type ApprovalRow = typeof approvals.$inferSelect;
export type ApprovalLinkRow = typeof approvalLinks.$inferSelect;
export type ClientSettingsRow = typeof clientSettings.$inferSelect;

export interface Person {
  id: number;
  name: string;
  email: string;
}

/** SHA-256 em hex do token em claro: o que a coluna `approval_links.token` guarda. */
export function hashMagicToken(token: string): string {
  return sha256Hex(token);
}

/**
 * Link pelo token da URL, ou `null`. Token malformado (lixo na URL) nem
 * consulta o banco; a comparação é por igualdade do hash no SQL
 * (Adaptações para a VPS, item 20).
 */
export async function findLinkByToken(
  token: string,
  db: DbOrTx = getDb(),
): Promise<ApprovalLinkRow | null> {
  if (!isWellFormedToken(token)) {
    return null;
  }
  const [row] = await db
    .select()
    .from(approvalLinks)
    .where(eq(approvalLinks.token, hashMagicToken(token)))
    .limit(1);
  return row ?? null;
}

/** Link por id, travado para atualização (dentro da transação da decisão). */
export async function lockLinkById(id: number, tx: DbOrTx): Promise<ApprovalLinkRow> {
  const [row] = await tx
    .select()
    .from(approvalLinks)
    .where(eq(approvalLinks.id, id))
    .limit(1)
    .for('update');
  if (row === undefined) {
    throw new NotFoundError(APPROVAL_MESSAGES.linkNotFound);
  }
  return row;
}

/** Link por ULID (telas da agência). Malformado ou inexistente → 404. */
export async function findLinkByUlid(
  ulid: string,
  db: DbOrTx = getDb(),
  options: { forUpdate?: boolean } = {},
): Promise<ApprovalLinkRow> {
  if (!isUlid(ulid)) {
    throw new NotFoundError(APPROVAL_MESSAGES.linkNotFound);
  }
  const query = db.select().from(approvalLinks).where(eq(approvalLinks.ulid, ulid)).limit(1);
  const [row] = options.forUpdate ? await query.for('update') : await query;
  if (row === undefined) {
    throw new NotFoundError(APPROVAL_MESSAGES.linkNotFound);
  }
  return row;
}

/**
 * Pedido pendente do post **para a versão informada** (a atual): é o que a
 * decisão e o reenvio procuram (APROVACAO-018, APROVACAO-078).
 */
export async function findPendingApproval(
  postId: number,
  version: number,
  db: DbOrTx,
  options: { forUpdate?: boolean } = {},
): Promise<ApprovalRow | null> {
  const query = db
    .select()
    .from(approvals)
    .where(
      and(
        eq(approvals.postId, postId),
        eq(approvals.postVersion, version),
        eq(approvals.status, ApprovalStatus.Pending),
      ),
    )
    .orderBy(desc(approvals.requestedAt), desc(approvals.id))
    .limit(1);
  const [row] = options.forUpdate ? await query.for('update') : await query;
  return row ?? null;
}

/** Pedidos do post, do mais recente para o mais antigo (`Post::approvals()`, APROVACAO-016). */
export async function approvalsOfPost(postId: number, db: DbOrTx = getDb()) {
  return db
    .select()
    .from(approvals)
    .where(eq(approvals.postId, postId))
    .orderBy(desc(approvals.requestedAt), desc(approvals.id));
}

/** Configuração de aprovação do cliente, ou `null` (os padrões valem, APROVACAO-208). */
export async function settingsOfClient(
  clientId: number,
  db: DbOrTx,
): Promise<ClientSettingsRow | null> {
  const [row] = await db
    .select()
    .from(clientSettings)
    .where(eq(clientSettings.clientId, clientId))
    .limit(1);
  return row ?? null;
}

/** Nome e fuso do cliente (inclusive arquivado: o e-mail da decisão não pode quebrar, APROVACAO-321). */
export async function clientBasics(clientId: number, db: DbOrTx) {
  const [row] = await db
    .select({
      id: clients.id,
      ulid: clients.ulid,
      name: clients.name,
      timezone: clients.timezone,
      deletedAt: clients.deletedAt,
    })
    .from(clients)
    .where(eq(clients.id, clientId))
    .limit(1);
  if (row === undefined) {
    throw new NotFoundError();
  }
  return row;
}

/**
 * Aprovadores do cliente **com conta** que recebem o pedido com link para decidir: as pessoas da
 * aprovação (`approvalPeopleOf`, ESPEC-FASE-5, trilha A1) com papel efetivo Decide, "Recebe
 * e-mail" e o módulo Aprovações, por nome e id. Com as colunas novas nulas, é o que sempre foi:
 * usuário do tipo cliente, ativo, não excluído, com `client_admin` **no vínculo**
 * (APROVACAO-021, APROVACAO-107, APROVACAO-294). A pessoa sem conta não entra (não tem usuário):
 * quem envia usa `approvalPeopleOf`. `forLinks: true` trava como `approvalPeopleOf` (A.8:
 * `users` → `client_user` → `approval_guests`, `FOR SHARE`).
 */
export async function approversOf(
  clientId: number,
  db: DbOrTx,
  options: { forLinks?: boolean } = {},
): Promise<Person[]> {
  const { people } = await approvalPeopleOf(clientId, db, options);
  return emailRecipients(people)
    .filter((person) => person.userId !== null && isEffectiveDecider(person))
    .map((person) => ({ id: person.userId ?? 0, name: person.name, email: person.email }));
}

/**
 * Pessoas da aprovação de cada cliente, para as linhas de "Links enviados" (fila da agência): a
 * linha do link de quem saiu, ou de quem perdeu o módulo, diz por que não há "Reemitir" (VS-02;
 * A.6 item 5). Sem trava (só leitura da tela).
 */
export async function linkPeopleByClient(
  clientIds: readonly number[],
  db: DbOrTx,
): Promise<Map<number, ApprovalPerson[]>> {
  const byClient = await approvalPeopleByClient(clientIds, db);
  return new Map([...byClient].map(([clientId, value]) => [clientId, value.people]));
}

/**
 * Clientes em que o usuário recebe os e-mails da aprovação (qualquer papel, com "Recebe e-mail" e
 * o módulo Aprovações; A-D3, A.6): a fila e a página do post do portal só prometem "Você recebe
 * um e-mail" a quem está aqui. Com as colunas nulas, é o `client_admin` do vínculo (APROVACAO-294).
 */
export async function approvalEmailClientIds(userId: number, db: DbOrTx): Promise<Set<number>> {
  const links = await db
    .select({ clientId: clientUser.clientId })
    .from(clientUser)
    .where(eq(clientUser.userId, userId));
  const clientIds = links.map((row) => row.clientId);
  const byClient = await approvalPeopleByClient(clientIds, db);
  const result = new Set<number>();
  for (const [clientId, value] of byClient) {
    const me = value.people.find((person) => person.userId === userId);
    if (me?.receivesEmail && me.hasApprovalsModule) {
      result.add(clientId);
    }
  }
  return result;
}

/**
 * O usuário recebe algum push da agência? É quem está na equipe que recebe a decisão do
 * cliente (`decisionTeamOf`: gestor ou criador vinculado a um cliente não arquivado) ou quem
 * recebe o aviso "Post não publicado" do motor (passo C2 da Fase C, `notifyPostPublishFailed`:
 * os gestores do cliente; o reserva owner/admin ativo de `publishingManagers`, quando algum
 * cliente não arquivado está sem gestor ativo; e o autor do post). O botão "Avisos neste
 * aparelho" do painel só aparece para quem está aqui. Cada caminho exige o módulo do aviso
 * (ESPEC-FASE-5, A.5 e P-D14): Aprovações para a decisão, Calendário e posts para a falha de
 * publicação (o gestor sem o módulo conta como "sem gestor", como em `publishingManagers`).
 */
export async function receivesAgencyPush(userId: number, db: DbOrTx): Promise<boolean> {
  // Equipe da decisão (gestor ou criador com o módulo Aprovações) ou gestor do aviso de falha de
  // publicação (com Calendário e posts): ESPEC-FASE-5, A.5 e P-D14.
  const [team] = await db
    .select({ id: clientUser.id })
    .from(clientUser)
    .innerJoin(users, eq(users.id, clientUser.userId))
    .innerJoin(clients, eq(clients.id, clientUser.clientId))
    .where(
      and(
        eq(clientUser.userId, userId),
        inArray(clientUser.role, [RoleName.Gestor, RoleName.Criador]),
        eq(users.type, UserType.Agency),
        eq(users.isActive, true),
        isNull(users.deletedAt),
        isNull(clients.deletedAt),
        or(
          moduleGrantedSql(users.modules, AppModule.Aprovacoes),
          and(
            eq(clientUser.role, RoleName.Gestor),
            moduleGrantedSql(users.modules, AppModule.Conteudo),
          ),
        ),
      ),
    )
    .limit(1);
  if (team !== undefined) {
    return true;
  }
  // Reserva da falha de publicação: owner e admin ativos da agência, só enquanto houver um
  // cliente não arquivado sem gestor ativo — é o único caso em que `publishingManagers` os
  // chama (havendo gestor, o aviso vai só para ele e o autor).
  const [reserve] = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.id, userId),
        inArray(users.role, [RoleName.Owner, RoleName.Admin]),
        eq(users.type, UserType.Agency),
        eq(users.isActive, true),
        isNull(users.deletedAt),
        moduleGrantedSql(users.modules, AppModule.Conteudo),
      ),
    )
    .limit(1);
  if (reserve !== undefined) {
    const managerUser = aliasedTable(users, 'manager_user');
    const [unmanaged] = await db
      .select({ id: clients.id })
      .from(clients)
      .where(
        and(
          isNull(clients.deletedAt),
          notExists(
            db
              .select({ id: clientUser.id })
              .from(clientUser)
              .innerJoin(managerUser, eq(managerUser.id, clientUser.userId))
              .where(
                and(
                  eq(clientUser.clientId, clients.id),
                  eq(clientUser.role, RoleName.Gestor),
                  eq(managerUser.type, UserType.Agency),
                  eq(managerUser.isActive, true),
                  isNull(managerUser.deletedAt),
                  // Gestor sem o módulo conta como "sem gestor" (P2, `publishingManagers`).
                  moduleGrantedSql(managerUser.modules, AppModule.Conteudo),
                ),
              ),
          ),
        ),
      )
      .limit(1);
    if (unmanaged !== undefined) {
      return true;
    }
  }
  // Autor de um post (não excluído) de cliente não arquivado: recebe a falha dele.
  const [author] = await db
    .select({ id: posts.id })
    .from(posts)
    .innerJoin(users, eq(users.id, posts.createdBy))
    .innerJoin(clients, eq(clients.id, posts.clientId))
    .where(
      and(
        eq(posts.createdBy, userId),
        isNull(posts.deletedAt),
        eq(users.type, UserType.Agency),
        eq(users.isActive, true),
        isNull(users.deletedAt),
        isNull(clients.deletedAt),
        moduleGrantedSql(users.modules, AppModule.Conteudo),
      ),
    )
    .limit(1);
  return author !== undefined;
}

/**
 * O usuário do cliente recebe o push "Aprovação pendente" de algum cliente não arquivado? Só quem
 * decide (papel efetivo Decide), recebe e-mail e tem o módulo Aprovações (A-D4, A.6 item 4), pelo
 * papel do **vínculo** (APROVACAO-294): o botão "Avisos neste aparelho" do portal só aparece para
 * quem está aqui. Com as colunas nulas, é o `client_admin` do vínculo; o papel global não decide
 * (papel global client_admin com vínculo client_viewer, dado vindo do Laravel, não recebe push).
 */
export async function receivesPortalPush(userId: number, db: DbOrTx): Promise<boolean> {
  const links = await db
    .select({ clientId: clientUser.clientId })
    .from(clientUser)
    .innerJoin(clients, eq(clients.id, clientUser.clientId))
    .where(and(eq(clientUser.userId, userId), isNull(clients.deletedAt)));
  const byClient = await approvalPeopleByClient(
    links.map((row) => row.clientId),
    db,
  );
  for (const value of byClient.values()) {
    const me = value.people.find((person) => person.userId === userId);
    if (me?.receivesEmail && isEffectiveDecider(me)) {
      return true;
    }
  }
  return false;
}

/**
 * Quem recebe o aviso da decisão: equipe da agência ativa (não excluída) com papel `gestor`
 * ou `criador` no vínculo com o cliente e o módulo Aprovações (`ApprovalDecided` é do módulo
 * `aprovacoes`, ESPEC-FASE-5 A.5 e P-D14); sem ninguém, ninguém (sem reserva para owner/admin,
 * APROVACAO-042).
 */
export async function decisionTeamOf(clientId: number, db: DbOrTx): Promise<Person[]> {
  return db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(clientUser)
    .innerJoin(users, eq(users.id, clientUser.userId))
    .where(
      and(
        eq(clientUser.clientId, clientId),
        inArray(clientUser.role, [RoleName.Gestor, RoleName.Criador]),
        eq(users.type, UserType.Agency),
        eq(users.isActive, true),
        isNull(users.deletedAt),
        moduleGrantedSql(users.modules, AppModule.Aprovacoes),
      ),
    )
    .orderBy(byName(users.name), asc(users.id));
}
