import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import { WebappPermission } from '@/server/authz/permissions';
import {
  approvalPolicy,
  briefPolicy,
  campaignPolicy,
  clientPolicy,
  financeAccountPolicy,
  financeEntryPolicy,
  galleryPolicy,
  materialRequestPolicy,
  mediaAssetPolicy,
  postPolicy,
  quotePolicy,
  reportPolicy,
  settingPolicy,
  socialAccountPolicy,
  taskPolicy,
} from '@/server/authz/policies';
import { allowsGlobally, can, isAgency, isClient } from '@/server/authz/policy';
import { ForbiddenError } from '@/server/lib/errors';
import { AGENCY_NAV, type AgencyNavKey, PORTAL_NAV, type PortalNavKey } from '@/shared/navigation';

/**
 * Quem pode abrir cada área do painel — a mesma checagem que a página faz
 * ao abrir (TELAS-092 a TELAS-095). O menu esconde o que a pessoa não pode
 * abrir (no Laravel, "Integrações" e "Configurações" apareciam para todos e
 * davam 403 ao clicar, TELAS-033; decisão em docs/ARQUITETURA.md, seção 15).
 *
 * Módulos (ESPEC-FASE-5, P-D6): cada área passa pelo módulo dela dentro da policy (não só no menu,
 * para valer também na URL direta e na Server Action). Clientes, Aprovações, Biblioteca e Campanhas,
 * que abrem com permissão de base ou de outro módulo, conferem o módulo de forma explícita
 * (`clientPolicy.viewAny`, `approvalPolicy.viewQueue`, `mediaAssetPolicy.browse`,
 * `campaignPolicy.viewAny`); as demais cortam pelo módulo da própria permissão.
 */
const CAN_OPEN: Record<AgencyNavKey, (ctx: RequestContext) => boolean> = {
  dashboard: () => true,
  clients: (ctx) => can(ctx, clientPolicy, 'viewAny'),
  calendar: (ctx) => can(ctx, postPolicy, 'viewAny'),
  approvals: (ctx) => can(ctx, approvalPolicy, 'viewQueue'),
  media: (ctx) => can(ctx, mediaAssetPolicy, 'browse'),
  // Pedidos de material (ESPEC-FASE-5, A-D19 e FA.5): `briefs.view` + módulo `briefings`.
  materials: (ctx) => isAgency(ctx) && can(ctx, materialRequestPolicy, 'viewAny'),
  // `galleries.view` (ESPEC-FASES-2-4 F.4): toda a agência; a lista confere de novo.
  galleries: (ctx) => can(ctx, galleryPolicy, 'viewAny'),
  tasks: (ctx) => can(ctx, taskPolicy, 'viewAny'),
  campaigns: (ctx) => can(ctx, campaignPolicy, 'viewAny'),
  briefs: (ctx) => can(ctx, briefPolicy, 'viewAny'),
  // Comercial (ESPEC-FASES-2-4 A.18 e G.4): `commercial.view` da agência (owner, admin e gestor;
  // o criador não vê). O hub confere de novo.
  commercial: (ctx) => isAgency(ctx) && can(ctx, quotePolicy, 'viewAny'),
  // Financeiro (ESPEC-FASES-2-4 A.18 e H.4): `finance.view` (owner e admin) ou
  // `finance.receivables` (o gestor, que abre só em A receber). As páginas conferem de novo.
  finance: (ctx) =>
    isAgency(ctx) &&
    (can(ctx, financeAccountPolicy, 'viewAny') ||
      can(ctx, financeEntryPolicy, 'viewAnyReceivables')),
  reports: (ctx) => can(ctx, reportPolicy, 'viewAny'),
  integrations: (ctx) => can(ctx, socialAccountPolicy, 'viewAny'),
  settings: (ctx) => can(ctx, settingPolicy, 'viewAny'),
};

export function canOpenAgencyArea(ctx: RequestContext, key: AgencyNavKey): boolean {
  return CAN_OPEN[key](ctx);
}

