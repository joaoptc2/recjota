/**
 * Itens de navegação do painel e do portal, na ordem e com os ícones do
 * Laravel (`../resources/views/layouts/app.blade.php` e `portal.blade.php`,
 * TELAS-032 e TELAS-035), mais Campanhas e Briefings, telas que o Laravel
 * não tinha (docs/ARQUITETURA.md, seção 20). Código puro: o servidor decide quais itens o
 * usuário pode abrir (src/server/modules/shell/navigation.ts) e o cliente
 * marca o ativo pelo caminho atual.
 */

export const AGENCY_NAV = [
  { key: 'dashboard', label: 'Painel', href: '/painel', icon: 'dashboard', exact: true },
  { key: 'clients', label: 'Clientes', href: '/painel/clientes', icon: 'clients' },
  { key: 'calendar', label: 'Calendário', href: '/painel/calendario', icon: 'calendar' },
  { key: 'approvals', label: 'Aprovações', href: '/painel/aprovacoes', icon: 'approvals' },
  { key: 'media', label: 'Biblioteca', href: '/painel/biblioteca', icon: 'media' },
  // Pedidos de material ao cliente (Fase 5, trilha A2, ESPEC-FASE-5 FA.5): depois da Biblioteca,
  // para onde vão os arquivos que o cliente manda; módulo `briefings` ("Briefings e pedidos").
  { key: 'materials', label: 'Pedidos', href: '/painel/pedidos', icon: 'files' },
  // Galerias de prova e entrega (Fase 2, ESPEC-FASES-2-4 A.18): depois da Biblioteca, de onde
  // vêm as fotos; fora da barra inferior do celular (os 4 primeiros não mudam).
  { key: 'galleries', label: 'Galerias', href: '/painel/galerias', icon: 'galleries' },
  { key: 'tasks', label: 'Tarefas', href: '/painel/tarefas', icon: 'tasks' },
  // Telas do webapp (no Laravel campanhas e briefings não tinham tela, POSTS-113, POSTS-117):
  // depois de Tarefas, para a barra inferior (os 4 primeiros) não mudar.
  { key: 'campaigns', label: 'Campanhas', href: '/painel/campanhas', icon: 'campaigns' },
  { key: 'briefs', label: 'Briefings', href: '/painel/briefings', icon: 'briefs' },
  // Comercial (Fase 3, ESPEC-FASES-2-4 A.18 e G.6): orçamentos, contratos, contatos e catálogo
  // num item só, depois de Briefings; fora da barra inferior do celular.
  { key: 'commercial', label: 'Comercial', href: '/painel/comercial', icon: 'commercial' },
  // Financeiro (Fase 4, ESPEC-FASES-2-4 A.18 e H.7): depois de Comercial, antes de Relatórios; o
  // gestor cai em A receber. Fora da barra inferior do celular (fica no menu ≡).
  { key: 'finance', label: 'Financeiro', href: '/painel/financeiro', icon: 'finance' },
  { key: 'reports', label: 'Relatórios', href: '/painel/relatorios', icon: 'reports' },
  { key: 'integrations', label: 'Integrações', href: '/painel/integracoes', icon: 'integrations' },
  { key: 'settings', label: 'Configurações', href: '/painel/configuracoes', icon: 'settings' },
] as const satisfies readonly NavItem[];

export type AgencyNavKey = (typeof AGENCY_NAV)[number]['key'];

/**
 * Menu do portal: o do Laravel (TELAS-035) com "Seu painel" na frente — no
 * Laravel nada levava de volta ao painel do portal (TELAS-210), e no celular
 * a barra inferior gastava duas das quatro vagas com itens "em breve"
 * (TELAS-037, TELAS-421). O Calendário existe desde a Fase 1 (o mês dos posts
 * do cliente, só leitura; ARQUITETURA §34); "Fotos" (as galerias de prova e
 * entrega, Fase 2, ESPEC-FASES-2-4 A.18) ocupa o lugar do "Arquivos" em breve;
 * "Pagamentos" (Fase 4, as cobranças com o Pix) e "Contratos" (Fase 3,
 * orçamentos e contratos do cliente) ficam só no menu do topo (`menuOnly`); "Pedidos" (Fase 5, os
 * pedidos de material da agência) ocupa o lugar do "Solicitações" em breve do Laravel (ARQUITETURA
 * seção 22).
 */
/**
 * Endereço de "Pedidos" no portal. O tipo largo (`string | null`) mantém o menu do portal pronto
 * para item "em breve" (`href: null`), que hoje nenhum outro item usa.
 */
const PORTAL_MATERIALS_HREF = '/portal/pedidos' as string | null;

