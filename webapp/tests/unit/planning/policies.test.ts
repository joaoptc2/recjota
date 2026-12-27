import { describe, expect, it } from 'vitest';
import type { AuthUser } from '@/server/auth/auth-user';
import type { RequestContext } from '@/server/authz/context';
import {
  briefPolicy,
  calendarEventPolicy,
  campaignPolicy,
  taskPolicy,
} from '@/server/authz/policies';
import { can } from '@/server/authz/policy';
import { RoleName, UserType } from '@/shared/enums';
import { contextExtras } from '../../helpers/unit-context';

/**
 * Policies de tarefas, campanhas, briefings e eventos (POSTS-154 a POSTS-157,
 * POSTS-159, POSTS-160): a matriz de papéis do Laravel e o `allows` (usuário
 * ativo + alcança o cliente + permissão) / `allowsGlobally` (ativo +
 * permissão, sem olhar cliente).
 */

const OWN = 10;
const OTHER = 20;

function contextFor(
  role: RoleName | null,
  options: { active?: boolean; type?: UserType } = {},
): RequestContext {
  const type = options.type ?? (role === null ? UserType.Agency : RoleName.userType(role));
  const user: AuthUser = {
    id: 1,
    ulid: '01JTESTE0000000000000000AA',
    name: 'Pessoa',
    email: 'p@x.test',
    type,
    role,
    isActive: options.active ?? true,
    timezone: 'America/Sao_Paulo',
    locale: 'pt_BR',
    avatarPath: null,
    lastLoginAt: null,
    modules: null,
  };
  const all = role === RoleName.Owner || role === RoleName.Admin;
  const accessibleClientIds = all ? 'all' : [OWN];
  return {
    user,
    roles: role === null ? [] : [role],
    accessibleClientIds,
    activeClientId: null,
    system: false,
    ...contextExtras(user, accessibleClientIds),
  };
}

const ROLES = [
  RoleName.Owner,
  RoleName.Admin,
  RoleName.Gestor,
  RoleName.Criador,
  RoleName.ClientAdmin,
  RoleName.ClientViewer,
] as const;

type Row = Record<(typeof ROLES)[number], boolean>;

/** `{ papel: permitido }` para uma checagem. */
function matrix(check: (ctx: RequestContext) => boolean): Row {
  return Object.fromEntries(ROLES.map((role) => [role, check(contextFor(role))])) as Row;
}

const own = { clientId: OWN };
const other = { clientId: OTHER };

describe('TaskPolicy (POSTS-154)', () => {
  it('ver: tasks.view (owner, admin, gestor, criador); criar, editar, excluir: tasks.manage (os mesmos)', () => {
    const agency = {
      owner: true,
      admin: true,
      gestor: true,
      criador: true,
      client_admin: false,
      client_viewer: false,
    };
    expect(matrix((ctx) => can(ctx, taskPolicy, 'viewAny'))).toEqual(agency);
    expect(matrix((ctx) => can(ctx, taskPolicy, 'view', own))).toEqual(agency);
    expect(matrix((ctx) => can(ctx, taskPolicy, 'create'))).toEqual(agency);
    expect(matrix((ctx) => can(ctx, taskPolicy, 'update', own))).toEqual(agency);
    expect(matrix((ctx) => can(ctx, taskPolicy, 'delete', own))).toEqual(agency);
  });

  it('cliente que a pessoa não alcança: nega view/update mesmo com a permissão; owner/admin alcançam todos', () => {
    expect(matrix((ctx) => can(ctx, taskPolicy, 'update', other))).toEqual({
      owner: true,
      admin: true,
      gestor: false,
      criador: false,
      client_admin: false,
      client_viewer: false,
    });
  });
});

