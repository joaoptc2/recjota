import { describe, expect, it } from 'vitest';
import {
  AGENCY_NAV,
  activeNavLabel,
  agencyBottomNav,
  isNavItemActive,
  PORTAL_NAV,
  portalBottomNav,
} from '@/shared/navigation';

describe('navegação do painel e do portal', () => {
  it('menu do painel na ordem do Laravel, sem itens "em breve", mais Campanhas e Briefings depois de Tarefas (TELAS-032)', () => {
    expect(AGENCY_NAV.map((item) => [item.label, item.href, item.icon])).toEqual([
      ['Painel', '/painel', 'dashboard'],
      ['Clientes', '/painel/clientes', 'clients'],
      ['Calendário', '/painel/calendario', 'calendar'],
      ['Aprovações', '/painel/aprovacoes', 'approvals'],
      ['Biblioteca', '/painel/biblioteca', 'media'],
      ['Tarefas', '/painel/tarefas', 'tasks'],
      // Telas do webapp (no Laravel não havia tela de campanhas nem de briefings).
      ['Campanhas', '/painel/campanhas', 'campaigns'],
      ['Briefings', '/painel/briefings', 'briefs'],
      ['Relatórios', '/painel/relatorios', 'reports'],
      ['Integrações', '/painel/integracoes', 'integrations'],
      ['Configurações', '/painel/configuracoes', 'settings'],
    ]);
  });

  it('menu do portal: "Seu painel" na frente, Calendário de verdade (Fase 1) e Arquivos e Solicitações "em breve" (TELAS-035, TELAS-210)', () => {
    expect(PORTAL_NAV.map((item) => [item.label, item.href, item.icon])).toEqual([
      // Divergência: no Laravel nada levava de volta a "Seu painel" (TELAS-210, TELAS-421).
      ['Seu painel', '/portal', 'dashboard'],
      // Divergência: no Laravel o Calendário era "em breve"; desde a Fase 1 é o mês dos posts
      // do cliente (ARQUITETURA §34).
      ['Calendário', '/portal/calendario', 'calendar'],
      ['Aprovações', '/portal/aprovacoes', 'approvals'],
      ['Arquivos', null, 'files'],
      ['Relatórios', '/portal/relatorios', 'reports'],
      ['Solicitações', null, 'briefs'],
    ]);
    const [home] = PORTAL_NAV;
    expect(isNavItemActive(home, '/portal')).toBe(true);
    expect(isNavItemActive(home, '/portal/aprovacoes')).toBe(false);
  });

  it('marca o item ativo pelo caminho, inclusive em subpáginas; o Painel só no exato', () => {
    const [dashboard, clients] = AGENCY_NAV;
    expect(isNavItemActive(dashboard, '/painel')).toBe(true);
    expect(isNavItemActive(dashboard, '/painel/')).toBe(true);
    expect(isNavItemActive(dashboard, '/painel/clientes')).toBe(false);
    expect(isNavItemActive(clients, '/painel/clientes')).toBe(true);
    expect(isNavItemActive(clients, '/painel/clientes/01JABC')).toBe(true);
    expect(isNavItemActive(clients, '/painel/clientes-antigos')).toBe(false);
    expect(isNavItemActive({ href: null }, '/portal')).toBe(false);
  });

  it('barra inferior do painel: os 4 primeiros itens que o usuário pode abrir (TELAS-023)', () => {
    expect(agencyBottomNav(AGENCY_NAV).map((item) => item.label)).toEqual([
      'Painel',
      'Clientes',
      'Calendário',
      'Aprovações',
    ]);
    const withoutClients = AGENCY_NAV.filter((item) => item.key !== 'clients');
    expect(agencyBottomNav(withoutClients).map((item) => item.label)).toEqual([
      'Painel',
      'Calendário',
      'Aprovações',
      'Biblioteca',
    ]);
  });

  it('barra inferior do portal: disponíveis primeiro, na ordem original (TELAS-037)', () => {
    expect(portalBottomNav(PORTAL_NAV).map((item) => item.label)).toEqual([
      'Seu painel',
      'Calendário',
      'Aprovações',
      'Relatórios',
    ]);
    const calendar = PORTAL_NAV.find((item) => item.key === 'calendar');
    expect(calendar !== undefined && isNavItemActive(calendar, '/portal/calendario')).toBe(true);
    // Sem Calendário e Aprovações (usuário sem posts.view): os "em breve" completam as vagas.
    const withoutPosts = PORTAL_NAV.filter(
      (item) => item.key !== 'approvals' && item.key !== 'calendar',
    );
    expect(portalBottomNav(withoutPosts).map((item) => item.label)).toEqual([
      'Seu painel',
      'Relatórios',
      'Arquivos',
      'Solicitações',
    ]);
  });

  it('título do cabeçalho do celular = item ativo ou o texto padrão', () => {
    expect(activeNavLabel(AGENCY_NAV, '/painel/tarefas', 'Painel da agência')).toBe('Tarefas');
    expect(activeNavLabel(AGENCY_NAV, '/painel/posts/novo', 'Painel da agência')).toBe(
      'Painel da agência',
    );
  });
});
