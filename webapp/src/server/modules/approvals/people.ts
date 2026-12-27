import 'server-only';
import { and, asc, eq, gte, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { DbOrTx } from '@/server/db/client';
import {
  activityLog,
  approvalGuests,
  clients,
  clientUser,
  comments,
  MorphType,
  users,
} from '@/server/db/schema';
import { byName } from '@/server/modules/clients/queries';
import {
  AppModule,
  type ApprovalLinkAccess,
  ApprovalRole,
  type RoleName,
  UserType,
} from '@/shared/enums';
import {
  effectiveApprovalEmails,
  effectiveApprovalRole,
  linkAccessFor,
  mergeApprovalPeople,
  narrowerAccess,
} from '@/shared/rules/approval-roles';
import { MODULE_DEPENDENCIES } from '@/shared/rules/modules';
import { revokeValidLinksOfEmail } from './links';

/**
 * Pessoas da aprovação de um cliente (ESPEC-FASE-5, A-D1 a A-D10; trilha A1): quem recebe o
 * pedido, com que acesso, quem é lembrado e quem decide pelo link. Substitui `approversOf`.
 *
 * - **Com conta** (`client_user` + `users`): usuário do tipo cliente, ativo e não excluído,
 *   vinculado ao cliente. Papel efetivo por `effectiveApprovalRole` com o papel **do vínculo**
 *   (`client_user.role`) como teto — o mesmo papel que escolhia os destinatários antes da Fase 5
 *   (APROVACAO-294): com as colunas novas nulas, o `client_admin` do vínculo decide e recebe
 *   e-mail; o `client_viewer` revisa sem e-mail. Módulo: a conta precisa do módulo `aprovacoes`
 *   (com a dependência `conteudo`, como `moduleGrantedSql`; lista nula = todos) para receber e
 *   decidir (A.6 item 5).
 * - **Sem conta** (`approval_guests`, não removidas): papel e "recebe e-mail" da própria linha;
 *   sem módulos.
 * - **A conta vence** a pessoa sem conta de mesmo e-mail (A-D8): a leitura a ignora (`shadowed`).
 *
 * `forLinks: true` (quem emite links, decide pelo link ou lembra, dentro da transação) trava
 * `FOR SHARE`, **nesta ordem** (A.8, revisão adversarial): as linhas de `users` (por id), depois
 * as de `client_user` (por id) e por fim as de `approval_guests` (por id). É a ordem de
 * `changeUserRole` (grava `users` e depois `client_user`) e de `setUserModules` (trava `users`):
 * travar `client_user` antes de `users` fazia impasse (40P01) com a troca de papel. Quem muda uma
 * pessoa (papel, remoção, módulos, desativação) trava a linha `FOR UPDATE` e revoga os links do
 * e-mail na mesma transação: o envio que leu a pessoa termina antes (e o link novo cai junto), e o
 * que chega depois já lê o estado novo.
 */

export type ApprovalPersonKind = 'member' | 'guest';

export interface ApprovalPerson {
  kind: ApprovalPersonKind;
  /** Usuário da conta (só `member`). */
  userId: number | null;
  /** Linha de `approval_guests` (só `guest`). */
  guestId: number | null;
  /** ULID da conta ou da pessoa sem conta: o que a tela e os formulários usam. */
  ulid: string;
  name: string;
  email: string;
  phone: string | null;
  /** Papel efetivo (A-D3). */
  role: ApprovalRole;
  /** O papel gravado: `null` = padrão derivado da conta (só `member`). */
  chosenRole: ApprovalRole | null;
  /** Recebe os e-mails da aprovação (efetivo, A-D3). */
  receivesEmail: boolean;
  /** O que está gravado: `null` = padrão (só `member`). */
  chosenReceivesEmail: boolean | null;
  /** A conta tem o módulo Aprovações (sem conta: sempre). */
  hasApprovalsModule: boolean;
  /** Papel do vínculo (só `member`): o teto do papel (o visualizador nunca decide). */
  accountRole: RoleName | null;
}

export interface ApprovalPeople {
  people: ApprovalPerson[];
  /** Pessoas sem conta com o e-mail de uma conta do cliente: ignoradas (A-D8). */
  shadowed: ApprovalPerson[];
}

/** A lista de módulos (nula = todos) dá Aprovações (com a dependência), como `moduleGrantedSql`. */
export function grantsApprovals(modules: readonly string[] | null): boolean {
  if (modules === null) {
    return true;
  }
  const required = [AppModule.Aprovacoes, ...(MODULE_DEPENDENCIES[AppModule.Aprovacoes] ?? [])];
  return required.every((module) => modules.includes(module));
}

interface MemberRow {
  userId: number;
  ulid: string;
  name: string;
  email: string;
  modules: string[] | null;
  linkRole: RoleName;
  approvalRole: ApprovalRole | null;
  approvalEmails: boolean | null;
}

type GuestRow = typeof approvalGuests.$inferSelect;

function memberPerson(row: MemberRow): ApprovalPerson | null {
  const role = effectiveApprovalRole({
    accountRole: row.linkRole,
    approvalRole: row.approvalRole,
  });
  if (role === null) {
    return null;
  }
  return {
    kind: 'member',
    userId: row.userId,
    guestId: null,
    ulid: row.ulid,
    name: row.name,
    email: row.email,
    phone: null,
    role,
    chosenRole: row.approvalRole,
    receivesEmail: effectiveApprovalEmails({
      accountRole: row.linkRole,
      approvalEmails: row.approvalEmails,
    }),
    chosenReceivesEmail: row.approvalEmails,
    hasApprovalsModule: grantsApprovals(row.modules),
    accountRole: row.linkRole,
  };
}

function guestPerson(row: GuestRow): ApprovalPerson {
  return {
    kind: 'guest',
    userId: null,
    guestId: row.id,
    ulid: row.ulid,
    name: row.name,
    email: row.email,
    phone: row.phone,
    role: row.role,
    chosenRole: row.role,
    receivesEmail: row.receivesEmail,
    chosenReceivesEmail: row.receivesEmail,
    hasApprovalsModule: true,
    accountRole: null,
  };
}

const memberColumns = {
  userId: users.id,
  ulid: users.ulid,
  name: users.name,
  email: users.email,
  modules: users.modules,
  linkRole: clientUser.role,
  approvalRole: clientUser.approvalRole,
  approvalEmails: clientUser.approvalEmails,
  clientId: clientUser.clientId,
};

function activeClientMember() {
  return and(eq(users.type, UserType.Client), eq(users.isActive, true), isNull(users.deletedAt));
}

/**
 * Trava as pessoas do cliente na ordem global (A.8): `users` → `client_user` →
 * `approval_guests`, cada uma por id crescente. Devolve os ids travados.
 */
async function lockPeople(
  db: DbOrTx,
  clientId: number,
): Promise<{ userIds: number[]; guestIds: number[] }> {
  const lockedUsers = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(clientUser, and(eq(clientUser.userId, users.id), eq(clientUser.clientId, clientId)))
    .where(activeClientMember())
    .orderBy(asc(users.id))
    .for('share', { of: [users] });
  const userIds = lockedUsers.map((row) => row.id);
  if (userIds.length > 0) {
    await db
      .select({ id: clientUser.id })
      .from(clientUser)
      .where(and(eq(clientUser.clientId, clientId), inArray(clientUser.userId, userIds)))
      .orderBy(asc(clientUser.id))
      .for('share');
  }
  const lockedGuests = await db
    .select({ id: approvalGuests.id })
    .from(approvalGuests)
    .where(and(eq(approvalGuests.clientId, clientId), isNull(approvalGuests.removedAt)))
    .orderBy(asc(approvalGuests.id))
    .for('share');
  return { userIds, guestIds: lockedGuests.map((row) => row.id) };
}

/**
 * As pessoas da aprovação do cliente, com conta primeiro (por nome) e depois sem conta (por nome).
 * Ver o comentário do módulo para `forLinks`.
 */
export async function approvalPeopleOf(
  clientId: number,
  db: DbOrTx,
  options: { forLinks?: boolean } = {},
): Promise<ApprovalPeople> {
  const locked = options.forLinks === true ? await lockPeople(db, clientId) : null;
  if (locked !== null && locked.userIds.length === 0 && locked.guestIds.length === 0) {
    return { people: [], shadowed: [] };
  }
  const memberRows =
    locked !== null && locked.userIds.length === 0
      ? []
      : await db
          .select(memberColumns)
          .from(clientUser)
          .innerJoin(users, eq(users.id, clientUser.userId))
          .where(
            and(
              eq(clientUser.clientId, clientId),
              activeClientMember(),
              locked === null ? undefined : inArray(users.id, locked.userIds),
            ),
          )
          .orderBy(byName(users.name), asc(users.id));
  const guestRows =
    locked !== null && locked.guestIds.length === 0
      ? []
      : await db
          .select()
          .from(approvalGuests)
          .where(
            and(
              eq(approvalGuests.clientId, clientId),
              isNull(approvalGuests.removedAt),
              locked === null ? undefined : inArray(approvalGuests.id, locked.guestIds),
            ),
          )
          .orderBy(byName(approvalGuests.name), asc(approvalGuests.id));
  return assemble(memberRows, guestRows);
}

function assemble(
  memberRows: readonly MemberRow[],
  guestRows: readonly GuestRow[],
): ApprovalPeople {
  const members = memberRows
    .map(memberPerson)
    .filter((person): person is ApprovalPerson => person !== null);
  const guests = guestRows.map(guestPerson);
  const merged = mergeApprovalPeople(members, guests);
  return { people: [...merged.members, ...merged.guests], shadowed: merged.shadowed };
}

/** As pessoas da aprovação de vários clientes (telas: fila, portal), sem trava. */
export async function approvalPeopleByClient(
  clientIds: readonly number[],
  db: DbOrTx,
): Promise<Map<number, ApprovalPeople>> {
  const map = new Map<number, ApprovalPeople>();
  if (clientIds.length === 0) {
    return map;
  }
  const ids = [...new Set(clientIds)];
  const memberRows = await db
    .select(memberColumns)
    .from(clientUser)
    .innerJoin(users, eq(users.id, clientUser.userId))
    .where(and(inArray(clientUser.clientId, ids), activeClientMember()))
    .orderBy(byName(users.name), asc(users.id));
  const guestRows = await db
    .select()
    .from(approvalGuests)
    .where(and(inArray(approvalGuests.clientId, ids), isNull(approvalGuests.removedAt)))
    .orderBy(byName(approvalGuests.name), asc(approvalGuests.id));
  for (const id of ids) {
    map.set(
      id,
      assemble(
        memberRows.filter((row) => row.clientId === id),
        guestRows.filter((row) => row.clientId === id),
      ),
    );
  }
  return map;
}

/** Quem recebe o pedido por e-mail (com link): recebe e-mail e, com conta, tem o módulo (A.6). */
export function emailRecipients(people: readonly ApprovalPerson[]): ApprovalPerson[] {
  return people.filter((person) => person.receivesEmail && person.hasApprovalsModule);
}

/** Decide de verdade: papel Decide e, com conta, o módulo Aprovações (A.6 item 5). */
export function isEffectiveDecider(person: ApprovalPerson): boolean {
  return person.role === ApprovalRole.Decider && person.hasApprovalsModule;
}

/** A pessoa pelo e-mail (sem diferenciar maiúsculas), ou `undefined`. */
export function personByEmail(
  people: readonly ApprovalPerson[],
  email: string,
): ApprovalPerson | undefined {
  const wanted = email.toLowerCase();
  return people.find((person) => person.email.toLowerCase() === wanted);
}

/** O acesso que o link de cada pessoa leva agora: o do papel; sem o módulo, nenhum (`null`). */
export function personLinkAccess(person: ApprovalPerson | undefined): ApprovalLinkAccess | null {
  if (person === undefined || !person.hasApprovalsModule) {
    return null;
  }
  return linkAccessFor(person.role);
}

/**
 * O acesso que vale agora para um link: com e-mail, o menor entre o gravado e o do papel atual
 * da pessoa (que saiu ou perdeu o módulo: só ver); sem e-mail (avulso ou só com nome), o gravado.
 */
export function currentLinkAccess(
  link: { access: ApprovalLinkAccess; recipientEmail: string | null },
  people: readonly ApprovalPerson[],
): ApprovalLinkAccess {
  if (link.recipientEmail === null) {
    return link.access;
  }
  return narrowerAccess(link.access, personLinkAccess(personByEmail(people, link.recipientEmail)));
}

/**
 * "Comentários de revisores (N)" (A-D11) por post: comentários não internos da **versão atual**
 * escritos por quem revisa o cliente — com conta (pelo e-mail do usuário) ou sem conta (pelo
 * `guest_email` do comentário pelo link, trilha V). Comentário da agência ou de quem decide não
 * conta.
 */
export async function reviewerCommentCounts(
  db: DbOrTx,
  postList: readonly { id: number; clientId: number; currentVersion: number }[],
  peopleByClient: ReadonlyMap<number, readonly ApprovalPerson[]>,
): Promise<Map<number, number>> {
  const counts = new Map<number, number>(postList.map((post) => [post.id, 0]));
  if (postList.length === 0) {
    return counts;
  }
  const byId = new Map(postList.map((post) => [post.id, post]));
  const rows = await db
    .select({
      postId: comments.commentableId,
      postVersion: comments.postVersion,
      guestEmail: comments.guestEmail,
      userEmail: users.email,
      userType: users.type,
    })
    .from(comments)
    .leftJoin(users, eq(users.id, comments.userId))
    .where(
      and(
        eq(comments.commentableType, MorphType.Post),
        inArray(comments.commentableId, [...byId.keys()]),
        eq(comments.isInternal, false),
        isNull(comments.deletedAt),
      ),
    );
  for (const row of rows) {
    const post = byId.get(row.postId);
    if (post === undefined || row.postVersion !== post.currentVersion) {
      continue;
    }
    const email =
      row.userEmail !== null
        ? row.userType === UserType.Client
          ? row.userEmail
          : null
        : row.guestEmail;
    if (email === null) {
      continue;
    }
    const person = personByEmail(peopleByClient.get(post.clientId) ?? [], email);
    if (person?.role === ApprovalRole.Reviewer) {
      counts.set(post.id, (counts.get(post.id) ?? 0) + 1);
    }
  }
  return counts;
}

/** Nomes de quem decide (com o módulo), na ordem da lista (a faixa do revisor no portal). */
export function deciderNames(people: readonly ApprovalPerson[]): string[] {
  return people.filter(isEffectiveDecider).map((person) => person.name);
}

// ---------------------------------------------------------------------------
// Para a X1: exportação LGPD e guarda de restauração

export interface ApprovalPeopleExportRow {
  tipo: 'com_conta' | 'sem_conta';
  ulid: string;
  nome: string;
  email: string;
  telefone: string | null;
  papel: ApprovalRole | null;
  papel_efetivo: ApprovalRole | null;
  recebe_email: boolean | null;
  removida_em: string | null;
}

/**
 * Linhas de `pessoas_da_aprovacao.json` (FA.7; a X1 põe no .zip): as contas vinculadas (com o
 * papel gravado e o efetivo) e as pessoas sem conta, **inclusive as removidas** (provam quem
 * decidiu).
 */
export async function exportApprovalPeopleRows(
  db: DbOrTx,
  clientId: number,
): Promise<ApprovalPeopleExportRow[]> {
  const members = await db
    .select({ ...memberColumns, type: users.type })
    .from(clientUser)
    .innerJoin(users, eq(users.id, clientUser.userId))
    .where(and(eq(clientUser.clientId, clientId), eq(users.type, UserType.Client)))
    .orderBy(asc(clientUser.id));
  const guests = await db
    .select()
    .from(approvalGuests)
    .where(eq(approvalGuests.clientId, clientId))
    .orderBy(asc(approvalGuests.id));
  return [
    ...members.map(
      (row): ApprovalPeopleExportRow => ({
        tipo: 'com_conta',
        ulid: row.ulid,
        nome: row.name,
        email: row.email,
        telefone: null,
        papel: row.approvalRole,
        papel_efetivo: effectiveApprovalRole({
          accountRole: row.linkRole,
          approvalRole: row.approvalRole,
        }),
        recebe_email: row.approvalEmails,
        removida_em: null,
      }),
    ),
    ...guests.map(
      (row): ApprovalPeopleExportRow => ({
        tipo: 'sem_conta',
        ulid: row.ulid,
        nome: row.name,
        email: row.email,
        telefone: row.phone,
        papel: row.role,
        papel_efetivo: row.role,
        recebe_email: row.receivesEmail,
        removida_em: row.removedAt?.toISOString() ?? null,
      }),
    ),
  ];
}

export interface ApprovalPeopleRevocations {
  /** ULIDs das pessoas sem conta removidas depois do ponto. */
  approvalGuests: string[];
  /** `ULID da pessoa:ULID do cliente:papel no ponto:papel atual` (só rebaixamentos). */
  approvalRoleChanges: string[];
}

const ROLE_RANK: Readonly<Record<ApprovalRole, number>> = Object.freeze({
  follower: 0,
  reviewer: 1,
  decider: 2,
});

/**
 * O que a guarda de restauração precisa reaplicar depois de voltar o banco a um ponto (FA.7, X1):
 * as pessoas sem conta removidas depois de `since` e os rebaixamentos de papel feitos depois dele
 * (do `approval_role_changed`: o papel no ponto é o "antes" do primeiro evento depois do ponto; o
 * atual, o "depois" do último). Subir de papel não entra (não revoga nada).
 */
export async function collectApprovalPeopleRevocations(
  db: DbOrTx,
  since: Date,
): Promise<ApprovalPeopleRevocations> {
  const removed = await db
    .select({ ulid: approvalGuests.ulid })
    .from(approvalGuests)
    .where(and(isNotNull(approvalGuests.removedAt), gte(approvalGuests.removedAt, since)))
    .orderBy(asc(approvalGuests.id));
  const events = await db
    .select({ properties: activityLog.properties, createdAt: activityLog.createdAt })
    .from(activityLog)
    .where(
      and(
        eq(activityLog.event, APPROVAL_ROLE_CHANGED_EVENT),
        eq(activityLog.subjectType, MorphType.User),
        gte(activityLog.createdAt, since),
      ),
    )
    .orderBy(asc(activityLog.createdAt), asc(activityLog.id));
  const changes = new Map<string, { before: ApprovalRole; after: ApprovalRole }>();
  for (const event of events) {
    const props = event.properties as Record<string, unknown> | null;
    const person = typeof props?.user_ulid === 'string' ? props.user_ulid : null;
    const client = typeof props?.client_ulid === 'string' ? props.client_ulid : null;
    const before = parseRole(props?.old_effective_role);
    const after = parseRole(props?.effective_role);
    if (person === null || client === null || before === null || after === null) {
      continue;
    }
    const key = `${person}:${client}`;
    const known = changes.get(key);
    changes.set(key, { before: known?.before ?? before, after });
  }
  const roleChanges: string[] = [];
  for (const [key, change] of changes) {
    if (ROLE_RANK[change.after] < ROLE_RANK[change.before]) {
      roleChanges.push(`${key}:${change.before}:${change.after}`);
    }
  }
  return { approvalGuests: removed.map((row) => row.ulid), approvalRoleChanges: roleChanges };
}

function parseRole(value: unknown): ApprovalRole | null {
  return typeof value === 'string' && (ApprovalRole.values as readonly string[]).includes(value)
    ? (value as ApprovalRole)
    : null;
}

/** Evento de auditoria da troca de papel na aprovação (A1). */
export const APPROVAL_ROLE_CHANGED_EVENT = 'approval_role_changed';

/**
 * Reaplica, depois da restauração, o que `collectApprovalPeopleRevocations` guardou: remove de
 * novo as pessoas sem conta (e revoga os links do e-mail delas no cliente) e rebaixa de novo os
 * papéis (gravando o papel atual em `client_user.approval_role` e revogando os links). Devolve
 * quantas linhas mudaram. Rodar duas vezes não muda nada na segunda.
 */
export async function reapplyApprovalPeopleRevocations(
  db: DbOrTx,
  list: ApprovalPeopleRevocations,
  now: Date = new Date(),
): Promise<number> {
  let changed = 0;
  for (const ulid of list.approvalGuests) {
    const [guest] = await db
      .update(approvalGuests)
      .set({ removedAt: now })
      .where(and(eq(approvalGuests.ulid, ulid), isNull(approvalGuests.removedAt)))
      .returning({ email: approvalGuests.email, clientId: approvalGuests.clientId });
    if (guest !== undefined) {
      changed += 1;
      await revokeValidLinksOfEmail(db, { email: guest.email, clientIds: [guest.clientId], now });
    }
  }
  for (const entry of list.approvalRoleChanges) {
    const [userUlid, clientUlid, , current] = entry.split(':');
    const role = parseRole(current);
    if (userUlid === undefined || clientUlid === undefined || role === null) {
      continue;
    }
    const [row] = await db
      .select({
        id: clientUser.id,
        clientId: clientUser.clientId,
        email: users.email,
        linkRole: clientUser.role,
        approvalRole: clientUser.approvalRole,
      })
      .from(clientUser)
      .innerJoin(users, eq(users.id, clientUser.userId))
      .innerJoin(clients, eq(clients.id, clientUser.clientId))
      .where(and(eq(users.ulid, userUlid), eq(clients.ulid, clientUlid)))
      .limit(1);
    if (row === undefined) {
      continue;
    }
    const effective = effectiveApprovalRole({
      accountRole: row.linkRole,
      approvalRole: row.approvalRole,
    });
    if (effective !== null && ROLE_RANK[effective] <= ROLE_RANK[role]) {
      continue;
    }
    await db
      .update(clientUser)
      .set({ approvalRole: role, updatedAt: now })
      .where(eq(clientUser.id, row.id));
    await revokeValidLinksOfEmail(db, { email: row.email, clientIds: [row.clientId], now });
    changed += 1;
  }
  return changed;
}
