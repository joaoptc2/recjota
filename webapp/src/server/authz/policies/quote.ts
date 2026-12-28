import 'server-only';
import { QuoteStatus } from '@/shared/enums';
import type { RequestContext } from '../context';
import type { ExclusivePermission } from '../modules';
import { WebappPermission } from '../permissions';
import {
  allows,
  allowsGlobally,
  definePolicy,
  isAgency,
  isClient,
  seesEveryClient,
} from '../policy';
import type { QuoteRecord } from './records';

/**
 * Orçamento (ESPEC-FASES-2-4, G.4; só do webapp, sem model no Laravel).
 *
 * - Agência: ver com `commercial.view`, fazer e mexer com `commercial.manage` (owner, admin,
 *   gestor; o criador não vê o comercial). Com cliente, sempre no cliente alcançado (`allows`);
 *   com contato (quem ainda não é cliente), quem vê todos os clientes (owner e admin), o
 *   responsável pelo orçamento ou o responsável pelo contato.
 * - Cliente (portal): o `client_admin` vê os orçamentos do próprio cliente (`commercial.portal`),
 *   nunca o rascunho, e aceita o que está enviado. O `client_viewer` não vê (valores).
 * - O cliente pelo link não tem usuário: o caso de uso confere o link (G.4, "O que o cliente pelo
 *   link pode e não pode").
 */

/** A agência alcança o orçamento com esta permissão (cliente pelo `allows`; contato pelo responsável). */
function agencyReaches(
  ctx: RequestContext,
  quote: QuoteRecord,
  permission: ExclusivePermission,
): boolean {
  if (!isAgency(ctx)) {
    return false;
  }
  if (quote.clientId !== null) {
    return allows(ctx, permission, quote.clientId);
  }
  if (quote.leadId === null || !allowsGlobally(ctx, permission)) {
    return false;
  }
  if (seesEveryClient(ctx)) {
    return true;
  }
  const userId = ctx.user?.id;
  return userId !== undefined && (quote.ownerUserId === userId || quote.leadOwnerUserId === userId);
}

function portalReaches(ctx: RequestContext, quote: QuoteRecord): boolean {
  return (
    isClient(ctx) &&
    quote.clientId !== null &&
    QuoteStatus.clientCanSee(quote.status) &&
    allows(ctx, WebappPermission.CommercialPortal, quote.clientId)
  );
}

function view(ctx: RequestContext, quote: QuoteRecord): boolean {
  return agencyReaches(ctx, quote, WebappPermission.CommercialView) || portalReaches(ctx, quote);
}

function manage(ctx: RequestContext, quote: QuoteRecord): boolean {
  return agencyReaches(ctx, quote, WebappPermission.CommercialManage);
}

/** Editar o rascunho: aceito e cancelado não mudam mais. */
function update(ctx: RequestContext, quote: QuoteRecord): boolean {
  return manage(ctx, quote) && QuoteStatus.isEditable(quote.status);
}

export const quotePolicy = definePolicy({
  viewAny: (ctx) =>
    (isAgency(ctx) && allowsGlobally(ctx, WebappPermission.CommercialView)) ||
    (isClient(ctx) && allowsGlobally(ctx, WebappPermission.CommercialPortal)),
  view,
  /** Criar: a agência com `commercial.manage`; o alcance do cliente ou do contato é conferido no caso de uso. */
  create: (ctx: RequestContext) =>
    isAgency(ctx) && allowsGlobally(ctx, WebappPermission.CommercialManage),
  update,
  /** Apagar de vez: só o rascunho que nunca recebeu número. */
  delete: (ctx, quote: QuoteRecord) =>
    manage(ctx, quote) && quote.status === QuoteStatus.Draft && (quote.numberSeq ?? null) === null,
  send: update,
  revise: (ctx, quote: QuoteRecord) => manage(ctx, quote) && QuoteStatus.isRevisable(quote.status),
  cancel: (ctx, quote: QuoteRecord) =>
    manage(ctx, quote) && QuoteStatus.canTransitionTo(quote.status, QuoteStatus.Canceled),
  manageLinks: manage,
  /** A trilha (IPs, eventos, hashes) é só da agência. */
  viewTrail: (ctx, quote: QuoteRecord) =>
    agencyReaches(ctx, quote, WebappPermission.CommercialView),
  /** Aceite informado (C-D12): só owner e admin, com anexo (conferido no caso de uso). */
  registerReportedAcceptance: (ctx, quote: QuoteRecord) =>
    update(ctx, quote) && seesEveryClient(ctx),
  /** Aceitar no portal: o `client_admin` do cliente, com o orçamento enviado. */
  acceptInPortal: (ctx, quote: QuoteRecord) =>
    portalReaches(ctx, quote) && quote.status === QuoteStatus.Sent,
  downloadPdf: view,
});
