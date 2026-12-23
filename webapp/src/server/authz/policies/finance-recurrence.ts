import 'server-only';
import { FinanceRecurrenceStatus } from '@/shared/enums';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency } from '../policy';
import type { ClientOwned, FinanceRecurrenceRecord } from './records';

/**
 * Fee mensal (ESPEC-FASES-2-4, H.4): ver com `finance.receivables` no cliente alcançado (o gestor
 * vê o fee dos vinculados na página do cliente); criar, reajustar, pausar, retomar e encerrar com
 * `finance.manage`. O encerrado não muda mais. O cliente não vê o fee (vê os títulos que ele gera).
 */

function managed(ctx: RequestContext, recurrence: FinanceRecurrenceRecord): boolean {
  return isAgency(ctx) && allows(ctx, WebappPermission.FinanceManage, recurrence.clientId);
}

const goesTo =
  (to: FinanceRecurrenceStatus) => (ctx: RequestContext, recurrence: FinanceRecurrenceRecord) =>
    managed(ctx, recurrence) && FinanceRecurrenceStatus.canTransitionTo(recurrence.status, to);

const notEnded = (ctx: RequestContext, recurrence: FinanceRecurrenceRecord) =>
  managed(ctx, recurrence) && recurrence.status !== FinanceRecurrenceStatus.Ended;

export const financeRecurrencePolicy = definePolicy({
  viewAny: (ctx) => isAgency(ctx) && allowsGlobally(ctx, WebappPermission.FinanceReceivables),
  view: (ctx, recurrence: FinanceRecurrenceRecord) =>
    isAgency(ctx) && allows(ctx, WebappPermission.FinanceReceivables, recurrence.clientId),
  /** Criar: com o cliente informado, também o alcance dele. */
  create: (ctx: RequestContext, target?: ClientOwned) =>
    isAgency(ctx) &&
    (target === undefined
      ? allowsGlobally(ctx, WebappPermission.FinanceManage)
      : allows(ctx, WebappPermission.FinanceManage, target.clientId)),
  update: notEnded,
  /** Sem exclusão na tela; se houver, os títulos gerados ficam (`recurrence_id` vira nulo). */
  delete: managed,
  adjust: notEnded,
  pause: goesTo(FinanceRecurrenceStatus.Paused),
  resume: goesTo(FinanceRecurrenceStatus.Active),
  end: goesTo(FinanceRecurrenceStatus.Ended),
});
