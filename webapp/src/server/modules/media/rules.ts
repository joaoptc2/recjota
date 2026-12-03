import 'server-only';
import { randomBytes } from 'node:crypto';
import {
  type AcceptedMediaMime,
  MEDIA_EXTENSION_BY_MIME,
  MEDIA_FILENAME_MAX,
  MEDIA_FOLDER_NAME_MAX,
  MEDIA_UPLOAD_MESSAGES,
} from '@/shared/rules/media';

/**
 * Textos e regras puras do módulo de mídia (servidor). Mensagens do Laravel
 * onde existem (MIDIA-124 a MIDIA-129); as novas dizem o que aconteceu e o
 * que fazer.
 */
export const MEDIA_MESSAGES = Object.freeze({
  /** MIDIA-124. */
  wrongType: MEDIA_UPLOAD_MESSAGES.wrongType,
  /** MIDIA-125 (também para envio vazio ou interrompido). */
  unreadable: 'O arquivo enviado não pôde ser lido.',
  /** MIDIA-126 (texto adaptado: no Docker a pasta é o volume de STORAGE_PATH). */
  writeFailed:
    'Não foi possível gravar o arquivo. Verifique se a pasta de STORAGE_PATH existe e aceita gravação, e tente de novo.',
  /** MIDIA-127. */
  inUse: (count: number) =>
    `Esta mídia está em ${count} post${count === 1 ? '' : 's'}. Remova-a deles antes de excluir.`,
  /** MIDIA-128. */
  noClient: 'Você precisa de ao menos um cliente atribuído para usar a biblioteca.',
  tooLarge: MEDIA_UPLOAD_MESSAGES.tooLarge,
  filenameTooLong: `O nome do arquivo tem mais de ${MEDIA_FILENAME_MAX} caracteres. Renomeie o arquivo com um nome mais curto e envie de novo.`,
  imageTooBig:
    'A imagem tem pixels demais para o sistema processar (acima de 120 megapixels). Reduza a resolução da foto e envie de novo.',
  imageUnreadable:
    'A imagem parece corrompida e não pôde ser lida. Exporte a imagem de novo e envie outra vez.',
  videoUnreadable:
    'O vídeo parece corrompido e não pôde ser lido. Exporte o vídeo de novo (MP4 ou MOV) e envie outra vez.',
  uploaded: 'Entrou na biblioteca. A miniatura aparece em instantes.',
  duplicate: (existing: string) =>
    `Já estava na biblioteca como "${existing}" (arquivo idêntico); nada foi enviado de novo.`,
  sessionExpired: MEDIA_UPLOAD_MESSAGES.sessionExpired,
  assetNotFound:
    'Esta mídia não existe mais ou foi excluída. Atualize a página para ver a biblioteca como está agora.',
  assetNotInLibrary:
    'Esta mídia não está na biblioteca deste cliente. Atualize a página e tente de novo.',
  deleted: (name: string) => `${name} foi excluída da biblioteca.`,
  deletedMany: (count: number) =>
    count === 1 ? '1 mídia foi excluída.' : `${count} mídias foram excluídas.`,
  moved: (count: number, folder: string | null) =>
    `${count === 1 ? '1 mídia movida' : `${count} mídias movidas`} para ${folder === null ? '"Sem pasta"' : `"${folder}"`}.`,
  nothingSelected: 'Escolha ao menos uma mídia e tente de novo.',
  folderNotFound:
    'Esta pasta não existe mais nesta biblioteca. Atualize a página e escolha outra pasta.',
  folderNameRequired: 'Dê um nome à pasta.',
  folderNameTooLong: `O nome da pasta pode ter no máximo ${MEDIA_FOLDER_NAME_MAX} caracteres.`,
  folderNameTaken: 'Já existe uma pasta com esse nome aqui. Escolha outro nome.',
  folderCreated: (name: string) => `Pasta "${name}" criada.`,
  folderRenamed: (name: string) => `Pasta renomeada para "${name}".`,
  folderDeleted: (name: string, assets: number) =>
    assets === 0
      ? `Pasta "${name}" excluída.`
      : `Pasta "${name}" excluída. ${assets === 1 ? '1 mídia continua' : `${assets} mídias continuam`} na biblioteca, fora de pastas.`,
});

/** Translitera para ASCII (tira acentos e o que não for ASCII). */
export function toAscii(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/ß/g, 'ss')
    .replace(/æ/gi, 'ae')
    .replace(/ø/gi, 'o')
    .replace(/[^\x20-\x7e]/g, '');
}

/** `Str::slug('-')` sobre texto já em ASCII. */
export function slugify(value: string): string {
  return toAscii(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function randomSuffix(length = 8): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const bytes = randomBytes(length);
  let out = '';
  for (const byte of bytes) {
    out += alphabet[byte % alphabet.length];
  }
  return out;
}

/**
 * Nome seguro no disco (MIDIA-022), como o `safeFilename` do Laravel: o que
 * vem antes do último "." (`beforeLast`: ".htaccess" dá vazio), em ASCII,
 * slug com "-", cortado em 60 caracteres sem aparar (o `limit(60, '')` pode
 * terminar em "-"), vazio vira "arquivo", "-" + 8 caracteres aleatórios + a
 * extensão. A extensão vem do MIME real (MIDIA-345), não do nome enviado.
 */
export function safeStoredFilename(original: string, mime: AcceptedMediaMime): string {
  const dot = original.lastIndexOf('.');
  const withoutExtension = dot >= 0 ? original.slice(0, dot) : original;
  const base = slugify(withoutExtension).slice(0, 60);
  return `${base === '' ? 'arquivo' : base}-${randomSuffix()}.${MEDIA_EXTENSION_BY_MIME[mime]}`;
}

/** Caminho do original: `clients/<id>/midia/<ulid do asset>-<nome seguro>` (MIDIA-023, MIDIA-392). */
export function originalRelativePath(
  clientId: number,
  assetUlid: string,
  safeName: string,
): string {
  return `clients/${clientId}/midia/${assetUlid}-${safeName}`;
}

/** Caminho de um derivado: `clients/<id>/derivados/<ulid>-<thumb|preview>.webp` (MIDIA-026). */
export function derivativeRelativePath(
  clientId: number,
  assetUlid: string,
  suffix: 'thumb' | 'preview',
): string {
  return `clients/${clientId}/derivados/${assetUlid}-${suffix}.webp`;
}

/** Escapa `%`, `_` e `\` para `LIKE`/`ILIKE` (MIDIA-251: no Laravel valiam como curinga). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** Letras acentuadas e equivalentes sem acento, para a busca (igual ao `translate` do SQL). */
export const ACCENTED = 'áàâãäåéèêëíìîïóòôõöúùûüçñýÿ';
export const UNACCENTED = 'aaaaaaeeeeiiiiooooouuuucnyy';

/**
 * Minúsculas sem acento, com a mesma tabela do `translate()` usado na
 * consulta: a busca não diferencia maiúsculas nem acentos, como a collation
 * `utf8mb4_unicode_ci` do MySQL do Laravel.
 */
export function foldForSearch(value: string): string {
  let out = '';
  for (const char of value.toLowerCase()) {
    const index = ACCENTED.indexOf(char);
    out += index === -1 ? char : UNACCENTED[index];
  }
  return out;
}
