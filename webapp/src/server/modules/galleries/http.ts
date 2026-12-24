import 'server-only';
import {
  DomainError,
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
  ServiceUnavailableError,
} from '@/server/lib/errors';
import { contentDisposition, fileResponse } from '@/server/lib/file-response';
import { getStorage } from '@/server/storage';
import type { GalleryDownload, GalleryFile } from './delivery';

/**
 * Respostas dos route handlers das galerias (arquivos e .zip): o route handler só lê parâmetros,
 * chama o módulo e devolve isto. Erros sem corpo (é imagem ou download, não página), sempre com
 * `no-store` e `nosniff`; as rotas públicas também com `X-Robots-Tag` (o proxy já põe os
 * cabeçalhos de `/galeria/`).
 */

export const GALLERY_ROBOTS = 'noindex, nofollow, noarchive';

export type GalleryCache = 'visitor-preview' | 'session-preview' | 'download';

const CACHE: Readonly<Record<GalleryCache, string>> = Object.freeze({
  // Provas do visitante: 10 min no navegador (a URL leva a pessoa; o cookie é conferido a cada
  // pedido que chega ao servidor).
  'visitor-preview': 'private, max-age=600',
  // Painel e portal: revalida sempre (`ETag`), como a mídia da biblioteca (revisão E3).
  'session-preview': 'private, no-cache',
  download: 'private, no-store',
});

/** ETag fraco do arquivo (tamanho e data). */
export function weakEntityTag(info: { size: number; modifiedAt: Date }): string {
  return `W/"${info.size.toString(16)}-${info.modifiedAt.getTime().toString(16)}"`;
}

function stillFresh(request: Request, etag: string): boolean {
  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch === null) {
    return false;
  }
  const bare = etag.replace(/^W\//, '');
  return ifNoneMatch
    .split(',')
    .map((tag) => tag.trim())
    .some((tag) => tag === '*' || tag.replace(/^W\//, '') === bare);
}

/** Resposta de erro sem corpo: 403, 404, 410, 429 (com `Retry-After`) ou 503. */
export function galleryErrorResponse(error: unknown, options: { robots?: boolean } = {}): Response {
  const headers: Record<string, string> = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (options.robots) {
    headers['X-Robots-Tag'] = GALLERY_ROBOTS;
  }
  if (error instanceof RateLimitedError) {
    headers['Retry-After'] = String(Math.max(1, Math.ceil(error.retryAfterSeconds)));
    return new Response(null, { status: 429, headers });
  }
  if (error instanceof ForbiddenError) {
    return new Response(null, { status: 403, headers });
  }
  if (error instanceof NotFoundError) {
    return new Response(null, { status: 404, headers });
  }
  if (error instanceof ServiceUnavailableError) {
    return new Response(null, { status: 503, headers });
  }
  if (error instanceof DomainError && error.status >= 400 && error.status < 500) {
    return new Response(null, { status: error.status, headers });
  }
  throw error;
}

/** O arquivo com `Range`, cache e nome; 304 quando o `ETag` ainda vale (só as prévias da sessão). */
export function galleryFileResponse(
  request: Request,
  file: GalleryFile,
  options: { cache: GalleryCache; attachment?: boolean; robots?: boolean },
): Response {
  const headers: Record<string, string> = {
    'Cache-Control': CACHE[options.cache],
    'Content-Disposition': contentDisposition(
      options.attachment ? 'attachment' : 'inline',
      file.filename,
    ),
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
  if (options.robots) {
    headers['X-Robots-Tag'] = GALLERY_ROBOTS;
  }
  if (options.cache === 'session-preview') {
    const etag = weakEntityTag(file.info);
    headers.ETag = etag;
    if (stillFresh(request, etag)) {
      return new Response(null, {
        status: 304,
        headers: { ...headers, 'X-Content-Type-Options': 'nosniff' },
      });
    }
  }
  return fileResponse({
    storage: getStorage(),
    relativePath: file.relativePath,
    info: file.info,
    contentType: file.contentType,
    method: request.method,
    rangeHeader: request.headers.get('range'),
    headers,
  });
}

/** Download: o arquivo como anexo ou o redirecionamento para o link `https://` do vídeo. */
export function galleryDownloadResponse(
  request: Request,
  download: GalleryDownload,
  options: { robots?: boolean } = {},
): Response {
  if (download.kind === 'redirect') {
    const headers: Record<string, string> = {
      Location: download.url,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    };
    if (options.robots) {
      headers['X-Robots-Tag'] = GALLERY_ROBOTS;
    }
    return new Response(null, { status: 303, headers });
  }
  return galleryFileResponse(request, download.file, {
    cache: 'download',
    attachment: true,
    robots: options.robots,
  });
}
