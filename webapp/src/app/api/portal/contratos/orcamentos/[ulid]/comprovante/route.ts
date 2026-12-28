import { commercialPdfResponse } from '@/server/modules/commercial/pdf-response';
import { resolvePortalQuoteReceipt } from '@/server/modules/commercial/queries/portal';

/**
 * Comprovante do aceite no portal (ESPEC-FASES-2-4, G.2.7; passo C11a): o mesmo arquivo do link,
 * pela policy do cliente (`downloadPdf`; o client_viewer recebe 403). Sem aceite → 404; em
 * preparo → 409 com o texto do que fazer.
 */
async function handle(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  return commercialPdfResponse(request, (ctx) => resolvePortalQuoteReceipt(ctx, ulid));
}

export const GET = handle;
export const HEAD = handle;
