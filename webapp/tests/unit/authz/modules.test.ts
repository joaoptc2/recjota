import { describe, expect, it } from 'vitest';
import type { AuthUser } from '@/server/auth/auth-user';
import type { RequestContext } from '@/server/authz/context';
import { clientRestrictedContext, systemContext } from '@/server/authz/context';
import {
  hasFullCeiling,
  hasModule,
  moduleAllows,
  PERMISSION_MODULE,
  rolesWithPermission,
} from '@/server/authz/modules';
import type { AnyPermission } from '@/server/authz/permissions';
import {
  approvalPolicy,
  campaignPolicy,
  clientPolicy,
  galleryPolicy,
  mediaAssetPolicy,
  postPolicy,
} from '@/server/authz/policies';
import { allows, allowsGlobally, can, hasPermission } from '@/server/authz/policy';
import {
  AppModule,
  Permission,
  PostStatus,
  RoleName,
  UserType,
  WebappPermission,
} from '@/shared/enums';
import { MODULE_AUDIENCE } from '@/shared/rules/modules';
import { contextExtras } from '../../helpers/unit-context';

/** `PERMISSION_MODULE` e o ponto único `hasPermission` com módulo e área (ESPEC-FASE-5, P-D5). */

const ALL_PERMISSIONS: AnyPermission[] = [...Permission.values, ...WebappPermission.values];
const CLIENT = 10;

function ctx(
  role: RoleName,
  modules: readonly AppModule[] | null = null,
  approvalRoles: Record<number, 'decider' | 'reviewer' | 'follower' | null> = {},
): RequestContext {
  const user: AuthUser = {
    id: 1,
    ulid: '01JTESTE0000000000000000AA',
    name: 'Pessoa',
    email: 'p@x.test',
    type: RoleName.userType(role),
    role,
    isActive: true,
    timezone: 'America/Sao_Paulo',
    locale: 'pt_BR',
    avatarPath: null,
    lastLoginAt: null,
    modules,
  };
  const clientIds = RoleName.seesEveryClient(role) ? ('all' as const) : [CLIENT];
  return {
    user,
    roles: [role],
    accessibleClientIds: clientIds,
    activeClientId: null,
    system: false,
    ...contextExtras(user, clientIds, approvalRoles),
  };
}

/** A chamada sem as sobrecargas (para percorrer o catálogo inteiro). */
const check = hasPermission as (c: RequestContext, p: AnyPermission, area?: AppModule) => boolean;

describe('PERMISSION_MODULE (P-D5)', () => {
  it('toda permissão (Laravel 32 + webapp 17) tem regra', () => {
    expect(Permission.values).toHaveLength(32);
    expect(WebappPermission.values).toHaveLength(17);
    expect(Object.keys(PERMISSION_MODULE).sort()).toEqual([...ALL_PERMISSIONS].sort());
  });

  it('só clients.view e media.view são base', () => {
    expect(ALL_PERMISSIONS.filter((p) => PERMISSION_MODULE[p] === 'base')).toEqual([
      'clients.view',
      'media.view',
    ]);
  });

  it('as 7 compartilhadas, exatas, com as áreas da A.3', () => {
    const shared = Object.fromEntries(
      ALL_PERMISSIONS.flatMap((p) => {
        const rule = PERMISSION_MODULE[p];
        return Array.isArray(rule) ? [[p, rule]] : [];
      }),
    );
    expect(shared).toEqual({
      'clients.create': ['clientes', 'comercial'],
      'clients.manage_team': ['clientes', 'comercial'],
      'approvals.decide': ['aprovacoes', 'galerias'],
      'media.upload': ['biblioteca', 'conteudo', 'galerias', 'briefings'],
      'comments.create': ['conteudo', 'galerias'],
      'users.invite': ['configuracoes', 'clientes'],
      'users.manage': ['configuracoes', 'clientes'],
    });
  });

  it('as 4 permissões da Fase 5 têm módulo (galerias e conteudo)', () => {
    expect(PERMISSION_MODULE['galleries.purge']).toBe('galerias');
    expect(PERMISSION_MODULE['compliance.check']).toBe('conteudo');
    expect(PERMISSION_MODULE['consents.view']).toBe('conteudo');
    expect(PERMISSION_MODULE['consents.manage']).toBe('conteudo');
  });

  it('rolesWithPermission segue as matrizes', () => {
    expect(rolesWithPermission(Permission.ApprovalsDecide)).toEqual([
      'owner',
      'admin',
      'client_admin',
    ]);
    expect(rolesWithPermission(WebappPermission.GalleriesPurge)).toEqual(['owner', 'admin']);
  });
});

