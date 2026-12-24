import 'server-only';
import type { RequestContext } from '../context';
import { WebappPermission } from '../permissions';
import { allowsGlobally, definePolicy, isAgency } from '../policy';
import type { FinanceCategoryRecord } from './records';

/**
 * Categoria (ESPEC-FASES-2-4, H.4): da agência. Ver com `finance.view`; criar, renomear e
 * arquivar com `finance.manage`. A categoria de sistema (os modelos de `ensureFinanceDefaults`)
 * só renomeia: nunca arquiva. "Apagar" é arquivar (a usada por um título é `restrict`).
 */

function view(ctx: RequestContext): boolean {
  return isAgency(ctx) && allowsGlobally(ctx, WebappPermission.FinanceView);
}

function manage(ctx: RequestContext): boolean {
  return isAgency(ctx) && allowsGlobally(ctx, WebappPermission.FinanceManage);
}

const archivable = (ctx: RequestContext, category: FinanceCategoryRecord) =>
  manage(ctx) && category.systemKey === null;

export const financeCategoryPolicy = definePolicy({
  viewAny: view,
  view: (ctx, _category: FinanceCategoryRecord) => view(ctx),
  create: manage,
  /** Renomear: inclusive a de sistema. */
  update: (ctx, _category: FinanceCategoryRecord) => manage(ctx),
  delete: archivable,
  archive: archivable,
});
