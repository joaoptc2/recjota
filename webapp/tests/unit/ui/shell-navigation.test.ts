import { describe, expect, it } from 'vitest';
import type { AuthUser } from '@/server/auth/auth-user';
import type { RequestContext } from '@/server/authz/context';
import {
  agencyNavigationFor,
  canOpenAgencyArea,
  portalNavigationFor,
} from '@/server/modules/shell/navigation';
import { clientInitial, resolvePrimaryColor } from '@/server/modules/shell/queries';
import { AppModule, RoleName, UserType } from '@/shared/enums';
import type { AgencyNavKey, PortalNavKey } from '@/shared/navigation';
import { ROLE_MODULE_CEILING, withDependencies } from '@/shared/rules/modules';
import { contextExtras } from '../../helpers/unit-context';

function contextFor(
  role: RoleName | null,
  type: UserType = UserType.Agency,
  modules: readonly AppModule[] | null = null,
): RequestContext {
  const user: AuthUser = {
    id: 1,
    ulid: '01JTESTE0000000000000000AA',
    name: 'Pessoa',
    email: 'p@x.test',
    type,
    role,
    isActive: true,
    timezone: 'America/Sao_Paulo',
    locale: 'pt_BR',
    avatarPath: null,
    lastLoginAt: null,
    modules,
  };
  const all = role === RoleName.Owner || role === RoleName.Admin;
  const accessibleClientIds = all && type === UserType.Agency ? 'all' : [10];
  return {
    user,
    roles: role === null ? [] : [role],
    accessibleClientIds,
    activeClientId: null,
    system: false,
    ...contextExtras(user, accessibleClientIds),
  };
}

const EVERYTHING = [
  'dashboard',
  'clients',
  'calendar',
  'approvals',
  'media',
  'materials',
  'galleries',
  'tasks',
  'campaigns',
  'briefs',
  'commercial',
  'finance',
  'reports',
  'integrations',
  'settings',
];

describe('menu do painel por papel (o que a página abre, o menu mostra)', () => {
  it('owner e admin veem todas as áreas do menu', () => {
    expect(agencyNavigationFor(contextFor(RoleName.Owner))).toEqual(EVERYTHING);
    expect(agencyNavigationFor(contextFor(RoleName.Admin))).toEqual(EVERYTHING);
  });

  it('gestor não vê Configurações (settings.manage é de owner/admin, TELAS-095)', () => {
    expect(agencyNavigationFor(contextFor(RoleName.Gestor))).toEqual(
      EVERYTHING.filter((key) => key !== 'settings'),
    );
  });

  it('criador não vê Integrações nem Configurações (TELAS-094/095)', () => {
    const keys = agencyNavigationFor(contextFor(RoleName.Criador));
    expect(keys).not.toContain('integrations');
    expect(keys).not.toContain('settings');
    expect(keys.slice(0, 4)).toEqual(['dashboard', 'clients', 'calendar', 'approvals']);
  });

  it('criador vê Tarefas, Campanhas e Briefings (tasks.view, posts.view, briefs.view; POSTS-159)', () => {
    const keys = agencyNavigationFor(contextFor(RoleName.Criador));
    expect(keys).toEqual(expect.arrayContaining(['tasks', 'campaigns', 'briefs']));
  });

  it('Pedidos (de material) logo depois da Biblioteca, com briefs.view; fora da barra inferior do celular (ESPEC-FASE-5 FA.5)', () => {
    const keys = agencyNavigationFor(contextFor(RoleName.Criador));
    expect(keys.indexOf('materials')).toBe(keys.indexOf('media') + 1);
    expect(keys.indexOf('materials')).toBeGreaterThan(3);
    expect(canOpenAgencyArea(contextFor(null), 'materials')).toBe(false);
    expect(canOpenAgencyArea(contextFor(RoleName.ClientAdmin, UserType.Client), 'materials')).toBe(
      false,
    );
  });

  it('Comercial: owner, admin e gestor (commercial.view); criador, sem papel e cliente, não (ESPEC-FASES-2-4 A.18)', () => {
    for (const role of [RoleName.Owner, RoleName.Admin, RoleName.Gestor]) {
      expect(canOpenAgencyArea(contextFor(role), 'commercial')).toBe(true);
    }
    expect(agencyNavigationFor(contextFor(RoleName.Criador))).not.toContain('commercial');
    expect(canOpenAgencyArea(contextFor(null), 'commercial')).toBe(false);
    expect(canOpenAgencyArea(contextFor(RoleName.ClientAdmin, UserType.Client), 'commercial')).toBe(
      false,
    );
  });

  it('Financeiro: owner e admin (finance.view) e gestor (finance.receivables, só A receber); criador, sem papel e cliente, não (ESPEC-FASES-2-4 A.18, H.4)', () => {
    for (const role of [RoleName.Owner, RoleName.Admin, RoleName.Gestor]) {
      expect(canOpenAgencyArea(contextFor(role), 'finance')).toBe(true);
    }
    expect(agencyNavigationFor(contextFor(RoleName.Criador))).not.toContain('finance');
    expect(canOpenAgencyArea(contextFor(null), 'finance')).toBe(false);
    expect(canOpenAgencyArea(contextFor(RoleName.ClientAdmin, UserType.Client), 'finance')).toBe(
      false,
    );
    // A barra inferior do celular continua com os 4 primeiros (o Financeiro fica no menu ≡).
    expect(agencyNavigationFor(contextFor(RoleName.Owner)).indexOf('finance')).toBeGreaterThan(3);
  });

  it('criador vê Galerias (galleries.view; ESPEC-FASES-2-4 F.4); sem papel, não', () => {
    expect(agencyNavigationFor(contextFor(RoleName.Criador))).toContain('galleries');
    expect(canOpenAgencyArea(contextFor(null), 'galleries')).toBe(false);
  });

  it('usuário sem papel só vê o Painel', () => {
    expect(agencyNavigationFor(contextFor(null))).toEqual(['dashboard']);
  });

  it('usuário do cliente nunca abre Integrações nem Configurações, mesmo com papel alto', () => {
    const ctx = contextFor(RoleName.ClientAdmin, UserType.Client);
    expect(canOpenAgencyArea(ctx, 'integrations')).toBe(false);
    expect(canOpenAgencyArea(ctx, 'settings')).toBe(false);
  });
});

