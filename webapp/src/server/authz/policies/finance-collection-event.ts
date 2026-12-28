import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency } from '../policy';
import { financeEntryPolicy } from './finance-entry';
import type { ClientOwned, FinanceEntryRecord } from './records';

/**
 * Histórico de cobrança (lembretes, contatos, "Já paguei"; ESPEC-FASES-2-4, H.4): ver e registrar
 * com `finance.receivables` no cliente alcançado. É histórico: não se edita nem se apaga (só sai
 * em cascata com o título ou o cliente). O cliente não vê o histórico.
 */

export const financeCollectionEventPolicy = definePolicy({
  viewAny: (ctx) => isAgency(ctx) && allowsGlobally(ctx, WebappPermission.FinanceReceivables),
  view: (ctx, event: ClientOwned) =>
    isAgency(ctx) && allows(ctx, WebappPermission.FinanceReceivables, event.clientId),
  /** Registrar contato: com o título informado, o a receber do cliente que a pessoa cobra. */
  create: (ctx: RequestContext, entry?: FinanceEntryRecord) =>
    entry === undefined
      ? isAgency(ctx) && allowsGlobally(ctx, WebappPermission.FinanceReceivables)
      : financeEntryPolicy.recordContact(ctx, entry),
  update: (_ctx, _event: ClientOwned) => false,
  delete: (_ctx, _event: ClientOwned) => false,
});
