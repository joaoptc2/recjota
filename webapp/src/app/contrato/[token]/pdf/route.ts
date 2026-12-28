import { resolvePublicContractPdf } from '@/server/modules/commercial/public-contract';
import { publicContractFileResponse } from '@/server/modules/commercial/public-pdf-response';

/**
 * "Baixar PDF" pelo link do contrato (ESPEC-FASES-2-4, G.6; passo C11b): o enviado enquanto falta
 * assinar, o final depois de todos; limites por IP e por link; as recusas respondem como a página
 * (a regra mora em `resolvePublicContractPdf`, do C7b). Cabeçalhos de token vêm do proxy.
 */
async function handle(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return publicContractFileResponse(request, token, () => resolvePublicContractPdf(token));
}

export const GET = handle;
export const HEAD = handle;
