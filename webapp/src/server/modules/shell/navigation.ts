import 'server-only';
import type { RequestContext } from '@/server/authz/context';
import {
  briefPolicy,
  campaignPolicy,
  clientPolicy,
  mediaAssetPolicy,
  postPolicy,
  reportPolicy,
  settingPolicy,
  socialAccountPolicy,
  taskPolicy,
} from '@/server/authz/policies';
import { can } from '@/server/authz/policy';
import { AGENCY_NAV, type AgencyNavKey, PORTAL_NAV, type PortalNavKey } from '@/shared/navigation';

/**
 * Quem pode abrir cada área do painel — a mesma checagem que a página faz
 * ao abrir (TELAS-092 a TELAS-095). O menu esconde o que a pessoa não pode
 * abrir (no Laravel, "Integrações" e "Configurações" apareciam para todos e
 * davam 403 ao clicar, TELAS-033; decisão em docs/ARQUITETURA.md, seção 15).
 */
const CAN_OPEN: Record<AgencyNavKey, (ctx: RequestContext) => boolean> = {
  dashboard: () => true,
  clients: (ctx) => can(ctx, clientPolicy, 'viewAny'),
  calendar: (ctx) => can(ctx, postPolicy, 'viewAny'),
  approvals: (ctx) => can(ctx, postPolicy, 'viewAny'),
  media: (ctx) => can(ctx, mediaAssetPolicy, 'viewAny'),
  tasks: (ctx) => can(ctx, taskPolicy, 'viewAny'),
  campaigns: (ctx) => can(ctx, campaignPolicy, 'viewAny'),
  briefs: (ctx) => can(ctx, briefPolicy, 'viewAny'),
  reports: (ctx) => can(ctx, reportPolicy, 'viewAny'),
  integrations: (ctx) => can(ctx, socialAccountPolicy, 'viewAny'),
  settings: (ctx) => can(ctx, settingPolicy, 'viewAny'),
};

export function canOpenAgencyArea(ctx: RequestContext, key: AgencyNavKey): boolean {
  return CAN_OPEN[key](ctx);
}

/** Chaves dos itens do menu do painel que o usuário pode abrir, na ordem do Laravel. */
export function agencyNavigationFor(ctx: RequestContext): AgencyNavKey[] {
  return AGENCY_NAV.filter((item) => canOpenAgencyArea(ctx, item.key)).map((item) => item.key);
}

/**
 * Itens do menu do portal que o usuário vê: "Seu painel" e os "em breve"
 * sempre; Aprovações com `posts.view` e Relatórios com `reports.view` — a
 * mesma checagem das páginas. No Laravel os dois ficavam no menu para o
 * usuário do cliente sem papel, que recebia 403 ao abrir (TELAS-419); o
 * painel da agência já filtrava assim (ARQUITETURA, seção 15).
 */
const PORTAL_CAN_OPEN: Partial<Record<PortalNavKey, (ctx: RequestContext) => boolean>> = {
  approvals: (ctx) => can(ctx, postPolicy, 'viewAny'),
  reports: (ctx) => can(ctx, reportPolicy, 'viewAny'),
};

export function portalNavigationFor(ctx: RequestContext): PortalNavKey[] {
  return PORTAL_NAV.filter((item) => PORTAL_CAN_OPEN[item.key]?.(ctx) ?? true).map(
    (item) => item.key,
  );
}