describe('white-label do portal', () => {
  it('cor do cliente quando válida; senão a da agência (Client::primaryColor)', () => {
    expect(resolvePrimaryColor('#B45309', '#4F46E5')).toBe('#B45309');
    expect(resolvePrimaryColor(' #0f766e ', '#4F46E5')).toBe('#0f766e');
    expect(resolvePrimaryColor('red; background:url(x)', '#4F46E5')).toBe('#4F46E5');
    expect(resolvePrimaryColor(undefined, '#4F46E5')).toBe('#4F46E5');
    expect(resolvePrimaryColor(undefined, 'roxo')).toBe('#0A0A0A');
  });

  it('inicial do nome do cliente, "?" sem nome (TELAS-026)', () => {
    expect(clientInitial('Acme Café')).toBe('A');
    expect(clientInitial('élan')).toBe('É');
    expect(clientInitial('  bonsai')).toBe('B');
    expect(clientInitial('')).toBe('?');
    expect(clientInitial(null)).toBe('?');
  });
});

describe('menu do portal por papel (TELAS-419)', () => {
  const PORTAL_ALL = ['home', 'calendar', 'approvals', 'galleries', 'reports', 'briefs'];

  it('aprovador e visualizador veem Aprovações, Fotos e Relatórios; Pagamentos (finance.portal) e Contratos (commercial.portal) só o aprovador', () => {
    expect(portalNavigationFor(contextFor(RoleName.ClientAdmin, UserType.Client))).toEqual([
      'home',
      'calendar',
      'approvals',
      'galleries',
      'payments',
      'contracts',
      'reports',
      'briefs',
    ]);
    expect(portalNavigationFor(contextFor(RoleName.ClientViewer, UserType.Client))).toEqual(
      PORTAL_ALL,
    );
  });

  it('Contratos é do portal: a agência (mesmo com commercial.view) não recebe a chave', () => {
    expect(portalNavigationFor(contextFor(RoleName.Owner))).not.toContain('contracts');
    expect(portalNavigationFor(contextFor(RoleName.Gestor))).not.toContain('contracts');
  });

  it('Pagamentos é do portal: a agência (mesmo com finance.view) não recebe a chave', () => {
    expect(portalNavigationFor(contextFor(RoleName.Owner))).not.toContain('payments');
    expect(portalNavigationFor(contextFor(RoleName.Admin))).not.toContain('payments');
    expect(portalNavigationFor(contextFor(RoleName.Gestor))).not.toContain('payments');
  });

  it('usuário do cliente sem papel vê só "Seu painel", sem as áreas que dariam 403 (Calendário, Aprovações, Fotos, Relatórios e Pedidos)', () => {
    expect(portalNavigationFor(contextFor(null, UserType.Client))).toEqual(['home']);
  });

  it('Pedidos (de material) no lugar do "Solicitações" em breve: briefs.view no portal; a agência não recebe a chave (ESPEC-FASE-5 FA.5)', () => {
    expect(portalNavigationFor(contextFor(RoleName.ClientViewer, UserType.Client))).toContain(
      'briefs',
    );
    expect(portalNavigationFor(contextFor(RoleName.Owner))).not.toContain('briefs');
  });
});

