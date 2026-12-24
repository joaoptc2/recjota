import 'server-only';
import { aliasedTable, and, asc, desc, eq, inArray, isNull, notExists } from 'drizzle-orm';
import { isWellFormedToken } from '@/server/auth/tokens';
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
import { ApprovalStatus, RoleName, UserType } from '@/shared/enums';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';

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
 * Aprovadores do cliente: usuários do tipo cliente, ativos e não excluídos, com o papel
 * `client_admin` **no vínculo** (`client_user.role`), por nome e id
 * (APROVACAO-021, APROVACAO-107; o papel em dois lugares, APROVACAO-294).
 *
 * `forLinks: true` (quem emite links para essas pessoas, dentro da transação):
 * `FOR SHARE` nas linhas de `client_user` e `users`. "Remover acesso", "Mudar
 * papel" e a desativação mexem nessas linhas e revogam os links do e-mail na
 * mesma transação (`revokeValidLinksOfEmail`): com a trava, o envio que leu a
 * pessoa como aprovadora termina antes de a remoção revogar (e o link dele é
 * revogado junto), e o envio que chega durante a remoção espera e já não a
 * encontra. Sem ela, um link emitido no meio da remoção ficaria valendo.
 */
export async function approversOf(
  clientId: number,
  db: DbOrTx,
  options: { forLinks?: boolean } = {},
): Promise<Person[]> {
  const query = db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(clientUser)
    .innerJoin(users, eq(users.id, clientUser.userId))
    .where(
      and(
        eq(clientUser.clientId, clientId),
        eq(clientUser.role, RoleName.ClientAdmin),
        eq(users.type, UserType.Client),
        eq(users.isActive, true),
        isNull(users.deletedAt),
      ),
    )
    .orderBy(byName(users.name), asc(users.id));
  return options.forLinks === true ? query.for('share', { of: [clientUser, users] }) : query;
}

/**
 * E-mails (em minúsculas) dos aprovadores de cada cliente, com os critérios de
 * `approversOf`: a fila da agência diz, na linha do link de quem não é mais
 * aprovador, por que não há "Reemitir" (VS-02). Sem trava (só leitura da tela).
 */
export async function approverEmailsByClient(
  clientIds: readonly number[],
  db: DbOrTx,
): Promise<Map<number, Set<string>>> {
  const map = new Map<number, Set<string>>();
  if (clientIds.length === 0) {
    return map;
  }
  const rows = await db
    .select({ clientId: clientUser.clientId, email: users.email })
    .from(clientUser)
    .innerJoin(users, eq(users.id, clientUser.userId))
    .where(
      and(
        inArray(clientUser.clientId, [...clientIds]),
        eq(clientUser.role, RoleName.ClientAdmin),
        eq(users.type, UserType.Client),
        eq(users.isActive, true),
        isNull(users.deletedAt),
      ),
    );
  for (const row of rows) {
    const emails = map.get(row.clientId) ?? new Set<string>();
    emails.add(row.email.toLowerCase());
    map.set(row.clientId, emails);
  }
  return map;
}

/**
 * Clientes em que o usuário recebe o e-mail "Aprovação pendente": os
 * mesmos critérios de `approversOf` (papel `client_admin` **no vínculo**,
 * usuário do cliente; APROVACAO-294), do lado do usuário. A fila e a página
 * do post do portal só prometem "Você recebe um e-mail" a quem está aqui.
 */
export async function approvalEmailClientIds(userId: number, db: DbOrTx): Promise<Set<number>> {
  const rows = await db
    .select({ clientId: clientUser.clientId })
    .from(clientUser)
    .innerJoin(users, eq(users.id, clientUser.userId))
    .where(
      and(
        eq(clientUser.userId, userId),
        eq(clientUser.role, RoleName.ClientAdmin),
        eq(users.type, UserType.Client),
        eq(users.isActive, true),
        isNull(users.deletedAt),
      ),
    );
  return new Set(rows.map((row) => row.clientId));
}

/**
 * O usuário recebe algum push da agência? É quem está na equipe que recebe a decisão do
 * cliente (`decisionTeamOf`: gestor ou criador vinculado a um cliente não arquivado) ou quem
 * recebe o aviso "Post não publicado" do motor (passo C2 da Fase C, `notifyPostPublishFailed`:
 * os gestores do cliente; o reserva owner/admin ativo de `publishingManagers`, quando algum
 * cliente não arquivado está sem gestor ativo; e o autor do post). O botão "Avisos neste
 * aparelho" do painel só aparece para quem está aqui.
 */
export async function receivesAgencyPush(userId: number, db: DbOrTx): Promise<boolean> {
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
      ),
    )
    .limit(1);
  return author !== undefined;
}

/**
 * O usuário do cliente recebe o push "Aprovação pendente" de algum cliente
 * não arquivado? Mesmo critério de `approversOf` (papel `client_admin` **no
 * vínculo**, APROVACAO-294), do lado do usuário: o botão "Avisos neste
 * aparelho" do portal só aparece para quem está aqui. O papel global não
 * decide: com papel global client_admin e vínculo client_viewer (dado vindo
 * do Laravel), a pessoa não recebe push nenhum.
 */
export async function receivesPortalPush(userId: number, db: DbOrTx): Promise<boolean> {
  const [row] = await db
    .select({ id: clientUser.id })
    .from(clientUser)
    .innerJoin(users, eq(users.id, clientUser.userId))
    .innerJoin(clients, eq(clients.id, clientUser.clientId))
    .where(
      and(
        eq(clientUser.userId, userId),
        eq(clientUser.role, RoleName.ClientAdmin),
        eq(users.type, UserType.Client),
        eq(users.isActive, true),
        isNull(users.deletedAt),
        isNull(clients.deletedAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Quem recebe o aviso da decisão: equipe da agência ativa (não excluída) com papel `gestor`
 * ou `criador` no vínculo com o cliente; sem ninguém, ninguém (sem reserva
 * para owner/admin, APROVACAO-042).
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
      ),
    )
    .orderBy(byName(users.name), asc(users.id));
}
