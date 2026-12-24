import { chargeLinkFileResponse } from '@/server/modules/finance/payment-file-response';

/**
 * Arquivo pelo link de cobrança (ESPEC-FASES-2-4, H.9; passo F4-12): boleto, comprovante ou nota
 * marcados "Mostrar ao cliente", com o link valendo; limites por IP e por link (a regra mora em
 * `resolveChargeLinkFile`, do F4-6). Recusa → página própria com "Voltar à cobrança". Cabeçalhos
 * de token (`no-referrer`, `noindex`) vêm também do proxy.
 */
async function handle(
  request: Request,
  { params }: { params: Promise<{ token: string; fileUlid: string }> },
) {
  const { token, fileUlid } = await params;
  return chargeLinkFileResponse(request, token, fileUlid);
}

export const GET = handle;
export const HEAD = handle;
