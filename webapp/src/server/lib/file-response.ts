import 'server-only';
import { Readable } from 'node:stream';
import type { FileStorage, StoredFileInfo } from '@/server/storage';

/**
 * Resposta de arquivo do armazenamento em stream, com suporte a requisição
 * parcial (`Range`, um intervalo), para o player de vídeo do navegador e
 * para a Meta baixar vídeo em partes. No Laravel a entrega não aceitava
 * `Range` (MIDIA-370).
 */

export interface ByteRange {
  start: number;
  /** Inclusivo. */
  end: number;
}

/**
 * Lê `Range: bytes=...` (RFC 9110). Devolve o intervalo, `null` para servir o
 * arquivo inteiro (sem cabeçalho, formato desconhecido ou vários intervalos —
 * responder 200 com tudo é permitido) ou `'unsatisfiable'` (416).
 */
export function parseRangeHeader(
  header: string | null | undefined,
  size: number,
): ByteRange | 'unsatisfiable' | null {
  if (header === null || header === undefined) {
    return null;
  }
  const match = /^\s*bytes=(\d*)-(\d*)\s*$/i.exec(header);
  if (match === null) {
    return null;
  }
  const [, rawStart = '', rawEnd = ''] = match;
  if (rawStart === '' && rawEnd === '') {
    return null;
  }
  if (size === 0) {
    return 'unsatisfiable';
  }
  if (rawStart === '') {
    const suffix = Number(rawEnd);
    if (suffix === 0) {
      return 'unsatisfiable';
    }
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1);
  if (start >= size || start > end) {
    return 'unsatisfiable';
  }
  return { start, end };
}

/** `Content-Disposition` com o nome em ASCII e em UTF-8 (RFC 6266). */
export function contentDisposition(type: 'inline' | 'attachment', filename: string): string {
  const ascii = filename
    .normalize('NFKD')
    .replace(/[^\u0020-\u007e]/g, '')
    .replace(/["\\]/g, '')
    .trim();
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${ascii === '' ? 'arquivo' : ascii}"; filename*=UTF-8''${encoded}`;
}

export interface FileResponseOptions {
  storage: FileStorage;
  relativePath: string;
  info: StoredFileInfo;
  contentType: string;
  method: string;
  rangeHeader: string | null;
  headers?: Record<string, string>;
}

/** 200 com o arquivo, 206 com o intervalo pedido ou 416. HEAD responde só os cabeçalhos. */
export function fileResponse(options: FileResponseOptions): Response {
  const { info } = options;
  const base: Record<string, string> = {
    'Content-Type': options.contentType,
    'Accept-Ranges': 'bytes',
    'Last-Modified': info.modifiedAt.toUTCString(),
    'X-Content-Type-Options': 'nosniff',
    ...options.headers,
  };
  const range = parseRangeHeader(options.rangeHeader, info.size);
  if (range === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: { ...base, 'Content-Range': `bytes */${info.size}` },
    });
  }
  const head = options.method.toUpperCase() === 'HEAD';
  const body = (selected?: ByteRange) =>
    head
      ? null
      : (Readable.toWeb(
          options.storage.createReadStream(options.relativePath, selected),
        ) as unknown as ReadableStream<Uint8Array>);
  if (range === null) {
    return new Response(info.size === 0 ? null : body(), {
      status: 200,
      headers: { ...base, 'Content-Length': String(info.size) },
    });
  }
  return new Response(body(range), {
    status: 206,
    headers: {
      ...base,
      'Content-Length': String(range.end - range.start + 1),
      'Content-Range': `bytes ${range.start}-${range.end}/${info.size}`,
    },
  });
}
