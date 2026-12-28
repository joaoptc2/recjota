import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency } from '../policy';

/**
 * Catálogo de serviços da agência (ESPEC-FASES-2-4, G.4; sem cliente): quem vê o comercial vê o
 * catálogo; cadastrar, mudar e arquivar é de quem configura (`commercial.configure`, owner e
 * admin). O item nunca se apaga: os orçamentos guardam a cópia.
 */
const agencyHas = (ctx: RequestContext, permission: WebappPermission) =>
  isAgency(ctx) && allowsGlobally(ctx, permission);

export const serviceCatalogItemPolicy = definePolicy({
  viewAny: (ctx) => agencyHas(ctx, WebappPermission.CommercialView),
  view: (ctx, _item: unknown) => agencyHas(ctx, WebappPermission.CommercialView),
  create: (ctx: RequestContext) => agencyHas(ctx, WebappPermission.CommercialConfigure),
  update: (ctx, _item: unknown) => agencyHas(ctx, WebappPermission.CommercialConfigure),
  /** Arquivar. */
  delete: (ctx, _item: unknown) => agencyHas(ctx, WebappPermission.CommercialConfigure),
});
