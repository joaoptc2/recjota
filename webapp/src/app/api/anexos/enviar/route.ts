import { receiveAttachmentRequest } from '@/server/lib/attachments';
import { siteHostRedirect } from '@/server/lib/site-host';

/**
 * Envio de anexo (ESPEC-FASES-2-4, A.12; passo C3): `POST
 * /api/anexos/enviar?alvo=<alvo>&id=<ulid>`, corpo = o próprio arquivo (não multipart), nome no
 * cabeçalho `X-Filename`. Responde o `ActionResult` em JSON (`{ uploadUlid }` no sucesso).
 *
 * Fora do `matcher` do `src/proxy.ts` (o proxy guardaria o corpo em memória até 3 MB e cortaria o
 * resto em silêncio): a regra do domínio do site vale aqui, e a mesma origem, a sessão e a
 * autorização do alvo são conferidas por `receiveAttachmentRequest` **antes** de ler o corpo.
 */
export async function POST(request: Request) {
  const elsewhere = siteHostRedirect(request);
  if (elsewhere !== null) {
    await request.body?.cancel().catch(() => undefined);
    return elsewhere;
  }
  const result = await receiveAttachmentRequest(request);
  return Response.json(result, {
    status: result.ok ? 200 : result.status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

/**
 * `GET` (e o `HEAD`): o envio é só por `POST`. No domínio do site, o 308 para o `APP_URL`; no do
 * painel, 405 com `Allow: POST`, sem corpo.
 */
export async function GET(request: Request) {
  return (
    siteHostRedirect(request) ??
    new Response(null, {
      status: 405,
      headers: {
        Allow: 'POST',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  );
}