/**
 * A mesma checagem, lançando `ForbiddenError`: para o `generateMetadata`
 * das páginas que negam pela área (`titleOrHttpInterrupt` devolve o título
 * da página de acesso negado; B-26) e para quem lê com `withPageErrors`.
 */
export function assertCanOpenAgencyArea(ctx: RequestContext, key: AgencyNavKey): void {
  if (!canOpenAgencyArea(ctx, key)) {
    throw new ForbiddenError();
  }
}

/** Chaves dos itens do menu do painel que o usuário pode abrir, na ordem do Laravel. */
export function agencyNavigationFor(ctx: RequestContext): AgencyNavKey[] {
  return AGENCY_NAV.filter((item) => canOpenAgencyArea(ctx, item.key)).map((item) => item.key);
}

/**
 * Itens do menu do portal que o usuário vê: "Seu painel" sempre; Pedidos (Fase 5) com
 * `briefs.view` e o módulo `briefings`; Calendário (Fase 1) e Aprovações com `posts.view`, Fotos (Fase 2)
 * com `galleries.view` (`galleryPolicy.viewAny`), Contratos (Fase 3) com
 * `commercial.portal` (`quotePolicy.viewAny`, só o client_admin), Pagamentos (Fase 4)
 * com `finance.portal` (também só o client_admin) e Relatórios com
 * `reports.view` — a mesma checagem das páginas. No Laravel Aprovações e
 * Relatórios ficavam no menu para o usuário do cliente sem papel, que recebia
 * 403 ao abrir (TELAS-419); o painel da agência já filtrava assim
 * (ARQUITETURA, seção 15).
 */
const PORTAL_CAN_OPEN: Partial<Record<PortalNavKey, (ctx: RequestContext) => boolean>> = {
  calendar: (ctx) => can(ctx, postPolicy, 'viewAny'),
  // A fila do portal exige o módulo Aprovações (ESPEC-FASE-5, P-D6).
  approvals: (ctx) => can(ctx, approvalPolicy, 'viewQueue'),
  // Galerias de prova e entrega (ESPEC-FASES-2-4 A.18 e F.4): client_admin e client_viewer.
  galleries: (ctx) => can(ctx, galleryPolicy, 'viewAny'),
  // Contratos (ESPEC-FASES-2-4 A.18 e G.2.7): orçamentos e contratos, só o client_admin
  // (`commercial.portal`); o client_viewer não vê valores (a URL dá 403 pela policy).
  contracts: (ctx) => isClient(ctx) && can(ctx, quotePolicy, 'viewAny'),
  reports: (ctx) => can(ctx, reportPolicy, 'viewAny'),
  // Pagamentos (ESPEC-FASES-2-4 A.18, H.4 e H.2.6): `finance.portal`, que só o client_admin tem;
  // o client_viewer não vê valores (a URL dá 403 pela policy). Entrada explícita: o mapa é Partial.
  payments: (ctx) => isClient(ctx) && allowsGlobally(ctx, WebappPermission.FinancePortal),
  // Pedidos de material (ESPEC-FASE-5, A-D19 e FA.5; trilha A2): `briefs.view` + módulo
  // `briefings`, no lugar do "Solicitações" em breve. A página confere de novo.
  briefs: (ctx) => isClient(ctx) && can(ctx, materialRequestPolicy, 'viewAny'),
};

/** A mesma checagem do menu do portal, para uma chave (os itens sem checagem abrem sempre). */
export function canOpenPortalArea(ctx: RequestContext, key: PortalNavKey): boolean {
  return PORTAL_CAN_OPEN[key]?.(ctx) ?? true;
}

export function portalNavigationFor(ctx: RequestContext): PortalNavKey[] {
  return PORTAL_NAV.filter((item) => PORTAL_CAN_OPEN[item.key]?.(ctx) ?? true).map(
    (item) => item.key,
  );
}