/** Módulo de cada item do menu (o Painel e "Seu painel" não são módulos, A.1). */
const AGENCY_NAV_MODULE: Record<Exclude<AgencyNavKey, 'dashboard'>, AppModule> = {
  clients: AppModule.Clientes,
  calendar: AppModule.Conteudo,
  approvals: AppModule.Aprovacoes,
  media: AppModule.Biblioteca,
  materials: AppModule.Briefings,
  galleries: AppModule.Galerias,
  tasks: AppModule.Tarefas,
  campaigns: AppModule.Campanhas,
  briefs: AppModule.Briefings,
  commercial: AppModule.Comercial,
  finance: AppModule.Financeiro,
  reports: AppModule.Relatorios,
  integrations: AppModule.Integracoes,
  settings: AppModule.Configuracoes,
};
const PORTAL_NAV_MODULE: Partial<Record<PortalNavKey, AppModule>> = {
  calendar: AppModule.Conteudo,
  approvals: AppModule.Aprovacoes,
  galleries: AppModule.Galerias,
  payments: AppModule.Financeiro,
  contracts: AppModule.Comercial,
  reports: AppModule.Relatorios,
  briefs: AppModule.Briefings,
};

/** Módulos que o menu abre, na ordem do catálogo (Briefings e Pedidos são o mesmo módulo). */
function agencyModulesOpened(ctx: RequestContext): AppModule[] {
  const opened = new Set(
    agencyNavigationFor(ctx).flatMap((key) =>
      key === 'dashboard' ? [] : [AGENCY_NAV_MODULE[key]],
    ),
  );
  return AppModule.values.filter((module) => opened.has(module));
}

describe('módulos no menu (ESPEC-FASE-5, P-D4 e P-D6)', () => {
  it('o teto de cada papel é o que o menu abre hoje (derivado com todos os módulos)', () => {
    for (const role of RoleName.agencyRoles()) {
      expect(agencyModulesOpened(contextFor(role)), role).toEqual([...ROLE_MODULE_CEILING[role]]);
    }
    for (const role of RoleName.clientRoles()) {
      const opened = portalNavigationFor(contextFor(role, UserType.Client)).flatMap((key) => {
        const module = PORTAL_NAV_MODULE[key];
        return module === undefined ? [] : [module];
      });
      // "Pedidos" (briefings) abre a página dos pedidos de material desde a trilha A2.
      expect(
        AppModule.values.filter((m) => opened.includes(m)),
        role,
      ).toEqual([...ROLE_MODULE_CEILING[role]]);
      expect(ROLE_MODULE_CEILING[role], role).toContain(AppModule.Briefings);
    }
  });

  it('sem um módulo, o item some do menu (e as dependências caem junto); os outros ficam', () => {
    for (const module of AppModule.values) {
      const kept = withDependencies(AppModule.values.filter((m) => m !== module));
      const opened = agencyModulesOpened(contextFor(RoleName.Admin, UserType.Agency, kept));
      expect(opened, module).toEqual(kept);
      expect(opened, module).not.toContain(module);
    }
    // Tirar Calendário e posts tira Aprovações e Campanhas (P-D3).
    const noContent = withDependencies(AppModule.values.filter((m) => m !== AppModule.Conteudo));
    expect(noContent).not.toContain(AppModule.Aprovacoes);
    expect(noContent).not.toContain(AppModule.Campanhas);
  });

  it('gestor só com Galerias vê só "Painel" e "Galerias"; a URL do financeiro nega', () => {
    const ctx = contextFor(RoleName.Gestor, UserType.Agency, [AppModule.Galerias]);
    expect(agencyNavigationFor(ctx)).toEqual(['dashboard', 'galleries']);
    expect(canOpenAgencyArea(ctx, 'finance')).toBe(false);
    expect(canOpenAgencyArea(ctx, 'clients')).toBe(false);
  });

  it('o módulo nunca dá o que o papel não dá: criador com Comercial na lista não vê Comercial', () => {
    const ctx = contextFor(RoleName.Criador, UserType.Agency, [
      AppModule.Conteudo,
      AppModule.Comercial,
      AppModule.Configuracoes,
    ]);
    expect(agencyNavigationFor(ctx)).toEqual(['dashboard', 'calendar']);
  });

  it('o proprietário sempre tem tudo (P-D8), mesmo com uma lista gravada por engano', () => {
    expect(
      agencyNavigationFor(contextFor(RoleName.Owner, UserType.Agency, [AppModule.Galerias])),
    ).toEqual(EVERYTHING);
  });

  it('portal: aprovador sem Pagamentos não vê Pagamentos; sem Aprovações, não vê a fila', () => {
    const ctx = contextFor(RoleName.ClientAdmin, UserType.Client, [
      AppModule.Conteudo,
      AppModule.Galerias,
      AppModule.Relatorios,
    ]);
    expect(portalNavigationFor(ctx)).toEqual(['home', 'calendar', 'galleries', 'reports']);
    const withApprovals = contextFor(RoleName.ClientAdmin, UserType.Client, [
      AppModule.Conteudo,
      AppModule.Aprovacoes,
      AppModule.Financeiro,
    ]);
    expect(portalNavigationFor(withApprovals)).toEqual([
      'home',
      'calendar',
      'approvals',
      'payments',
    ]);
  });
});
