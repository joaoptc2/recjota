import { publicQuoteFileResponse } from '@/server/modules/commercial/public-pdf-response';
import { resolvePublicQuotePdf } from '@/server/modules/commercial/public-quote';

/**
 * "Baixar PDF" pelo link do orçamento (ESPEC-FASES-2-4, G.6; passo C11a): só a versão do link,
 * aberta ou aceita; limites por IP e por link; o resto responde como a página (a regra mora em
 * `resolvePublicQuotePdf`, do C6). Cabeçalhos de token (`no-referrer`, `noindex`) vêm do proxy.
 */
async function handle(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return publicQuoteFileResponse(request, token, () => resolvePublicQuotePdf(token));
}

export const GET = handle;
export const HEAD = handle;
