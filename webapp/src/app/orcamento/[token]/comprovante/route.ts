import { publicQuoteFileResponse } from '@/server/modules/commercial/public-pdf-response';
import { resolvePublicQuoteReceipt } from '@/server/modules/commercial/public-quote';

/**
 * "Baixar comprovante" pelo link da versão aceita (ESPEC-FASES-2-4, G.2.5 item 6; passo C11a): o
 * PDF do aceite (em preparo → a página com "tente de novo em alguns segundos"). A regra mora em
 * `resolvePublicQuoteReceipt`, do C6.
 */
async function handle(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return publicQuoteFileResponse(request, token, () => resolvePublicQuoteReceipt(token));
}

export const GET = handle;
export const HEAD = handle;
