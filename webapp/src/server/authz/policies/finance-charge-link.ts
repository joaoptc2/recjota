import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency } from '../policy';
import { financeEntryPolicy } from './finance-entry';
import type { ClientOwned, FinanceEntryRecord } from './records';

/**
 * Link de cobrança `/pagar/<token>` (ESPEC-FASES-2-4, A.4 e H.4): emitir, ver e revogar com
 * `finance.receivables` no cliente alcançado (o gestor cobra os vinculados). O cliente nunca vê os
 * links (o link é a credencial de quem o recebeu). Revoga, nunca apaga (`delete` sempre falso):
 * a linha só sai em cascata com o título ou o cliente.
 */

function reaches(ctx: RequestContext, link: ClientOwned): boolean {
  return isAgency(ctx) && allows(ctx, WebappPermission.FinanceReceivables, link.clientId);
}

export const financeChargeLinkPolicy = definePolicy({
  viewAny: (ctx) => isAgency(ctx) && allowsGlobally(ctx, WebappPermission.FinanceReceivables),
  view: reaches,
  /** Emitir: com o título informado, o a receber em aberto que a pessoa cobra. */
  create: (ctx: RequestContext, entry?: FinanceEntryRecord) =>
    entry === undefined
      ? isAgency(ctx) && allowsGlobally(ctx, WebappPermission.FinanceReceivables)
      : financeEntryPolicy.collect(ctx, entry),
  update: reaches,
  delete: (_ctx, _link: ClientOwned) => false,
  revoke: reaches,
});
