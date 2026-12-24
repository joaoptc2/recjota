import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency } from '../policy';

/**
 * Configurações → Comercial (ESPEC-FASES-2-4, G.4; linha única da agência, criada sob demanda por
 * `ensureCommercialSettings`): quem vê o comercial lê; só quem configura salva. Nunca se cria nem
 * se apaga por aqui.
 */
const agencyHas = (ctx: RequestContext, permission: WebappPermission) =>
  isAgency(ctx) && allowsGlobally(ctx, permission);

export const commercialSettingsPolicy = definePolicy({
  viewAny: (ctx) => agencyHas(ctx, WebappPermission.CommercialView),
  view: (ctx, _settings: unknown) => agencyHas(ctx, WebappPermission.CommercialView),
  create: (_ctx: RequestContext) => false,
  update: (ctx, _settings: unknown) => agencyHas(ctx, WebappPermission.CommercialConfigure),
  delete: (_ctx, _settings: unknown) => false,
});
