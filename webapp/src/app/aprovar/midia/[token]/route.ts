import { contentDisposition, fileResponse } from '@/server/lib/file-response';
import { resolveApprovalMedia } from '@/server/modules/approvals/media';
import { getStorage } from '@/server/storage';

/**
 * Mídia e logo da tela do link mágico, para o visitante sem sessão: URL
 * assinada (HMAC, 2 h) presa ao link pelo ULID (Adaptações para a VPS, item
 * 9). Adulterada, de link revogado ou de cliente arquivado → 404; vencida,
 * de link vencido, de post editado ou excluído, ou (no lote) de post que já
 * não aguarda o cliente → 410 (regras em `resolveApprovalMedia`). Só
 * miniatura e preview; `Cache-Control: private`, `nosniff`, `noindex`.
 */
const ROBOTS = 'noindex, nofollow, noarchive';

async function handle(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const resolved = await resolveApprovalMedia(token);
  if (!resolved.ok) {
    return new Response(null, {
      status: resolved.status,
      headers: {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': ROBOTS,
      },
    });
  }
  return fileResponse({
    storage: getStorage(),
    relativePath: resolved.relativePath,
    info: resolved.info,
    contentType: resolved.contentType,
    method: request.method,
    rangeHeader: request.headers.get('range'),
    headers: {
      'Cache-Control': 'private, max-age=600',
      'X-Robots-Tag': ROBOTS,
      'Content-Disposition': contentDisposition('inline', 'midia'),
    },
  });
}

export const GET = handle;
export const HEAD = handle;