describe('hasPermission com módulo e área', () => {
  it('módulos nulos: igual ao papel (nada muda para quem usa hoje)', () => {
    const gestor = ctx(RoleName.Gestor);
    expect(hasPermission(gestor, Permission.PostsView)).toBe(true);
    expect(hasPermission(gestor, WebappPermission.FinanceReceivables)).toBe(true);
    expect(hasPermission(gestor, Permission.SettingsManage)).toBe(false);
  });

  it('o módulo corta: gestor sem Financeiro perde o a receber; sem Calendário, os posts', () => {
    const gestor = ctx(RoleName.Gestor, [AppModule.Galerias]);
    expect(hasPermission(gestor, WebappPermission.FinanceReceivables)).toBe(false);
    expect(hasPermission(gestor, Permission.PostsView)).toBe(false);
    expect(hasPermission(gestor, WebappPermission.GalleriesView)).toBe(true);
    // Base não corta.
    expect(hasPermission(gestor, Permission.ClientsView)).toBe(true);
    expect(hasPermission(gestor, Permission.MediaView)).toBe(true);
  });

  it('o módulo nunca dá o que o papel não dá', () => {
    const criador = ctx(RoleName.Criador, [AppModule.Conteudo, AppModule.Configuracoes]);
    expect(hasPermission(criador, Permission.SettingsManage)).toBe(false);
    expect(hasPermission(criador, Permission.PostsPublish)).toBe(false);
  });

  it('compartilhada: decide pela área; sem área (ou fora da lista) lança', () => {
    const aprovador = ctx(RoleName.ClientAdmin, [AppModule.Conteudo, AppModule.Galerias]);
    expect(hasPermission(aprovador, Permission.ApprovalsDecide, AppModule.Galerias)).toBe(true);
    expect(hasPermission(aprovador, Permission.ApprovalsDecide, AppModule.Aprovacoes)).toBe(false);
    expect(() => check(aprovador, Permission.ApprovalsDecide)).toThrow(/precisa da área/);
    expect(() => check(aprovador, Permission.ApprovalsDecide, AppModule.Biblioteca)).toThrow(
      /precisa da área/,
    );
    expect(() => moduleAllows(aprovador, Permission.MediaUpload)).toThrow(/media.upload/);
  });

  it('sistema passa em tudo; o contexto do link não tem papel nem módulo', () => {
    for (const permission of ALL_PERMISSIONS) {
      const rule = PERMISSION_MODULE[permission];
      const area = Array.isArray(rule) ? rule[0] : undefined;
      expect(check(systemContext(), permission, area), permission).toBe(true);
      expect(check(clientRestrictedContext(CLIENT), permission, area), permission).toBe(false);
    }
    expect(hasModule(systemContext(), AppModule.Configuracoes)).toBe(true);
    expect(hasModule(clientRestrictedContext(CLIENT), AppModule.Conteudo)).toBe(false);
  });

  it('allows e allowsGlobally repassam a área', () => {
    const aprovador = ctx(RoleName.ClientAdmin, [AppModule.Conteudo, AppModule.Galerias]);
    expect(allows(aprovador, Permission.CommentsCreate, CLIENT, AppModule.Galerias)).toBe(true);
    expect(allows(aprovador, Permission.CommentsCreate, CLIENT + 1, AppModule.Galerias)).toBe(
      false,
    );
    expect(allowsGlobally(aprovador, Permission.MediaUpload, AppModule.Briefings)).toBe(false);
    expect(allowsGlobally(aprovador, Permission.MediaUpload, AppModule.Galerias)).toBe(true);
  });

  it('hasFullCeiling: só com todos os módulos do teto do papel', () => {
    expect(hasFullCeiling(ctx(RoleName.Admin))).toBe(true);
    expect(hasFullCeiling(ctx(RoleName.Owner, [AppModule.Galerias]))).toBe(true);
    const restrito = ctx(
      RoleName.Admin,
      AppModule.values.filter((m) => m !== AppModule.Financeiro),
    );
    expect(hasFullCeiling(restrito)).toBe(false);
    expect(hasFullCeiling(systemContext())).toBe(true);
    expect(hasFullCeiling(clientRestrictedContext(CLIENT))).toBe(false);
  });
});

