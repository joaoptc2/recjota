import { resolveQuoteVersionPdf } from '@/server/modules/commercial/pdf-job';
import { commercialPdfResponse } from '@/server/modules/commercial/pdf-response';

/**
 * PDF de uma versão enviada do orçamento, para a agência (ESPEC-FASES-2-4, A.7; passo C5). A regra
 * (policy, versão congelada, PDF pronto) mora em `resolveQuoteVersionPdf`.
 */
async function handle(
  request: Request,
  { params }: { params: Promise<{ ulid: string; versao: string }> },
) {
  const { ulid, versao } = await params;
  return commercialPdfResponse(request, (ctx) => resolveQuoteVersionPdf(ctx, ulid, versao));
}

export const GET = handle;
export const HEAD = handle;
