import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency, isClient } from '../policy';
import { agencyManagesFinanceEntry, financeEntryPolicy } from './finance-entry';
import { financeInvoicePolicy } from './finance-invoice';
import type { FinanceFileRecord } from './records';

/**
 * Arquivo do financeiro (comprovante, boleto, PDF e XML da nota; ESPEC-FASES-2-4, H.4): ver como o
 * dono (o título ou a nota); o cliente no portal só quando o arquivo está `visible_to_client` e
 * ele vê o dono. Enviar e remover com `finance.manage`. Sem dono carregado, nega. O pagador pelo
 * link não tem usuário: o caso de uso da página confere o token e o `visible_to_client` (H.9).
 */

function ownerSeen(ctx: RequestContext, file: FinanceFileRecord): boolean {
  if (file.entry !== null) {
    return financeEntryPolicy.view(ctx, file.entry);
  }
  return file.invoice !== null && financeInvoicePolicy.view(ctx, file.invoice);
}

function manage(ctx: RequestContext, file: FinanceFileRecord): boolean {
  if (!isAgency(ctx)) {
    return false;
  }
  if (file.entry !== null) {
    return agencyManagesFinanceEntry(ctx, file.entry);
  }
  return file.invoice !== null && allowsGlobally(ctx, WebappPermission.FinanceManage);
}

export const financeFilePolicy = definePolicy({
  viewAny: (ctx) => financeEntryPolicy.viewAny(ctx) || financeInvoicePolicy.viewAny(ctx),
  view: (ctx, file: FinanceFileRecord) =>
    (!isClient(ctx) || file.visibleToClient) && ownerSeen(ctx, file),
  create: (ctx) => isAgency(ctx) && allowsGlobally(ctx, WebappPermission.FinanceManage),
  /** Mudar o que o cliente vê. */
  update: manage,
  /** Remover (o caso de uso apaga o arquivo do disco junto). */
  delete: manage,
});
