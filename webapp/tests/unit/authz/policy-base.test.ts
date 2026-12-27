import { describe, expect, it } from 'vitest';
import type { AuthUser } from '@/server/auth/auth-user';
import type { RequestContext } from '@/server/authz/context';
import { clientRestrictedContext, systemContext } from '@/server/authz/context';
import { permissionsFor, rolesHavePermission } from '@/server/authz/permissions';
import { postPolicy } from '@/server/authz/policies';
import {
  allows,
  allowsGlobally,
  assertCan,
  can,
  FORBIDDEN_MESSAGE,
  PORTAL_FORBIDDEN_MESSAGE,
  reachesClient,
} from '@/server/authz/policy';
import {
  invitableAgencyRoles,
  invitableRoles,
  primaryRoleLabel,
  seesEveryClient,
} from '@/server/authz/roles';
import { canAccessClient } from '@/server/authz/tenancy';
import { ForbiddenError } from '@/server/lib/errors';
import { Permission, PostStatus, RoleName, UserType } from '@/shared/enums';
import { contextExtras } from '../../helpers/unit-context';

function user(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 1,
    ulid: '01JTESTE0000000000000000AA',
    name: 'Pessoa',
    email: 'p@x.test',
    type: UserType.Agency,
    role: RoleName.Gestor,
    isActive: true,
    timezone: 'America/Sao_Paulo',
    locale: 'pt_BR',
    avatarPath: null,
    lastLoginAt: null,
    modules: null,
    ...overrides,
  };
}

function ctx(u: AuthUser, clientIds: readonly number[] | 'all'): RequestContext {
  return {
    user: u,
    roles: u.role ? [u.role] : [],
    accessibleClientIds: clientIds,
    activeClientId: null,
    system: false,
    ...contextExtras(u, clientIds),
  };
}

describe('base das policies (TenantAware)', () => {
  it('reachesClient: inativo, cliente nulo e cliente fora da lista negam', () => {
    expect(reachesClient(ctx(user(), [1, 2]), 1)).toBe(true);
    expect(reachesClient(ctx(user(), [1, 2]), 3)).toBe(false);
    expect(reachesClient(ctx(user(), [1, 2]), null)).toBe(false);
    expect(reachesClient(ctx(user({ isActive: false }), 'all'), 1)).toBe(false);
    expect(reachesClient(ctx(user(), 'all'), 99)).toBe(true);
  });

  it('allows = alcança o cliente E o papel tem a permissão', () => {
    const criador = ctx(user({ role: RoleName.Criador }), [1]);
    expect(allows(criador, Permission.PostsUpdate, 1)).toBe(true);
    expect(allows(criador, Permission.PostsPublish, 1)).toBe(false);
    expect(allows(criador, Permission.PostsUpdate, 2)).toBe(false);
  });

  it('allowsGlobally exige conta ativa; sem papel não há permissão', () => {
    expect(allowsGlobally(ctx(user(), []), Permission.PostsView)).toBe(true);
    expect(allowsGlobally(ctx(user({ isActive: false }), []), Permission.PostsView)).toBe(false);
    expect(allowsGlobally(ctx(user({ role: null }), []), Permission.PostsView)).toBe(false);
  });

  it('contexto de sistema passa; contexto do link mágico não tem usuário', () => {
    expect(allows(systemContext(), Permission.ClientsDelete, 5)).toBe(true);
    expect(canAccessClient(systemContext(), 5)).toBe(true);
    // Cliente nulo nunca é alcançado, nem pelo contexto de sistema (AUTH-076).
    expect(canAccessClient(systemContext(), null)).toBe(false);
    const magic = clientRestrictedContext(7);
    expect(canAccessClient(magic, 7)).toBe(true);
    expect(canAccessClient(magic, 8)).toBe(false);
    expect(allows(magic, Permission.PostsView, 7)).toBe(false);
  });

  it('can/assertCan chamam a ação da policy; negar lança ForbiddenError com mensagem em pt-BR', () => {
    const viewer = ctx(user({ role: RoleName.ClientViewer, type: UserType.Client }), [1]);
    const post = { clientId: 1, status: PostStatus.AwaitingClient };
    expect(can(viewer, postPolicy, 'view', post)).toBe(true);
    expect(can(viewer, postPolicy, 'decide', post)).toBe(false);
    expect(() => assertCan(viewer, postPolicy, 'decide', post)).toThrow(ForbiddenError);
    expect(() => assertCan(viewer, postPolicy, 'decide', post)).toThrow(FORBIDDEN_MESSAGE);
  });

  it('texto do 403 (ESPEC-FASE-5, P-D19): cita o módulo e diz a quem pedir; o do portal não diz "módulo" nem "permissão"', () => {
    expect(FORBIDDEN_MESSAGE).toBe(
      'Você não tem acesso a isto: a sua conta não tem permissão para esta ação, este módulo não está liberado para você ou o registro pertence a outro cliente. Se acha que deveria ter acesso, peça a quem cuida da equipe na agência para revisar o seu papel e os seus módulos.',
    );
    expect(PORTAL_FORBIDDEN_MESSAGE).toBe(
      'Você não tem acesso a esta área. Se acha que deveria ter, fale com a agência.',
    );
    expect(PORTAL_FORBIDDEN_MESSAGE.toLowerCase()).not.toMatch(/módulo|modulo|permiss/);
  });
});

