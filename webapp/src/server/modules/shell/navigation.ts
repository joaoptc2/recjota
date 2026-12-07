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
import { AGENCY_NAV, type AgencyNavKey } from '@/shared/navigation';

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