export const PORTAL_NAV = [
  { key: 'home', label: 'Seu painel', href: '/portal', icon: 'dashboard', exact: true },
  { key: 'calendar', label: 'Calendário', href: '/portal/calendario', icon: 'calendar' },
  { key: 'approvals', label: 'Aprovações', href: '/portal/aprovacoes', icon: 'approvals' },
  { key: 'galleries', label: 'Fotos', href: '/portal/galerias', icon: 'galleries' },
  // Pagamentos (Fase 4, ESPEC-FASES-2-4 A.18, B20, B25 e H.2.6): as cobranças do cliente com o Pix
  // pronto, só para o client_admin; no menu do topo e no cartão do "Seu painel", nunca na barra
  // inferior (decisão I2: a cobrança chega quase sempre pelo link do WhatsApp).
  {
    key: 'payments',
    label: 'Pagamentos',
    href: '/portal/pagamentos',
    icon: 'finance',
    menuOnly: true,
  },
  // Contratos (Fase 3, ESPEC-FASES-2-4 A.18 e G.2.7): orçamentos e contratos do cliente, só para o
  // client_admin; no menu do topo e no cartão do "Seu painel", nunca na barra inferior (decisão I2).
  {
    key: 'contracts',
    label: 'Contratos',
    href: '/portal/contratos',
    icon: 'contracts',
    menuOnly: true,
  },
  { key: 'reports', label: 'Relatórios', href: '/portal/relatorios', icon: 'reports' },
  // Pedidos de material da agência (Fase 5, trilha A2, ESPEC-FASE-5 FA.5) no lugar do
  // "Solicitações" em breve: módulo `briefings` ("Pedidos" no portal). A chave continua `briefs`
  // (a do módulo); chega-se também pelo e-mail e pelo push do pedido.
  { key: 'briefs', label: 'Pedidos', href: PORTAL_MATERIALS_HREF, icon: 'files' },
] as const satisfies readonly NavItem[];

export type PortalNavKey = (typeof PORTAL_NAV)[number]['key'];

export interface NavItem {
  key: string;
  label: string;
  /** `null` = item "em breve" (sem link). */
  href: string | null;
  icon: string;
  /** Ativo só no caminho exato (o Painel não fica ativo em /painel/clientes). */
  exact?: boolean;
  soon?: boolean;
  /**
   * Só no menu do topo (≥ 640 px) e no menu do cabeçalho do celular, nunca na barra inferior
   * (decisão I2 da ESPEC).
   */
  menuOnly?: boolean;
}

/** Itens da barra inferior: quantos cabem (4, como no Laravel). */
export const BOTTOM_NAV_SIZE = 4;

/**
 * Item ativo: o caminho exato ou qualquer subpágina (`/painel/clientes/<ulid>`
 * marca "Clientes" — no Laravel não marcava, TELAS-209).
 */
export function isNavItemActive(item: Pick<NavItem, 'href' | 'exact'>, pathname: string): boolean {
  if (item.href === null) {
    return false;
  }
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (path === item.href) {
    return true;
  }
  return item.exact !== true && path.startsWith(`${item.href}/`);
}

/** Barra inferior do painel: os 4 primeiros itens que o usuário pode abrir. */
export function agencyBottomNav<T extends { key: string; soon?: boolean }>(
  items: readonly T[],
): T[] {
  return items.filter((item) => item.soon !== true).slice(0, BOTTOM_NAV_SIZE);
}

/**
 * Barra inferior do portal: os disponíveis primeiro, mantida a ordem
 * original, 4 itens → Seu painel, Calendário, Aprovações, Fotos (desde a
 * Fase 2; Relatórios fica no menu do topo e no "Seu painel", decisão I2 da
 * ESPEC-FASES-2-4; no Laravel, sem "Seu painel": Aprovações, Relatórios,
 * Calendário, Arquivos, TELAS-037). Item `menuOnly` (Contratos, Fase 3, e
 * Pagamentos, Fase 4) nunca entra, nem quando sobra vaga.
 */
export function portalBottomNav<T extends { key: string; soon?: boolean; menuOnly?: boolean }>(
  items: readonly T[],
): T[] {
  // Contratos e Pagamentos ficam fora da barra: chegam pelo menu e pelo "Seu painel".
  const candidates = items.filter((item) => item.menuOnly !== true);
  const ready = candidates.filter((item) => item.soon !== true);
  const soon = candidates.filter((item) => item.soon === true);
  return [...ready, ...soon].slice(0, BOTTOM_NAV_SIZE);
}

/**
 * Itens do portal que a barra inferior não mostra (celular): Pagamentos, Contratos, Relatórios e
 * **Pedidos**. Ficam no menu do cabeçalho (ícone de menu, abaixo de 640 px), que só aparece quando
 * esta lista não está vazia — sem ele, Pedidos não tinha caminho no celular (LENTE-04 da revisão
 * das ondas 1 a 4 da Fase 5).
 */
export function portalItemsOutsideBottomNav<
  T extends { key: string; href: string | null; soon?: boolean; menuOnly?: boolean },
>(items: readonly T[]): T[] {
  const bottom = new Set(portalBottomNav(items).map((item) => item.key));
  return items.filter((item) => item.href !== null && !bottom.has(item.key));
}

/** Rótulo da tela atual para o cabeçalho do celular (item ativo ou `fallback`). */
export function activeNavLabel(
  items: readonly Pick<NavItem, 'href' | 'exact' | 'label'>[],
  pathname: string,
  fallback: string,
): string {
  return items.find((item) => isNavItemActive(item, pathname))?.label ?? fallback;
}
