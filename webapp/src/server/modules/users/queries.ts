import 'server-only';
import { and, asc, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { AuthUser } from '@/server/auth/auth-user';
import { findUsableInvitation } from '@/server/auth/tokens';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { clientPolicy, invitationPolicy, userPolicy } from '@/server/authz/policies';
import { assertCan, can, FORBIDDEN_MESSAGE } from '@/server/authz/policy';
import {
  invitableAgencyRoles,
  invitableRoles,
  primaryRoleLabel,
  RoleName,
  UserType,
} from '@/server/authz/roles';
import { getDb } from '@/server/db/client';
import { clients, clientUser, invitations, users } from '@/server/db/schema';
import { formatDate } from '@/server/lib/dates';
import { ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { memoizePerRequest } from '@/server/lib/request-memo';
import { isUlid } from '@/server/lib/ulid';
import { findClientByUlid } from '@/server/modules/clients/queries';
import { effectiveModules, moduleCeiling, modulesSignature } from '@/shared/rules/modules';
import { MODULES_TEXT, type ModulesMode } from '@/shared/schemas/users';
import {
  actorModules,
  audienceOf,
  canEditModules,
  canEditModulesOf,
  coversRole,
  invitationModulesSummary,
  inviteModuleRows,
  type ModuleAudience,
  type ModuleRow,
  moduleRows,
  modulesSummary,
  userAccessHref,
} from './module-edit';
import { canChangeRoleOf } from './role-change';
import { MESSAGES } from './rules';

/**
 * Leituras do módulo de usuários: telas públicas (convite, primeiro acesso),
 * listas de Configurações (usuários da agência, convites pendentes) e
 * "Pessoas com acesso" da página do cliente.
 */

export interface InvitationForAcceptance {
  ulid: string;
  email: string;
  /** Nome sugerido no convite (pré-preenche "Seu nome"). */
  name: string | null;
  role: RoleName;
  roleLabel: string;
  /** Nome do cliente do convite (não arquivado), para o subtítulo da tela. */
  clientName: string | null;
  expiresAt: Date;
}

/**
 * Dados da tela `/convite/[token]` (AUTH-184). Convite inexistente, aceito,
 * revogado ou vencido → `NotFoundError` (a página responde 404, AUTH-030).
 */
export async function getInvitationForAcceptance(
  plainToken: string,
): Promise<InvitationForAcceptance> {
  const invitation = await findUsableInvitation(plainToken);
  if (invitation === null) {
    throw new NotFoundError(MESSAGES.invitationNotFound);
  }
  let clientName: string | null = null;
  if (invitation.clientId !== null) {
    const [client] = await getDb()
      .select({ name: clients.name })
      .from(clients)
      .where(and(eq(clients.id, invitation.clientId), isNull(clients.deletedAt)))
      .limit(1);
    clientName = client?.name ?? null;
  }
  return {
    ulid: invitation.ulid,
    email: invitation.email,
    name: invitation.name,
    role: invitation.role,
    roleLabel: RoleName.label(invitation.role),
    clientName,
    expiresAt: invitation.expiresAt,
  };
}

/**
 * `/primeiro-acesso` está disponível? Só com a tabela `users` vazia
 * (contando excluídos, AUTH-319). Banco inacessível → `false`: o fluxo fica
 * trancado durante uma queda (falha fechada, AUTH-104).
 */
export async function isFirstAccessAvailable(): Promise<boolean> {
  return (await usersTableState()) === 'empty';
}

/**
 * Estado da tabela `users` (contando excluídos): `empty`, `populated` ou
 * `unavailable` quando o banco não responde (registrado no log).
 */
export async function usersTableState(): Promise<'empty' | 'populated' | 'unavailable'> {
  try {
    const result = await getDb().execute<{ exists: boolean }>(
      sql`select exists(select 1 from ${users}) as "exists"`,
    );
    return result.rows[0]?.exists === false ? 'empty' : 'populated';
  } catch (error) {
    logger.error(
      { err: error },
      'Não foi possível consultar o banco para liberar o primeiro acesso; o fluxo fica fechado.',
    );
    return 'unavailable';
  }
}

// ---------------------------------------------------------------------------
// Listas de Configurações e da página do cliente

export interface RoleOption {
  value: RoleName;
  label: string;
}

function roleOptions(roles: readonly RoleName[]): RoleOption[] {
  return roles.map((role) => ({ value: role, label: RoleName.label(role) }));
}

/** Papéis que o autor pode dar ao mudar o papel de alguém do tipo `type`. */
function assignableRoles(actor: AuthUser, type: UserType): readonly RoleName[] {
  const roles = type === UserType.Agency ? RoleName.agencyRoles() : RoleName.clientRoles();
  return roles.filter((role) => role !== RoleName.Owner || actor.role === RoleName.Owner);
}

/** Clientes (não arquivados) vinculados a cada usuário, numa consulta. */
async function linkedClientsByUser(userIds: readonly number[]): Promise<Map<number, number[]>> {
  const map = new Map<number, number[]>();
  if (userIds.length === 0) {
    return map;
  }
  const rows = await getDb()
    .select({ userId: clientUser.userId, clientId: clientUser.clientId })
    .from(clientUser)
    .innerJoin(clients, eq(clients.id, clientUser.clientId))
    .where(and(inArray(clientUser.userId, [...userIds]), isNull(clients.deletedAt)));
  for (const row of rows) {
    const list = map.get(row.userId) ?? [];
    list.push(row.clientId);
    map.set(row.userId, list);
  }
  return map;
}

export interface AgencyUserItem {
  ulid: string;
  name: string;
  email: string;
  role: RoleName | null;
  /** "Sem papel" quando não há papel (AUTH-059). */
  roleLabel: string;
  isActive: boolean;
  isSelf: boolean;
  /** Botão "Desativar"/"Ativar": `update` no alvo e nunca na própria linha (AUTH-186). */
  canToggle: boolean;
  /** Papéis oferecidos em "Mudar papel" (vazio = sem o controle). */
  roleOptions: RoleOption[];
  /** "Todos os módulos" ou "4 de 12 módulos" (ESPEC-FASE-5, P.5). */
  modulesSummary: string;
  /** "Editar acesso" (só para quem pode editar módulos; nunca na própria linha). */
  accessHref: string | null;
}

/**
 * "Usuários da agência" (AUTH-055, AUTH-185): só `type = agency`, por nome
 * (sem diferenciar maiúsculas e acentos), inativos incluídos, excluídos não.
 * Cada linha passa pelo `view` da UserPolicy (como `listPendingInvitations`):
 * o `viewAny` também deixa passar o gestor (`users.invite`), que só enxerga
 * quem divide cliente com ele. Hoje só Configurações (owner/admin) usa.
 */
export async function listAgencyUsers(ctx: RequestContext): Promise<AgencyUserItem[]> {
  assertCan(ctx, userPolicy, 'viewAny');
  const actor = requireContextUser(ctx);
  const rows = await getDb()
    .select({
      id: users.id,
      ulid: users.ulid,
      name: users.name,
      email: users.email,
      type: users.type,
      role: users.role,
      modules: users.modules,
      isActive: users.isActive,
    })
    .from(users)
    .where(and(eq(users.type, UserType.Agency), isNull(users.deletedAt)))
    .orderBy(sql`${users.name} collate "und-x-icu"`, asc(users.id));
  const links = await linkedClientsByUser(rows.map((row) => row.id));
  const visible = rows
    .map((row) => ({
      row,
      target: { id: row.id, type: row.type, clientIds: links.get(row.id) ?? [] },
    }))
    .filter(({ target }) => can(ctx, userPolicy, 'view', target));
  return visible.map(({ row, target }) => {
    const isSelf = row.id === actor.id;
    const manageable = can(ctx, userPolicy, 'update', target) && !isSelf;
    const ownerLocked = row.role === RoleName.Owner && actor.role !== RoleName.Owner;
    return {
      ulid: row.ulid,
      name: row.name,
      email: row.email,
      role: row.role,
      roleLabel: primaryRoleLabel(row),
      isActive: row.isActive,
      isSelf,
      canToggle: manageable,
      roleOptions:
        manageable && !ownerLocked && canChangeRoleOf(ctx, target)
          ? roleOptions(assignableRoles(actor, UserType.Agency))
          : [],
      modulesSummary: modulesSummary(row),
      accessHref: userAccessHref(ctx, { ...target, ulid: row.ulid }),
    };
  });
}

export interface PendingInvitationItem {
  ulid: string;
  name: string | null;
  email: string;
  roleLabel: string;
  clientName: string | null;
  /** Validade em `dd/mm/aaaa` no fuso de quem vê (AUTH-188). */
  expiresOn: string;
  canRevoke: boolean;
  /** Módulos escolhidos no convite ("Aprovações e Fotos"); nulo = o padrão do papel (P.5). */
  modulesSummary: string | null;
}

/**
 * Convites pendentes (AUTH-188, AUTH-219): não aceitos, não cancelados e não
 * vencidos, do mais novo para o mais antigo. Sem `clientId`, todos os que a
 * policy deixa ver (owner/admin: agência e clientes); com `clientId`, só os
 * daquele cliente.
 */
export async function listPendingInvitations(
  ctx: RequestContext,
  options: { clientId?: number } = {},
): Promise<PendingInvitationItem[]> {
  assertCan(ctx, invitationPolicy, 'viewAny');
  const viewerTimezone = ctx.user?.timezone ?? null;
  const conditions = [
    isNull(invitations.acceptedAt),
    isNull(invitations.revokedAt),
    gt(invitations.expiresAt, new Date()),
  ];
  if (options.clientId !== undefined) {
    conditions.push(eq(invitations.clientId, options.clientId));
  }
  const rows = await getDb()
    .select({
      ulid: invitations.ulid,
      name: invitations.name,
      email: invitations.email,
      role: invitations.role,
      modules: invitations.modules,
      clientId: invitations.clientId,
      expiresAt: invitations.expiresAt,
      clientName: clients.name,
    })
    .from(invitations)
    // Cliente excluído (soft delete) some do texto, como a relação nula do Laravel.
    .leftJoin(clients, and(eq(clients.id, invitations.clientId), isNull(clients.deletedAt)))
    .where(and(...conditions))
    .orderBy(desc(invitations.createdAt), desc(invitations.id));
  return rows
    .filter((row) => can(ctx, invitationPolicy, 'view', row))
    .map((row) => ({
      ulid: row.ulid,
      name: row.name,
      email: row.email,
      roleLabel: RoleName.label(row.role),
      clientName: row.clientName,
      expiresOn: formatDate(row.expiresAt, viewerTimezone),
      canRevoke: can(ctx, invitationPolicy, 'revoke', row),
      modulesSummary: invitationModulesSummary(row.role, row.modules),
    }));
}

/**
 * Módulos do convite por papel (ESPEC-FASE-5, P-D10 e P.5): quem pode escolher vê as caixas do
 * papel escolhido (marcadas com o padrão); quem não pode lê a nota de que a pessoa recebe o padrão.
 */
export interface InviteModulesOptions {
  canChoose: boolean;
  byRole: Partial<Record<RoleName, { rows: ModuleRow[]; coversRole: boolean }>>;
  /** Para quem não escolhe (o gestor): "A pessoa recebe os módulos do portal…". */
  note: string | null;
}

export interface InviteFormOptions {
  canInvite: boolean;
  roles: RoleOption[];
  /** Papel pré-selecionado (gestor na agência, AUTH-039; aprovador no cliente). */
  defaultRole: RoleName | null;
  modules: InviteModulesOptions;
}

function inviteModulesFor(ctx: RequestContext, roles: readonly RoleName[]): InviteModulesOptions {
  if (!canEditModules(ctx)) {
    return {
      canChoose: false,
      byRole: {},
      note: roles.some((role) => RoleName.userType(role) === UserType.Client)
        ? MODULES_TEXT.inviteFixedNote
        : null,
    };
  }
  const byRole: InviteModulesOptions['byRole'] = {};
  for (const role of roles) {
    if (role !== RoleName.Owner) {
      byRole[role] = {
        rows: inviteModuleRows(ctx, role),
        coversRole: coversRole(ctx, RoleName.userType(role), role),
      };
    }
  }
  return { canChoose: true, byRole, note: null };
}

/**
 * Papéis do formulário de convite (AUTH-038): em Configurações, só os de
 * agência (owner só para quem é owner); na página do cliente, os que o autor
 * pode dar naquele cliente (papel de agência só owner/admin, ARQUITETURA §5.1).
 */
export function inviteFormOptions(
  ctx: RequestContext,
  scope: { clientId: number } | 'agency',
): InviteFormOptions {
  if (!can(ctx, invitationPolicy, 'create') || ctx.user === null) {
    return {
      canInvite: false,
      roles: [],
      defaultRole: null,
      modules: { canChoose: false, byRole: {}, note: null },
    };
  }
  const actor = ctx.user;
  if (scope === 'agency') {
    const roles = invitableAgencyRoles(actor).filter((role) =>
      can(ctx, invitationPolicy, 'view', { clientId: null, role }),
    );
    return {
      canInvite: roles.length > 0,
      roles: roleOptions(roles),
      defaultRole: roles.includes(RoleName.Gestor) ? RoleName.Gestor : (roles[0] ?? null),
      modules: inviteModulesFor(ctx, roles),
    };
  }
  const roles = invitableRoles(actor).filter((role) =>
    can(ctx, invitationPolicy, 'view', { clientId: scope.clientId, role }),
  );
  return {
    canInvite: roles.length > 0,
    roles: roleOptions(roles),
    defaultRole: roles.includes(RoleName.ClientAdmin) ? RoleName.ClientAdmin : (roles[0] ?? null),
    modules: inviteModulesFor(ctx, roles),
  };
}

export interface ClientMemberItem {
  ulid: string;
  name: string;
  email: string;
  /** Rótulo do papel do vínculo (`client_user.role`; valor cru se desconhecido, AUTH-191). */
  roleLabel: string;
  isAgency: boolean;
  isActive: boolean;
  isPrimaryContact: boolean;
  isSelf: boolean;
  canUnlink: boolean;
  /** Mudar papel de usuário do cliente (aprovador ↔ visualizador); vazio = sem o controle. */
  roleOptions: RoleOption[];
  role: RoleName | null;
  /** "Todos os módulos" ou "4 de 12 módulos" (ESPEC-FASE-5, P.5; a página do cliente mostra na X2). */
  modulesSummary: string;
  /** "Editar acesso" (só para quem pode editar módulos; nunca na própria linha). */
  accessHref: string | null;
}

export interface ClientPeople {
  members: ClientMemberItem[];
  invitations: PendingInvitationItem[];
  invite: InviteFormOptions;
  canManageTeam: boolean;
  /** Equipe que pode ganhar acesso (gestor/criador ainda sem vínculo, que o autor enxerga). */
  linkable: Array<{ ulid: string; label: string }>;
}

/**
 * "Pessoas com acesso" da página do cliente (AUTH-191, AUTH-330): quem tem
 * vínculo em `client_user` (sem os excluídos), por nome, com selo de
 * desativado; convites pendentes do cliente; e o que o autor pode fazer.
 * O cliente é carregado por ULID e precisa de `view` (403 senão).
 */
export async function getClientPeople(
  ctx: RequestContext,
  clientUlid: string,
): Promise<ClientPeople> {
  const db = getDb();
  const client = await findClientByUlid(clientUlid, db);
  assertCan(ctx, clientPolicy, 'view', client);
  const actor = requireContextUser(ctx);
  const canManageTeam = can(ctx, clientPolicy, 'manageTeam', client);

  const rows = await db
    .select({
      id: users.id,
      ulid: users.ulid,
      name: users.name,
      email: users.email,
      type: users.type,
      role: users.role,
      modules: users.modules,
      isActive: users.isActive,
      linkRole: clientUser.role,
      isPrimaryContact: clientUser.isPrimaryContact,
    })
    .from(clientUser)
    .innerJoin(users, eq(users.id, clientUser.userId))
    .where(and(eq(clientUser.clientId, client.id), isNull(users.deletedAt)))
    .orderBy(sql`${users.name} collate "und-x-icu"`, asc(users.id));
  const links = await linkedClientsByUser(rows.map((row) => row.id));

  const members = rows.map((row) => {
    const target = { id: row.id, type: row.type, clientIds: links.get(row.id) ?? [] };
    const isSelf = row.id === actor.id;
    const canChangeRole = row.type === UserType.Client && !isSelf && canChangeRoleOf(ctx, target);
    return {
      ulid: row.ulid,
      name: row.name,
      email: row.email,
      roleLabel: RoleName.is(row.linkRole) ? RoleName.label(row.linkRole) : String(row.linkRole),
      isAgency: row.type === UserType.Agency,
      isActive: row.isActive,
      isPrimaryContact: row.isPrimaryContact,
      isSelf,
      canUnlink: canManageTeam && !isSelf && can(ctx, userPolicy, 'view', target),
      roleOptions: canChangeRole ? roleOptions(assignableRoles(actor, UserType.Client)) : [],
      role: row.role,
      modulesSummary: modulesSummary(row),
      accessHref: userAccessHref(ctx, { ...target, ulid: row.ulid }),
    };
  });

  let linkable: ClientPeople['linkable'] = [];
  if (canManageTeam) {
    const linkedIds = new Set(rows.map((row) => row.id));
    const candidates = await db
      .select({
        id: users.id,
        ulid: users.ulid,
        name: users.name,
        email: users.email,
        type: users.type,
        role: users.role,
      })
      .from(users)
      .where(
        and(
          eq(users.type, UserType.Agency),
          inArray(users.role, [RoleName.Gestor, RoleName.Criador]),
          isNull(users.deletedAt),
        ),
      )
      .orderBy(sql`${users.name} collate "und-x-icu"`, asc(users.id));
    const candidateLinks = await linkedClientsByUser(candidates.map((row) => row.id));
    linkable = candidates
      .filter((row) => !linkedIds.has(row.id))
      .filter((row) =>
        can(ctx, userPolicy, 'view', {
          id: row.id,
          type: row.type,
          clientIds: candidateLinks.get(row.id) ?? [],
        }),
      )
      .map((row) => ({
        ulid: row.ulid,
        label: `${row.name} · ${primaryRoleLabel(row)} · ${row.email}`,
      }));
  }

  const invite = inviteFormOptions(ctx, { clientId: client.id });
  const invitationsList = can(ctx, invitationPolicy, 'viewAny')
    ? await listPendingInvitations(ctx, { clientId: client.id })
    : [];

  return { members, invitations: invitationsList, invite, canManageTeam, linkable };
}

// ---------------------------------------------------------------------------
// "Acesso de {nome}" (ESPEC-FASE-5, P.4 e P.5; trilha P2)

export interface UserAccess {
  ulid: string;
  name: string;
  email: string;
  type: UserType;
  role: RoleName | null;
  roleLabel: string;
  isActive: boolean;
  /** Clientes vinculados (não arquivados), por nome — o cabeçalho da pessoa do cliente. */
  clientNames: string[];
  /** Rótulos da equipe ou do portal. */
  audience: ModuleAudience;
  modules: ModuleRow[];
  /** `all` = lista nula (todos que o papel permite); `custom` = lista escolhida. */
  mode: ModulesMode;
  /** Assinatura da lista gravada (`expected` do formulário: a trava otimista). */
  signature: string;
  summary: string;
  /** Pode salvar módulos (não é a própria pessoa, nem proprietário, nem sem papel). */
  canEdit: boolean;
  /** Pode escolher "Todos os módulos que o papel permite" (tem todo o teto do papel do alvo). */
  canChooseAll: boolean;
  isOwner: boolean;
  isSelf: boolean;
  /** Papéis oferecidos em "Mudar papel" (vazio = sem o controle). */
  roleOptions: RoleOption[];
}

/**
 * Dados da página `/painel/configuracoes/equipe/[ulid]` (P.4, `getUserAccess`). ULID malformado
 * ou pessoa inexistente/excluída → 404; quem não pode editar módulos de ninguém, ou não alcança a
 * pessoa (`canEditModulesOf`), → 403. A própria pessoa e o proprietário abrem a página só para ler
 * (`canEdit` falso, com o motivo na tela).
 */
export async function getUserAccess(ctx: RequestContext, targetUlid: string): Promise<UserAccess> {
  const actor = requireContextUser(ctx);
  if (!isUlid(targetUlid)) {
    throw new NotFoundError(MESSAGES.userNotFound);
  }
  const db = getDb();
  const [target] = await db
    .select({
      id: users.id,
      ulid: users.ulid,
      name: users.name,
      email: users.email,
      type: users.type,
      role: users.role,
      modules: users.modules,
      isActive: users.isActive,
    })
    .from(users)
    .where(and(eq(users.ulid, targetUlid), isNull(users.deletedAt)))
    .limit(1);
  if (target === undefined) {
    throw new NotFoundError(MESSAGES.userNotFound);
  }
  const links = await db
    .select({ clientId: clientUser.clientId, name: clients.name })
    .from(clientUser)
    .innerJoin(clients, eq(clients.id, clientUser.clientId))
    .where(and(eq(clientUser.userId, target.id), isNull(clients.deletedAt)))
    .orderBy(sql`${clients.name} collate "und-x-icu"`, asc(clients.id));
  const record = { id: target.id, type: target.type, clientIds: links.map((l) => l.clientId) };
  if (!canEditModulesOf(ctx, record)) {
    throw new ForbiddenError(FORBIDDEN_MESSAGE, { details: { action: 'viewAccess' } });
  }
  const isSelf = target.id === actor.id;
  const isOwner = target.role === RoleName.Owner;
  const actorList = actorModules(ctx);
  const actorSet = new Set(actorList);
  const ceiling = moduleCeiling(target.type, target.role);
  const manageable = !isSelf && can(ctx, userPolicy, 'update', record);
  const ownerLocked = isOwner && actor.role !== RoleName.Owner;
  return {
    ulid: target.ulid,
    name: target.name,
    email: target.email,
    type: target.type,
    role: target.role,
    roleLabel: primaryRoleLabel(target),
    isActive: target.isActive,
    clientNames: links.map((link) => link.name),
    audience: audienceOf(target.type),
    modules: moduleRows({
      type: target.type,
      role: target.role,
      checked: effectiveModules(target),
      actor: actorList,
    }),
    mode: target.modules === null || isOwner ? 'all' : 'custom',
    signature: modulesSignature(target.modules),
    summary: modulesSummary(target),
    canEdit: !isSelf && !isOwner && target.role !== null,
    canChooseAll: ceiling.every((module) => actorSet.has(module)),
    isOwner,
    isSelf,
    roleOptions:
      manageable && !ownerLocked && canChangeRoleOf(ctx, record)
        ? roleOptions(assignableRoles(actor, target.type))
        : [],
  };
}

/** `getUserAccess` uma vez por requisição (a página e o `generateMetadata` leem o mesmo). */
export const loadUserAccessPage = memoizePerRequest(getUserAccess);
