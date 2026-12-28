import 'server-only';
import type { RequestContext } from '../context';
import { Permission } from '../permissions';
import { allows, allowsGlobally, definePolicy, isAgency } from '../policy';
import type { ClientOwned } from './records';

/** ../app/Policies/ReportPolicy.php (AUTH-158): cliente baixa; só a agência gera e apaga. */
function view(ctx: RequestContext, report: ClientOwned): boolean {
  return allows(ctx, Permission.ReportsView, report.clientId);
}

function manage(ctx: RequestContext, report: ClientOwned): boolean {
  return isAgency(ctx) && view(ctx, report);
}

export const reportPolicy = definePolicy({
  viewAny: (ctx) => allowsGlobally(ctx, Permission.ReportsView),
  view,
  create: (ctx) => isAgency(ctx) && allowsGlobally(ctx, Permission.ReportsView),
  update: manage,
  delete: manage,
  restore: manage,
  forceDelete: manage,
});
