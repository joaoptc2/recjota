/**
 * Regras puras da biblioteca de mídia, usadas pelo servidor e pela interface
 * (sem acesso a banco nem a disco). Fonte: `../app/Actions/Media/StoreUploadedMedia.php`,
 * `../app/Services/Media/MediaProcessor.php` e `../app/Models/MediaAsset.php`.
 */

import { stripUnsafeCharacters } from './text';

/** Tipos aceitos no upload e no import (`MIMES_ACEITOS`, MIDIA-018), pelo MIME real. */
export const MEDIA_ACCEPTED_MIME = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/quicktime',
] as const;
export type AcceptedMediaMime = (typeof MEDIA_ACCEPTED_MIME)[number];

/** Valor do `accept` do campo de envio (MIDIA-190). */
export const MEDIA_ACCEPT_ATTRIBUTE = MEDIA_ACCEPTED_MIME.join(',');

/**
 * Extensão gravada no disco, derivada do MIME real (MIDIA-345: no Laravel
 * vinha do nome enviado pelo navegador, e `foto.php` virava `….php`).
 */
export const MEDIA_EXTENSION_BY_MIME: Readonly<Record<AcceptedMediaMime, string>> = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
});

export function isAcceptedMediaMime(value: unknown): value is AcceptedMediaMime {
  return typeof value === 'string' && (MEDIA_ACCEPTED_MIME as readonly string[]).includes(value);
}

/**
 * Tamanho máximo de um arquivo enviado: 100 MB, o limite de vídeo da Meta
 * (e o `cloud_temp.max_bytes` do Laravel). No Laravel o upload temporário do
 * Livewire cortava em 12 MB sem mensagem visível (MIDIA-271, MIDIA-360).
 */
export const MEDIA_MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

/** Itens por página da biblioteca (MIDIA-030). */
export const MEDIA_PAGE_SIZE = 24;

/** Derivados WebP (MIDIA-026): largura máxima e qualidade; nunca ampliam. */
export const MEDIA_DERIVATIVES = Object.freeze({
  thumb: { width: 320, quality: 72, suffix: 'thumb' },
  preview: { width: 1080, quality: 82, suffix: 'preview' },
});

/** Nome exibido (o nome original): até 255 caracteres, como a coluna do Laravel (MIDIA-401). */
export const MEDIA_FILENAME_MAX = 255;

/** Nome de pasta: de 1 a 80 caracteres. */
export const MEDIA_FOLDER_NAME_MAX = 80;

export function isVideoMime(mime: string | null | undefined): boolean {
  return typeof mime === 'string' && mime.startsWith('video/');
}

export function isImageMime(mime: string | null | undefined): boolean {
  return typeof mime === 'string' && mime.startsWith('image/');
}

/** `round(largura / altura, 4)`; nulo se faltar (ou for zero) um dos lados (MIDIA-013). */
export function aspectRatio(
  width: number | null | undefined,
  height: number | null | undefined,
): number | null {
  if (!width || !height) {
    return null;
  }
  return Math.round((width / height) * 10_000) / 10_000;
}

/**
 * `number_format($valor, $casas, ',', '.')` do PHP: arredonda meio para
 * cima e separa milhar com ponto e decimal com vírgula.
 */
export function formatNumberPtBr(value: number, decimals: number): string {
  const factor = 10 ** decimals;
  const rounded = Math.round((Math.abs(value) + Number.EPSILON) * factor) / factor;
  const [integer = '0', fraction] = rounded.toFixed(decimals).split('.');
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const sign = value < 0 && rounded !== 0 ? '-' : '';
  return fraction === undefined ? `${sign}${grouped}` : `${sign}${grouped},${fraction}`;
}

const MEBIBYTE = 1_048_576;

/**
 * Tamanho legível (`humanSize()`, MIDIA-014): "—" sem tamanho; a partir de
 * 1 MiB em MB com uma casa; abaixo, KB sem casas (de 1.023.488 a 1.048.575
 * bytes sai "1.000 KB" a "1.024 KB", nunca "1,0 MB").
 */
export function humanSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) {
    return '—';
  }
  return bytes >= MEBIBYTE
    ? `${formatNumberPtBr(bytes / MEBIBYTE, 1)} MB`
    : `${formatNumberPtBr(bytes / 1024, 0)} KB`;
}

/** "{largura}×{altura}", ou "—" se faltar (ou for zero) um dos lados (MIDIA-014). */
export function dimensionsLabel(
  width: number | null | undefined,
  height: number | null | undefined,
): string {
  return width && height ? `${width}×${height}` : '—';
}

/** Duração de vídeo em "m:ss" (ou "h:mm:ss"); `null` sem duração. */
export function durationLabel(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || ms < 0) {
    return null;
  }
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** Filtro de tipo da biblioteca (MIDIA-030, MIDIA-190). */
export const MEDIA_TYPE_FILTERS = Object.freeze([
  { value: 'todos', label: 'Todos' },
  { value: 'imagem', label: 'Imagens' },
  { value: 'video', label: 'Vídeos' },
] as const);
export type MediaTypeFilter = (typeof MEDIA_TYPE_FILTERS)[number]['value'];

