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
