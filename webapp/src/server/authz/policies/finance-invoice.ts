import 'server-only';
import { FinanceInvoiceStatus } from '@/shared/enums';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency, isClient } from '../policy';
import type { FinanceInvoiceRecord } from './records';

/**
 * Nota fiscal registrada (NFS-e do Emissor Nacional; ESPEC-FASES-2-4, H.4): a lista de notas é
 * da agência (`finance.view` global); registrar e cancelar com `finance.manage`. No portal, o
 * `client_admin` vê a nota emitida do próprio cliente marcada `visible_to_client`. Nunca se apaga
 * (`delete` sempre falso): é cancelada, e a anonimizada fica pela retenção fiscal.
 */

function agencySees(ctx: RequestContext): boolean {
  return isAgency(ctx) && allowsGlobally(ctx, WebappPermission.FinanceView);
}

function manage(ctx: RequestContext): boolean {
  return isAgency(ctx) && allowsGlobally(ctx, WebappPermission.FinanceManage);
}

function portalSees(ctx: RequestContext, invoice: FinanceInvoiceRecord): boolean {
  return (
    isClient(ctx) &&
    invoice.clientId !== null &&
    invoice.status === FinanceInvoiceStatus.Issued &&
    invoice.visibleToClient &&
    allows(ctx, WebappPermission.FinancePortal, invoice.clientId)
  );
}

export const financeInvoicePolicy = definePolicy({
  viewAny: (ctx) =>
    agencySees(ctx) || (isClient(ctx) && allowsGlobally(ctx, WebappPermission.FinancePortal)),
  view: (ctx, invoice: FinanceInvoiceRecord) => agencySees(ctx) || portalSees(ctx, invoice),
  create: manage,
  /** Editar (o que o cliente vê, a chave, o link): só a emitida. */
  update: (ctx, invoice: FinanceInvoiceRecord) =>
    manage(ctx) && invoice.status === FinanceInvoiceStatus.Issued,
  delete: (_ctx, _invoice: FinanceInvoiceRecord) => false,
  cancel: (ctx: RequestContext, invoice: FinanceInvoiceRecord) =>
    manage(ctx) &&
    FinanceInvoiceStatus.canTransitionTo(invoice.status, FinanceInvoiceStatus.Canceled),
});
