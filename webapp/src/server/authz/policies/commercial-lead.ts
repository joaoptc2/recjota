import 'server-only';
import { AppModule, LeadStatus } from '@/shared/enums';
import type { RequestContext } from '../context';
import { Permission, WebappPermission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency, seesEveryClient } from '../policy';
import type { CommercialLeadRecord } from './records';

/**
 * Contato em negociação: quem pediu orçamento e ainda não é cliente (ESPEC-FASES-2-4, G.4).
 *
 * - Vê quem faz orçamentos (`commercial.manage`) e, entre esses, quem vê todos os clientes
 *   (owner e admin), o responsável pelo contato ou quem o cadastrou.
 * - Excluir é só de owner e admin, e só do contato que não virou cliente (o convertido sai pela
 *   exclusão LGPD do cliente).
 * - Converter em cliente exige `clients.create` (do Laravel: owner e admin; o gestor pede a eles,
 *   E.1 I8).
 */
function view(ctx: RequestContext, lead: CommercialLeadRecord): boolean {
  if (!isAgency(ctx) || !allowsGlobally(ctx, WebappPermission.CommercialManage)) {
    return false;
  }
  if (seesEveryClient(ctx)) {
    return true;
  }
  const userId = ctx.user?.id;
  return userId !== undefined && (lead.ownerUserId === userId || lead.createdBy === userId);
}

const open = (lead: CommercialLeadRecord) => lead.status !== LeadStatus.Converted;

export const commercialLeadPolicy = definePolicy({
  viewAny: (ctx) => isAgency(ctx) && allowsGlobally(ctx, WebappPermission.CommercialManage),
  view,
  create: (ctx: RequestContext) =>
    isAgency(ctx) && allowsGlobally(ctx, WebappPermission.CommercialManage),
  update: (ctx, lead: CommercialLeadRecord) => view(ctx, lead) && open(lead),
  delete: (ctx, lead: CommercialLeadRecord) =>
    view(ctx, lead) && seesEveryClient(ctx) && open(lead),
  convert: (ctx, lead: CommercialLeadRecord) =>
    view(ctx, lead) &&
    open(lead) &&
    allowsGlobally(ctx, Permission.ClientsCreate, AppModule.Comercial),
});
