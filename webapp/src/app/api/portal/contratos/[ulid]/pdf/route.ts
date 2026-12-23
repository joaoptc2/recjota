import { resolveContractPdf } from '@/server/modules/commercial/contract-pdf';
import { commercialPdfResponse } from '@/server/modules/commercial/pdf-response';

/**
 * PDF do contrato no portal (ESPEC-FASES-2-4, G.2.7; passo C7b): o assinado quando existe, senão o
 * da versão enviada (`?tipo=` escolhe). Rascunho nunca sai. A regra mora em `resolveContractPdf`.
 */
async function handle(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  const tipo = new URL(request.url).searchParams.get('tipo');
  return commercialPdfResponse(request, (ctx) => resolveContractPdf(ctx, ulid, tipo));
}

export const GET = handle;
export const HEAD = handle;
