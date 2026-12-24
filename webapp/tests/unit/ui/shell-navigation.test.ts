import { describe, expect, it } from 'vitest';
import type { AuthUser } from '@/server/auth/auth-user';
import type { RequestContext } from '@/server/authz/context';
import {
  agencyNavigationFor,
  canOpenAgencyArea,
  portalNavigationFor,
} from '@/server/modules/shell/navigation';
import { clientInitial, resolvePrimaryColor } from '@/server/modules/shell/queries';
import { RoleName, UserType } from '@/shared/enums';

function contextFor(role: RoleName | null, type: UserType = UserType.Agency): RequestContext {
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
  };
  const all = role === RoleName.Owner || role === RoleName.Admin;
  return {
    user,
    roles: role === null ? [] : [role],
    accessibleClientIds: all && type === UserType.Agency ? 'all' : [10],
    activeClientId: null,
    system: false,
  };
}

const EVERYTHING = [
  'dashboard',
  'clients',
  'calendar',
  'approvals',
  'media',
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

  it('usuário do cliente sem papel vê "Seu painel" e os "em breve", sem as áreas que dariam 403 (Calendário, Aprovações, Fotos e Relatórios)', () => {
    expect(portalNavigationFor(contextFor(null, UserType.Client))).toEqual(['home', 'briefs']);
  });
});
