/**
 * Endereços do módulo de mídia (código puro, usado pelo servidor e pela
 * interface). Toda imagem da interface passa pela rota autenticada com a
 * policy (MIDIA-015): `/api/midia/<ulid>/miniatura|preview|original`.
 */

export type MediaVariant = 'miniatura' | 'preview' | 'original';

export const MEDIA_VARIANTS: readonly MediaVariant[] = ['miniatura', 'preview', 'original'];

export function isMediaVariant(value: unknown): value is MediaVariant {
  return typeof value === 'string' && (MEDIA_VARIANTS as readonly string[]).includes(value);
}

/** Filtros da biblioteca na URL (`?cliente=&pasta=&busca=&tipo=&pagina=`). */
export interface LibraryQuery {
  cliente?: string | null;
  pasta?: string | null;
  busca?: string | null;
  tipo?: string | null;
  pagina?: number | null;
}

function libraryHref(query: LibraryQuery = {}): string {
  const params = new URLSearchParams();
  if (query.cliente) params.set('cliente', query.cliente);
  if (query.pasta) params.set('pasta', query.pasta);
  if (query.busca) params.set('busca', query.busca);
  if (query.tipo && query.tipo !== 'todos') params.set('tipo', query.tipo);
  if (query.pagina && query.pagina > 1) params.set('pagina', String(query.pagina));
  const search = params.toString();
  return search === '' ? '/painel/biblioteca' : `/painel/biblioteca?${search}`;
}

export const MEDIA_ROUTES = Object.freeze({
  library: libraryHref,
  /**
   * Envio de um arquivo (corpo cru, um arquivo por requisição; route handler). `origem` diz de onde
   * vem o envio (ESPEC-FASE-5, P-D6): sem ela, a Biblioteca; `post` é o composer.
   */
  upload: (clientUlid: string, folderUlid: string | null, origem?: 'post') => {
    const params = new URLSearchParams({ cliente: clientUlid });
    if (folderUlid) params.set('pasta', folderUlid);
    if (origem) params.set('origem', origem);
    return `/api/midia/enviar?${params.toString()}`;
  },
  file: (ulid: string, variant: MediaVariant) =>
    `/api/midia/${encodeURIComponent(ulid)}/${variant}`,
  /** Original como download (nome original no `Content-Disposition`). */
  download: (ulid: string) => `/api/midia/${encodeURIComponent(ulid)}/original?baixar=1`,
});

/** Cabeçalho com o nome original do arquivo enviado (codificado com encodeURIComponent). */
export const UPLOAD_FILENAME_HEADER = 'x-filename';
