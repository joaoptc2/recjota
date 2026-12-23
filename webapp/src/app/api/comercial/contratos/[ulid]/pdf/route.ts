import { resolveContractPdf } from '@/server/modules/commercial/contract-pdf';
import { commercialPdfResponse } from '@/server/modules/commercial/pdf-response';

/**
 * PDF do contrato na agência (ESPEC-FASES-2-4, G.2.4; passo C7b): `?tipo=enviado` (a versão viva
 * enviada para assinatura) ou `?tipo=assinado` (o final com a página de evidências). A regra mora
 * em `resolveContractPdf`.
 */
async function handle(request: Request, { params }: { params: Promise<{ ulid: string }> }) {
  const { ulid } = await params;
  const tipo = new URL(request.url).searchParams.get('tipo');
  return commercialPdfResponse(request, (ctx) => resolveContractPdf(ctx, ulid, tipo));
}

export const GET = handle;
export const HEAD = handle;
