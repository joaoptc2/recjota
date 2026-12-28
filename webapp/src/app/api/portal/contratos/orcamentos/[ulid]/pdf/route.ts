import { resolvePortalQuotePdf } from '@/server/modules/commercial/pdf-job';
import { commercialPdfResponse } from '@/server/modules/commercial/pdf-response';

/**
 * PDF do orçamento no portal (ESPEC-FASES-2-4, D.3; passo C6): só a versão que vale para o cliente
 * (a aceita ou a enviada que espera resposta). A regra mora em `resolvePortalQuotePdf`.
 */
async function handle(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  return commercialPdfResponse(request, (ctx) => resolvePortalQuotePdf(ctx, ulid));
}

export const GET = handle;
export const HEAD = handle;
