import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency } from '../policy';
import type { ClientOwned } from './records';

/**
 * Perfil de cobrança do cliente (contato, e-mail e WhatsApp de cobrança, lembretes; ESPEC-FASES-2-4,
 * H.4): ver, criar e editar com `finance.receivables` no cliente alcançado (o gestor edita o
 * contato de cobrança dos vinculados); apagar com `finance.manage`. O cliente não vê o perfil.
 */

function reaches(ctx: RequestContext, profile: ClientOwned): boolean {
  return isAgency(ctx) && allows(ctx, WebappPermission.FinanceReceivables, profile.clientId);
}

export const financeClientProfilePolicy = definePolicy({
  viewAny: (ctx) => isAgency(ctx) && allowsGlobally(ctx, WebappPermission.FinanceReceivables),
  view: reaches,
  /** Criar: com o cliente informado, também o alcance dele. */
  create: (ctx: RequestContext, target?: ClientOwned) =>
    isAgency(ctx) &&
    (target === undefined
      ? allowsGlobally(ctx, WebappPermission.FinanceReceivables)
      : allows(ctx, WebappPermission.FinanceReceivables, target.clientId)),
  update: reaches,
  delete: (ctx, profile: ClientOwned) =>
    isAgency(ctx) && allows(ctx, WebappPermission.FinanceManage, profile.clientId),
});
