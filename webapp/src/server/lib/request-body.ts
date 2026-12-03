import 'server-only';
import { FORM_ERROR_KEY, PayloadTooLargeError, ValidationError } from './errors';

/**
 * Leitura do corpo de Route Handlers com teto de tamanho (envio de arquivo
 * fora das Server Actions, que ficam no limite padrão de 1 MB do Next).
 *
 * - `Content-Length` acima do teto → `PayloadTooLargeError` (413) sem ler;
 * - sem `Content-Length` (envio em partes), para de ler assim que passa do
 *   teto, sem guardar o resto.
 *
 * O proxy do Next (`src/proxy.ts`) guarda o corpo de toda requisição até
 * `experimental.proxyClientMaxBodySize` (next.config.ts) e **corta em
 * silêncio** o que passar disso: o teto daqui precisa ficar abaixo daquele
 * (o teste de `next.config.ts` confere), para um corpo cortado nunca parecer
 * completo.
 */
export async function readBodyWithLimit(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = request.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > maxBytes) {
    await request.body?.cancel().catch(() => undefined);
    throw new PayloadTooLargeError(maxBytes);
  }
  if (request.body === null) {
    return new Uint8Array(0);
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new PayloadTooLargeError(maxBytes);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/**
 * Formulário (`multipart/form-data` ou urlencoded) lido com teto. Corpo que
 * não é formulário → `ValidationError` geral com `invalidMessage`.
 */
export async function readFormDataWithLimit(
  request: Request,
  maxBytes: number,
  invalidMessage: string,
): Promise<FormData> {
  const body = await readBodyWithLimit(request, maxBytes);
  const contentType = request.headers.get('content-type') ?? '';
  try {
    return await new Response(body as BodyInit, {
      headers: { 'content-type': contentType },
    }).formData();
  } catch {
    throw ValidationError.field(FORM_ERROR_KEY, invalidMessage);
  }
}
