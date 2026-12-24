import 'server-only';
import { contentDisposition, fileResponse } from '@/server/lib/file-response';
import { getStorage } from '@/server/storage';
import { META_MIME_EXTENSIONS, resolvePublicMedia } from './public-url';

/**
 * Resposta da mídia pública que a Meta baixa na publicação: `/m/<token>.<ext>`, URL assinada
 * com HMAC e vencimento de 6 a 7 h (Adaptações para a VPS, item 1), servindo o original direto
 * do `STORAGE_PATH`, **sem cópia**. Sem sessão: quem autoriza é a assinatura. `Content-Type`
 * exato (o MIME real conferido ao emitir a URL), `X-Robots-Tag: noindex, nofollow, noarchive`,
 * `Cache-Control: private, max-age=600` (os do `.htaccess` da ponte do Laravel), `Range` para
 * vídeo. Não há listagem: `/m` sem token não existe. Token adulterado, malformado ou de outro
 * propósito → 404; vencido → 410. O `Content-Length` gravado aqui não chega ao cliente no
 * servidor de verdade (o Next o descarta; ARQUITETURA, seções 17 e 25).
 */
const ROBOTS = 'noindex, nofollow, noarchive';

export async function publicMediaResponse(
  token: string,
  method: string,
  rangeHeader: string | null,
): Promise<Response> {
  const resolved = await resolvePublicMedia(token);
  if (!resolved.ok) {
    return new Response(null, {
      status: resolved.status,
      headers: {
        'Cache-Control': 'no-store',
        'X-Robots-Tag': ROBOTS,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
  return fileResponse({
    storage: getStorage(),
    relativePath: resolved.relativePath,
    info: resolved.info,
    contentType: resolved.mime,
    method,
    rangeHeader,
    headers: {
      'Cache-Control': 'private, max-age=600',
      'X-Robots-Tag': ROBOTS,
      'Content-Disposition': contentDisposition(
        'inline',
        `${resolved.ulid}.${META_MIME_EXTENSIONS[resolved.mime]}`,
      ),
    },
  });
}
