import { portalPaymentFileResponse } from '@/server/modules/finance/payment-file-response';

/**
 * Arquivo de um pagamento no portal (ESPEC-FASES-2-4, H.7; passo F4-12): só o `client_admin` do
 * cliente, só arquivo do próprio título (ou a nota dele) marcado "Mostrar ao cliente". Sem sessão →
 * 401; título de outro cliente ou arquivo oculto → 403 (policy); arquivo de outro título ou sumido →
 * 404, com a página própria e "Voltar para Pagamentos".
 */
async function handle(
  request: Request,
  { params }: { params: Promise<{ ulid: string; fileUlid: string }> },
) {
  const { ulid, fileUlid } = await params;
  return portalPaymentFileResponse(request, ulid, fileUlid);
}

export const GET = handle;
export const HEAD = handle;
