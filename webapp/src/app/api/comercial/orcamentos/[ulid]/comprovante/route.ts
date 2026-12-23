import { resolveQuoteReceipt } from '@/server/modules/commercial/pdf-job';
import { commercialPdfResponse } from '@/server/modules/commercial/pdf-response';

/**
 * Comprovante do aceite do orçamento (ESPEC-FASES-2-4, A.10; passo C6), para quem vê o orçamento.
 * A regra mora em `resolveQuoteReceipt`.
 */
async function handle(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  return commercialPdfResponse(request, (ctx) => resolveQuoteReceipt(ctx, ulid));
}

export const GET = handle;
export const HEAD = handle;