describe('áreas que entram por permissão de base ou de outro módulo (P-D6)', () => {
  const post = { clientId: CLIENT, status: PostStatus.AwaitingClient };

  it('Clientes: viewAny e open exigem o módulo; view continua base (o nome em outras áreas)', () => {
    const galerias = ctx(RoleName.Gestor, [AppModule.Galerias]);
    expect(can(galerias, clientPolicy, 'view', { id: CLIENT })).toBe(true);
    expect(can(galerias, clientPolicy, 'viewAny')).toBe(false);
    expect(can(galerias, clientPolicy, 'open', { id: CLIENT })).toBe(false);
    const comClientes = ctx(RoleName.Gestor, [AppModule.Clientes]);
    expect(can(comClientes, clientPolicy, 'open', { id: CLIENT })).toBe(true);
  });

  it('Biblioteca: browse exige o módulo; ver a mídia é base; o seletor do composer exige Calendário', () => {
    const criador = ctx(RoleName.Criador, [AppModule.Conteudo]);
    expect(can(criador, mediaAssetPolicy, 'view', { clientId: CLIENT })).toBe(true);
    expect(can(criador, mediaAssetPolicy, 'browse')).toBe(false);
    expect(can(criador, mediaAssetPolicy, 'pick')).toBe(true);
    // Envio pela área de origem.
    expect(can(criador, mediaAssetPolicy, 'create', AppModule.Conteudo)).toBe(true);
    expect(can(criador, mediaAssetPolicy, 'create')).toBe(false);
    const galerias = ctx(RoleName.Criador, [AppModule.Galerias]);
    expect(can(galerias, mediaAssetPolicy, 'create', AppModule.Galerias)).toBe(true);
    expect(can(galerias, mediaAssetPolicy, 'update', { clientId: CLIENT })).toBe(false);
  });

  it('Aprovações (fila) e Campanhas exigem o módulo além de posts.view', () => {
    const conteudo = ctx(RoleName.Criador, [AppModule.Conteudo]);
    expect(can(conteudo, postPolicy, 'viewAny')).toBe(true);
    expect(can(conteudo, approvalPolicy, 'viewQueue')).toBe(false);
    expect(can(conteudo, campaignPolicy, 'viewAny')).toBe(false);
    expect(can(conteudo, campaignPolicy, 'view', { clientId: CLIENT })).toBe(true);
    const comFila = ctx(RoleName.Criador, [AppModule.Conteudo, AppModule.Aprovacoes]);
    expect(can(comFila, approvalPolicy, 'viewQueue')).toBe(true);
  });

  it('decidir post: área aprovacoes + papel "Decide" do cliente; quem só tem Fotos não decide post', () => {
    expect(can(ctx(RoleName.ClientAdmin), postPolicy, 'decide', post)).toBe(true);
    const soFotos = ctx(RoleName.ClientAdmin, [AppModule.Galerias]);
    expect(can(soFotos, postPolicy, 'decide', post)).toBe(false);
    const revisor = ctx(RoleName.ClientAdmin, null, { [CLIENT]: 'reviewer' });
    expect(can(revisor, postPolicy, 'decide', post)).toBe(false);
    expect(can(revisor, postPolicy, 'comment', post)).toBe(true);
    const acompanha = ctx(RoleName.ClientAdmin, null, { [CLIENT]: 'follower' });
    expect(can(acompanha, postPolicy, 'comment', post)).toBe(false);
    // A agência decide pela fila como hoje (owner e admin).
    expect(can(ctx(RoleName.Admin), postPolicy, 'decide', post)).toBe(true);
    expect(can(ctx(RoleName.Admin), postPolicy, 'comment', post)).toBe(true);
  });

  it('galeria: quem só tem Aprovações (e Calendário) não decide galeria', () => {
    const gallery = { clientId: CLIENT, status: 'open' as const, containsPatients: false };
    const aprovacoes = ctx(RoleName.ClientAdmin, [AppModule.Conteudo, AppModule.Aprovacoes]);
    expect(can(aprovacoes, galleryPolicy, 'view', gallery)).toBe(false);
    expect(can(aprovacoes, galleryPolicy, 'decide', gallery)).toBe(false);
    const fotos = ctx(RoleName.ClientAdmin, [AppModule.Galerias]);
    expect(can(fotos, galleryPolicy, 'decide', gallery)).toBe(true);
  });

  it('P-D20: users.manage do client_admin não passa (a área Clientes não existe no portal)', () => {
    const aprovador = ctx(RoleName.ClientAdmin);
    expect(can(aprovador, clientPolicy, 'manageTeam', { id: CLIENT })).toBe(false);
  });

  it('o usuário do cliente nunca recebe módulo de agência (nem com lista gravada fora do portal)', () => {
    const portal = new Set<AppModule>(MODULE_AUDIENCE[UserType.Client]);
    for (const modules of [null, [AppModule.Conteudo, AppModule.Biblioteca, AppModule.Clientes]]) {
      const aprovador = ctx(RoleName.ClientAdmin, modules);
      expect(aprovador.modules).not.toBe('all');
      if (aprovador.modules !== 'all') {
        expect([...aprovador.modules].every((m) => portal.has(m))).toBe(true);
      }
    }
  });
});
