import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency } from '../policy';
import { contractPolicy } from './contract';
import { quotePolicy } from './quote';
import type { CommercialLinkRecord } from './records';

/**
 * Link público do comercial (ESPEC-FASES-2-4, A.4 e G.4): só a agência vê, reemite e revoga,
 * pelo documento pai (orçamento: `manageLinks`; contrato: `manageSigners`). Sem pai, nega. O
 * cliente nunca vê os links (nem no portal): o link é a credencial de quem o recebeu.
 */
function view(ctx: RequestContext, link: CommercialLinkRecord): boolean {
  if (link.quote !== null) {
    return quotePolicy.viewTrail(ctx, link.quote);
  }
  return link.contract !== null && contractPolicy.viewTrail(ctx, link.contract);
}

function manage(ctx: RequestContext, link: CommercialLinkRecord): boolean {
  if (link.quote !== null) {
    return quotePolicy.manageLinks(ctx, link.quote);
  }
  return link.contract !== null && contractPolicy.manageSigners(ctx, link.contract);
}

export const commercialLinkPolicy = definePolicy({
  viewAny: (ctx) => isAgency(ctx) && allowsGlobally(ctx, WebappPermission.CommercialView),
  view,
  create: (ctx: RequestContext) =>
    isAgency(ctx) && allowsGlobally(ctx, WebappPermission.CommercialManage),
  update: manage,
  delete: manage,
  revoke: manage,
});
