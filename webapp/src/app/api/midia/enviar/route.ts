import { siteHostRedirect } from '@/server/lib/site-host';
import { uploadMediaRequest } from '@/server/modules/media/form-actions';

/**
 * Envio de um arquivo para a biblioteca: `POST
 * /api/midia/enviar?cliente=<ulid>&pasta=<ulid>`, corpo = o próprio arquivo
 * (não multipart), nome original no cabeçalho `X-Filename`. O navegador
 * manda um arquivo por requisição e mostra o progresso e o resultado de
 * cada um. Responde o `ActionResult` em JSON.
 *
 * O corpo vai em stream direto para `STORAGE_PATH/tmp` (sem passar pela
 * memória), com teto de 100 MB. Por isso este caminho fica **fora** do
 * `matcher` do `src/proxy.ts`: o proxy guardaria o corpo inteiro em memória
 * (até `proxyClientMaxBodySize`) e cortaria em silêncio o que passasse.
 * Regras no `uploadMediaRequest` (mesma origem, sessão, permissão no
 * cliente, teto, caso de uso).
 */
export async function POST(request: Request) {
  // Fora do matcher do proxy: a regra do domínio do site (308 para o APP_URL) vale aqui também.
  const elsewhere = siteHostRedirect(request);
  if (elsewhere !== null) {
    return elsewhere;
  }
  const result = await uploadMediaRequest(request);
  return Response.json(result, {
    status: result.ok ? 200 : result.status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

/**
 * `GET` (e o `HEAD`, que o Next deriva dele): o envio é só por `POST`. No domínio do site, o mesmo
 * 308 do `POST` para o caminho e a query no `APP_URL` (resto do achado G13-08 da revisão
 * adversarial; antes respondia o 405 do próprio Next ali mesmo); no domínio do painel, 405 com
 * `Allow: POST`, como o Next responderia, sem corpo e sem ler nada.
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