export function parseMediaTypeFilter(value: unknown): MediaTypeFilter {
  return value === 'imagem' || value === 'video' ? value : 'todos';
}

/**
 * Texto do estado vazio da busca (MIDIA-341): diz o que foi procurado e onde,
 * com o tipo como substantivo ("Não há vídeos com "x" no nome nesta
 * biblioteca."), e o próximo passo.
 */
export function emptySearchMessage(filters: {
  search: string;
  type: MediaTypeFilter;
  folderName: string | null;
}): string {
  const what =
    filters.type === 'imagem' ? 'imagens' : filters.type === 'video' ? 'vídeos' : 'arquivo';
  const named = filters.search === '' ? '' : ` com "${filters.search}" no nome`;
  const where =
    filters.folderName === null ? ' nesta biblioteca' : ` na pasta "${filters.folderName}"`;
  return `Não há ${what}${named}${where}. Limpe a busca ou troque o tipo para ver tudo.`;
}

/** Tamanho máximo da busca da biblioteca (o campo tem o mesmo `maxLength`). */
export const MEDIA_SEARCH_MAX = 100;

/**
 * Busca da biblioteca: sem caracteres de controle nem de direção (o NUL
 * derrubava a consulta com erro 500), aparada, até 100 caracteres.
 */
export function parseMediaSearch(value: unknown): string {
  return typeof value === 'string'
    ? stripUnsafeCharacters(value).trim().slice(0, MEDIA_SEARCH_MAX)
    : '';
}

/**
 * Nome exibido a partir do que o navegador mandou: só o nome (sem pasta),
 * sem caracteres de controle nem de direção (o `U+202E` disfarçaria a
 * extensão na tela) e aparado; vazio vira `null`.
 */
export function cleanUploadedFilename(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const withoutPath = raw.split(/[\\/]/).pop() ?? '';
  const cleaned = stripUnsafeCharacters(withoutPath).trim();
  return cleaned === '' ? null : cleaned;
}

/**
 * Textos do envio vistos pela pessoa (servidor e navegador). A tela mostra o
 * nome do arquivo junto de cada resultado, então as mensagens não o repetem.
 */
export const MEDIA_UPLOAD_MESSAGES = Object.freeze({
  tooLarge: `O arquivo passa de ${MEDIA_MAX_UPLOAD_BYTES / MEBIBYTE} MB, o máximo aceito. Reduza o arquivo (ou exporte o vídeo com menos qualidade) e envie de novo.`,
  /** MIDIA-124. */
  wrongType: (mime: string | null) =>
    `Tipo de arquivo não aceito (${mime ?? 'desconhecido'}). Envie JPEG, PNG, WebP, GIF, MP4 ou MOV.`,
  network:
    'O envio foi interrompido (conexão com a internet). Confira a conexão e envie o arquivo de novo.',
  unexpected:
    'Não foi possível enviar agora por um erro inesperado. Tente de novo em alguns minutos; se continuar, avise o responsável pelo sistema.',
  sessionExpired:
    'Sua sessão terminou. Entre de novo e envie os arquivos outra vez; este arquivo não foi enviado.',
});

/**
 * A biblioteca sem resposta do servidor (sem conexão; a resposta inesperada,
 * como o 502 do proxy no deploy, usa o texto padrão). Não dá para saber se o
 * pedido chegou: nenhum texto afirma que nada mudou (ARQUITETURA §15).
 */
export const MEDIA_LIBRARY_CONNECTION_MESSAGES = Object.freeze({
  folder:
    'Sem conexão com o servidor: não deu para confirmar se a pasta foi salva. O nome continua no campo: confira a conexão e tente de novo; se a pasta já aparecer ao atualizar a página, não precisa.',
  folderDelete:
    'Sem conexão com o servidor: não deu para confirmar se a pasta foi excluída. Confira a conexão e atualize a página antes de tentar de novo.',
  delete:
    'Sem conexão com o servidor: não deu para confirmar se as mídias foram excluídas. Confira a conexão e atualize a página antes de tentar de novo.',
  move: 'Sem conexão com o servidor: não deu para confirmar se as mídias foram movidas. Confira a conexão e atualize a página antes de tentar de novo.',
});

/**
 * Conferência no navegador antes de enviar (o servidor confere tudo de novo,
 * o tipo pela assinatura do arquivo): arquivo grande nem sai do aparelho.
 * O tipo informado pelo navegador vem da extensão; vazio não recusa aqui.
 */
export function checkMediaFileBeforeUpload(file: {
  name: string;
  size: number;
  type: string;
}): string | null {
  if (file.size > MEDIA_MAX_UPLOAD_BYTES) {
    return MEDIA_UPLOAD_MESSAGES.tooLarge;
  }
  if (file.type !== '' && !isAcceptedMediaMime(file.type)) {
    return MEDIA_UPLOAD_MESSAGES.wrongType(file.type);
  }
  return null;
}
