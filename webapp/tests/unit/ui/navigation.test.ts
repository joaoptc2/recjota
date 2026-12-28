import { describe, expect, it } from 'vitest';
import {
  AGENCY_NAV,
  activeNavLabel,
  agencyBottomNav,
  isNavItemActive,
  PORTAL_NAV,
  portalBottomNav,
  portalItemsOutsideBottomNav,
} from '@/shared/navigation';

describe('navegação do painel e do portal', () => {
  // Título citado nas listas de paridade (TELAS-032 e outras): a lista também traz Galerias, logo
  // depois da Biblioteca (Fase 2, ESPEC-FASES-2-4 F.4).
  it('menu do painel na ordem do Laravel, sem itens "em breve", mais Campanhas e Briefings depois de Tarefas (TELAS-032)', () => {
    expect(AGENCY_NAV.map((item) => [item.label, item.href, item.icon])).toEqual([
      ['Painel', '/painel', 'dashboard'],
      ['Clientes', '/painel/clientes', 'clients'],
      ['Calendário', '/painel/calendario', 'calendar'],
      ['Aprovações', '/painel/aprovacoes', 'approvals'],
      ['Biblioteca', '/painel/biblioteca', 'media'],
      // Fase 5 (pedidos de material, ESPEC-FASE-5 FA.5): logo depois da Biblioteca, ícone File.
      ['Pedidos', '/painel/pedidos', 'files'],
      // Fase 2 (galerias): logo depois da Biblioteca, com o ícone Images.
      ['Galerias', '/painel/galerias', 'galleries'],
      ['Tarefas', '/painel/tarefas', 'tasks'],
      // Telas do webapp (no Laravel não havia tela de campanhas nem de briefings).
      ['Campanhas', '/painel/campanhas', 'campaigns'],
      ['Briefings', '/painel/briefings', 'briefs'],
      // Fase 3 (comercial): depois de Briefings, com o ícone Handshake (ESPEC-FASES-2-4 A.18).
      ['Comercial', '/painel/comercial', 'commercial'],
      // Fase 4 (financeiro): depois de Comercial, com o ícone Wallet (ESPEC-FASES-2-4 A.18).
      ['Financeiro', '/painel/financeiro', 'finance'],
      ['Relatórios', '/painel/relatorios', 'reports'],
      ['Integrações', '/painel/integracoes', 'integrations'],
      ['Configurações', '/painel/configuracoes', 'settings'],
    ]);
  });

  it('menu do portal: "Seu painel" na frente, Calendário (Fase 1) e Fotos (Fase 2) de verdade, Solicitações "em breve" (TELAS-035, TELAS-210)', () => {
    expect(PORTAL_NAV.map((item) => [item.label, item.href, item.icon])).toEqual([
      // Divergência: no Laravel nada levava de volta a "Seu painel" (TELAS-210, TELAS-421).
      ['Seu painel', '/portal', 'dashboard'],
      // Divergência: no Laravel o Calendário era "em breve"; desde a Fase 1 é o mês dos posts
      // do cliente (ARQUITETURA §34).
      ['Calendário', '/portal/calendario', 'calendar'],
      ['Aprovações', '/portal/aprovacoes', 'approvals'],
      // Divergência: no Laravel Arquivos era "em breve"; na Fase 2 virou Fotos, as galerias do
      // cliente (ESPEC-FASES-2-4 A.18 e F.2.4).
      ['Fotos', '/portal/galerias', 'galleries'],
      // Fase 4 (ESPEC-FASES-2-4 A.18, B20, B25 e H.2.6): cobranças, Pix e notas do cliente, ícone
      // Wallet (o mesmo do Financeiro da agência), entre Fotos e Contratos.
      ['Pagamentos', '/portal/pagamentos', 'finance'],
      // Fase 3 (ESPEC-FASES-2-4 A.18, B20 e B25): orçamentos e contratos do cliente, ícone
      // Signature, depois de Pagamentos.
      ['Contratos', '/portal/contratos', 'contracts'],
      ['Relatórios', '/portal/relatorios', 'reports'],
      // Fase 5 (trilha A2): "Pedidos" (pedidos de material) no lugar do "Solicitações" em breve
      // do Laravel; o título deste teste é citado nas listas de paridade (TELAS-035).
      ['Pedidos', '/portal/pedidos', 'files'],
    ]);
    const contracts = PORTAL_NAV.find((item) => item.key === 'contracts');
    expect(contracts !== undefined && 'menuOnly' in contracts && contracts.menuOnly).toBe(true);
    expect(
      contracts !== undefined && isNavItemActive(contracts, '/portal/contratos/orcamentos/01JABC'),
    ).toBe(true);
    const payments = PORTAL_NAV.find((item) => item.key === 'payments');
    expect(payments !== undefined && 'menuOnly' in payments && payments.menuOnly).toBe(true);
    expect(payments !== undefined && isNavItemActive(payments, '/portal/pagamentos/01JABC')).toBe(
      true,
    );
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
    // Decisão I2 (ESPEC-FASES-2-4 A.18 e E.1): Fotos na barra; Pagamentos, Contratos e Relatórios
    // ficam no menu do desktop (Pagamentos e Contratos são `menuOnly`: nunca entram, nem quando
    // sobra vaga).
    expect(portalBottomNav(PORTAL_NAV).map((item) => item.label)).toEqual([
      'Seu painel',
      'Calendário',
      'Aprovações',
      'Fotos',
    ]);
    const galleries = PORTAL_NAV.find((item) => item.key === 'galleries');
    expect(galleries !== undefined && isNavItemActive(galleries, '/portal/galerias/01JABC')).toBe(
      true,
    );
    const calendar = PORTAL_NAV.find((item) => item.key === 'calendar');
    expect(calendar !== undefined && isNavItemActive(calendar, '/portal/calendario')).toBe(true);
    // Sem Calendário e Aprovações (usuário sem posts.view): os seguintes completam as vagas.
    const withoutPosts = PORTAL_NAV.filter(
      (item) => item.key !== 'approvals' && item.key !== 'calendar',
    );
    expect(portalBottomNav(withoutPosts).map((item) => item.label)).toEqual([
      'Seu painel',
      'Fotos',
      'Relatórios',
      'Pedidos',
    ]);
    // Só o client_admin vê Contratos, e mesmo com 3 itens sobrando ele fica fora da barra.
    const onlyHomeAndContracts = PORTAL_NAV.filter(
      (item) => item.key === 'home' || item.key === 'contracts',
    );
    expect(portalBottomNav(onlyHomeAndContracts).map((item) => item.label)).toEqual(['Seu painel']);
    // O mesmo para Pagamentos (só o client_admin, `finance.portal`): o caminho no celular é o
    // cartão do "Seu painel" e o link discreto.
    const onlyHomePaymentsAndContracts = PORTAL_NAV.filter(
      (item) => item.key === 'home' || item.key === 'payments' || item.key === 'contracts',
    );
    expect(portalBottomNav(onlyHomePaymentsAndContracts).map((item) => item.label)).toEqual([
      'Seu painel',
    ]);
  });

  it('no celular, Pedidos (e o que mais a barra não leva) vai para o menu do cabeçalho (LENTE-04)', () => {
    // Aprovador com todos os módulos: a barra leva 4 itens; Pedidos, Relatórios, Contratos e
    // Pagamentos ficam no menu do cabeçalho.
    expect(portalItemsOutsideBottomNav(PORTAL_NAV).map((item) => item.label)).toEqual([
      'Pagamentos',
      'Contratos',
      'Relatórios',
      'Pedidos',
    ]);
    // Visualizador: Pedidos e Relatórios.
    const viewer = PORTAL_NAV.filter((item) => item.key !== 'payments' && item.key !== 'contracts');
    expect(portalItemsOutsideBottomNav(viewer).map((item) => item.label)).toEqual([
      'Relatórios',
      'Pedidos',
    ]);
    // Só "Seu painel" e Pedidos: tudo cabe na barra, o menu do cabeçalho nem aparece.
    const onlyBriefs = PORTAL_NAV.filter((item) => item.key === 'home' || item.key === 'briefs');
    expect(portalItemsOutsideBottomNav(onlyBriefs)).toEqual([]);
  });

  it('título do cabeçalho do celular = item ativo ou o texto padrão', () => {
    expect(activeNavLabel(AGENCY_NAV, '/painel/tarefas', 'Painel da agência')).toBe('Tarefas');
    expect(activeNavLabel(AGENCY_NAV, '/painel/galerias/01JABC', 'Painel da agência')).toBe(
      'Galerias',
    );
    expect(activeNavLabel(AGENCY_NAV, '/painel/posts/novo', 'Painel da agência')).toBe(
      'Painel da agência',
    );
  });
});