describe('papéis e permissões', () => {
  it('seesEveryClient exige agência + owner/admin', () => {
    expect(seesEveryClient({ type: UserType.Agency, role: RoleName.Owner })).toBe(true);
    expect(seesEveryClient({ type: UserType.Agency, role: RoleName.Admin })).toBe(true);
    expect(seesEveryClient({ type: UserType.Agency, role: RoleName.Gestor })).toBe(false);
    expect(seesEveryClient({ type: UserType.Client, role: RoleName.Owner })).toBe(false);
    expect(seesEveryClient({ type: UserType.Agency, role: null })).toBe(false);
  });

  it('papéis convidáveis: owner só para owner; cliente só convida papéis de cliente', () => {
    expect(invitableAgencyRoles({ role: RoleName.Owner })).toEqual([
      'owner',
      'admin',
      'gestor',
      'criador',
    ]);
    expect(invitableAgencyRoles({ role: RoleName.Admin })).toEqual(['admin', 'gestor', 'criador']);
    expect(invitableRoles({ type: UserType.Client, role: RoleName.ClientAdmin })).toEqual([
      'client_admin',
      'client_viewer',
    ]);
    // Papel de agência só por owner/admin da agência, mesmo com cliente.
    expect(invitableRoles({ type: UserType.Agency, role: RoleName.Gestor })).toEqual([
      'client_admin',
      'client_viewer',
    ]);
    expect(invitableRoles({ type: UserType.Client, role: RoleName.Admin })).toEqual([
      'client_admin',
      'client_viewer',
    ]);
    expect(invitableRoles({ type: UserType.Agency, role: RoleName.Admin })).toEqual([
      'admin',
      'gestor',
      'criador',
      'client_admin',
      'client_viewer',
    ]);
  });

  it('rótulo do papel principal e permissões do papel', () => {
    expect(primaryRoleLabel({ role: RoleName.Gestor })).toBe('Gestor de contas');
    expect(primaryRoleLabel({ role: null })).toBe('Sem papel');
    expect(primaryRoleLabel({ role: null }, 'Equipe')).toBe('Equipe');
    expect(permissionsFor(null)).toEqual([]);
    expect(permissionsFor(RoleName.Owner)).toHaveLength(32);
    expect(permissionsFor(RoleName.Admin)).toHaveLength(30);
    expect(permissionsFor(RoleName.Gestor)).toHaveLength(26);
    expect(permissionsFor(RoleName.Criador)).toHaveLength(12);
    expect(permissionsFor(RoleName.ClientAdmin)).toHaveLength(11);
    expect(permissionsFor(RoleName.ClientViewer)).toHaveLength(6);
    expect(
      rolesHavePermission([RoleName.Criador, RoleName.ClientAdmin], Permission.ApprovalsDecide),
    ).toBe(true);
  });
});