describe('CampaignPolicy (POSTS-155)', () => {
  it('ver: posts.view (todos); criar, editar, excluir: campaigns.manage (owner, admin, gestor)', () => {
    const everyone = {
      owner: true,
      admin: true,
      gestor: true,
      criador: true,
      client_admin: true,
      client_viewer: true,
    };
    const managers = {
      owner: true,
      admin: true,
      gestor: true,
      criador: false,
      client_admin: false,
      client_viewer: false,
    };
    // A lista de campanhas (tela da agência) exige o módulo Campanhas (ESPEC-FASE-5, P-D6), que
    // não existe no portal: os papéis do cliente não abrem a lista (nunca abriram, a tela é do
    // painel); o rótulo da campanha (`view`) continua para todos.
    expect(matrix((ctx) => can(ctx, campaignPolicy, 'viewAny'))).toEqual({
      ...everyone,
      client_admin: false,
      client_viewer: false,
    });
    expect(matrix((ctx) => can(ctx, campaignPolicy, 'view', own))).toEqual(everyone);
    expect(matrix((ctx) => can(ctx, campaignPolicy, 'create'))).toEqual(managers);
    expect(matrix((ctx) => can(ctx, campaignPolicy, 'update', own))).toEqual(managers);
    expect(matrix((ctx) => can(ctx, campaignPolicy, 'delete', own))).toEqual(managers);
  });
});

describe('BriefPolicy (POSTS-156)', () => {
  it('ver: briefs.view (todos); criar: briefs.create (owner, admin, gestor, client_admin); gerir: briefs.manage (owner, admin, gestor)', () => {
    expect(matrix((ctx) => can(ctx, briefPolicy, 'viewAny'))).toEqual({
      owner: true,
      admin: true,
      gestor: true,
      criador: true,
      client_admin: true,
      client_viewer: true,
    });
    expect(matrix((ctx) => can(ctx, briefPolicy, 'create'))).toEqual({
      owner: true,
      admin: true,
      gestor: true,
      criador: false,
      client_admin: true,
      client_viewer: false,
    });
    expect(matrix((ctx) => can(ctx, briefPolicy, 'update', own))).toEqual({
      owner: true,
      admin: true,
      gestor: true,
      criador: false,
      client_admin: false,
      client_viewer: false,
    });
  });
});

describe('CalendarEventPolicy (POSTS-157)', () => {
  it('ver: posts.view (todos); criar, editar, excluir: calendar.manage (owner, admin, gestor)', () => {
    const managers = {
      owner: true,
      admin: true,
      gestor: true,
      criador: false,
      client_admin: false,
      client_viewer: false,
    };
    expect(matrix((ctx) => can(ctx, calendarEventPolicy, 'view', own))).toEqual({
      owner: true,
      admin: true,
      gestor: true,
      criador: true,
      client_admin: true,
      client_viewer: true,
    });
    expect(matrix((ctx) => can(ctx, calendarEventPolicy, 'create'))).toEqual(managers);
    expect(matrix((ctx) => can(ctx, calendarEventPolicy, 'update', own))).toEqual(managers);
    expect(matrix((ctx) => can(ctx, calendarEventPolicy, 'delete', own))).toEqual(managers);
    expect(can(contextFor(RoleName.Gestor), calendarEventPolicy, 'update', other)).toBe(false);
  });
});

describe('allows e allowsGlobally (POSTS-160)', () => {
  it('conta desativada não pode nada; sem papel não pode nada; criar não olha o cliente', () => {
    const inactive = contextFor(RoleName.Gestor, { active: false });
    for (const policy of [taskPolicy, campaignPolicy, briefPolicy, calendarEventPolicy] as const) {
      expect(can(inactive, policy, 'viewAny')).toBe(false);
      expect(can(inactive, policy, 'create')).toBe(false);
      expect(can(inactive, policy, 'update', own)).toBe(false);
      expect(can(contextFor(null), policy, 'viewAny')).toBe(false);
    }
    // `create` é global (allowsGlobally): o gestor de outro cliente passa; quem cria confere
    // o cliente à parte (o `update` com o cliente, nos casos de uso).
    const gestorOfOther: RequestContext = {
      ...contextFor(RoleName.Gestor),
      accessibleClientIds: [OTHER],
    };
    expect(can(gestorOfOther, taskPolicy, 'create')).toBe(true);
    expect(can(gestorOfOther, taskPolicy, 'update', own)).toBe(false);
  });
});
