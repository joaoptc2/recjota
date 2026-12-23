import 'server-only';
import { QuoteVersionStatus } from '@/shared/enums';
import type { RequestContext } from '../context';
import { definePolicy, isAgency } from '../policy';
import { quotePolicy } from './quote';
import type { QuoteVersionRecord } from './records';

/**
 * Versão do orçamento (o documento; ESPEC-FASES-2-4, G.4): delega ao orçamento pai e, sem pai,
 * nega. O cliente (portal) só enxerga a versão enviada e as substituídas, nunca o rascunho nem a
 * descartada; só o rascunho muda ou é descartado.
 */
function view(ctx: RequestContext, version: QuoteVersionRecord): boolean {
  return (
    version.quote !== null &&
    quotePolicy.view(ctx, version.quote) &&
    (isAgency(ctx) || QuoteVersionStatus.clientCanSee(version.status))
  );
}

function editDraft(ctx: RequestContext, version: QuoteVersionRecord): boolean {
  return (
    version.quote !== null &&
    version.status === QuoteVersionStatus.Draft &&
    quotePolicy.update(ctx, version.quote)
  );
}

export const quoteVersionPolicy = definePolicy({
  viewAny: (ctx) => quotePolicy.viewAny(ctx),
  view,
  /** Versão nova = "Criar nova versão" (o caso de uso confere `quotePolicy.revise` no pai). */
  create: (ctx: RequestContext) => quotePolicy.create(ctx),
  update: editDraft,
  /** Descartar o rascunho. */
  delete: editDraft,
  downloadPdf: (ctx, version: QuoteVersionRecord) =>
    view(ctx, version) && version.status !== QuoteVersionStatus.Draft,
});
