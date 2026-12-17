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

/**
 * Letras, dígitos e símbolos que o `Str::ascii()` do Laravel (voku/portable-ascii
 * 2.1.1, idioma `en`) troca por ASCII e que a decomposição canônica (NFD) não
 * resolve sozinha. As letras acentuadas comuns (á, ã, ç, é, ô, ü, ñ, å...) saem
 * pela NFD, com o mesmo resultado do mapa do voku.
 */
const ASCII_REPLACEMENTS: Readonly<Record<string, string>> = Object.freeze({
  Æ: 'AE',
  æ: 'ae',
  Œ: 'OE',
  œ: 'oe',
  ß: 'ss',
  ẞ: 'SS',
  Ĳ: 'IJ',
  ĳ: 'ij',
  Ǳ: 'DZ',
  ǲ: 'Dz',
  ǳ: 'dz',
  Ǉ: 'LJ',
  ǈ: 'Lj',
  ǉ: 'lj',
  Ǌ: 'NJ',
  ǋ: 'Nj',
  ǌ: 'nj',
  Þ: 'TH',
  þ: 'th',
  ȸ: 'db',
  ȹ: 'qp',
  Ð: 'D',
  ð: 'd',
  Đ: 'D',
  đ: 'd',
  Ø: 'O',
  ø: 'o',
  Ł: 'L',
  ł: 'l',
  Ŀ: 'L',
  ŀ: 'l',
  Ħ: 'H',
  ħ: 'h',
  Ŧ: 'T',
  ŧ: 't',
  ı: 'i',
  ĸ: 'k',
  ŉ: 'n',
  ſ: 's',
  ƒ: 'f',
  Ə: 'E',
  ə: 'e',
  Ꜳ: 'AA',
  ꜳ: 'aa',
  Ꜵ: 'AO',
  ꜵ: 'ao',
  Ꜷ: 'AU',
  ꜷ: 'au',
  Ꜹ: 'AV',
  ꜹ: 'av',
  Ꜻ: 'av',
  ꜻ: 'av',
  Ꜽ: 'AY',
  ꜽ: 'ay',
  Ꝏ: 'OO',
  ꝏ: 'oo',
  Ꜩ: 'TZ',
  ꜩ: 'tz',
  ﬀ: 'ff',
  ﬁ: 'fi',
  ﬂ: 'fl',
  ﬃ: 'ffi',
  ﬄ: 'ffl',
  ﬅ: 'st',
  ﬆ: 'st',
  ᵫ: 'ue',
  ʣ: 'dz',
  ʥ: 'dz',
  ʤ: 'dezh',
  ʦ: 'ts',
  ʧ: 'tesh',
  ʨ: 'tc',
  ʩ: 'feng',
  ʪ: 'ls',
  ʫ: 'lz',
  ɮ: 'lezh',
  ⱥ: 'a',
  ɨ: 'i',
  Ꞥ: 'N',
  ꞥ: 'n',
  ɵ: 'o',
  Ꞩ: 'S',
  ꞩ: 's',
  ⱦ: 't',
  ʉ: 'u',
  ʊ: 'u',
  ℳ: 'M',
  Ŋ: 'N',
  ŋ: 'n',
  Ⱥ: 'A',
  Ɓ: 'B',
  Ȼ: 'C',
  ȼ: 'c',
  Ɇ: 'E',
  ɇ: 'e',
  Ɨ: 'I',
  Ɉ: 'J',
  ɉ: 'j',
  Ƚ: 'L',
  ƚ: 'l',
  Ɵ: 'O',
  Ⱦ: 'T',
  Ʉ: 'U',
  Ʊ: 'U',
  Ɏ: 'Y',
  ɏ: 'y',
  Ƶ: 'Z',
  ƶ: 'z',
  ª: 'a',
  º: 'o',
  '˚': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '₀': '0',
  '₁': '1',
  '₂': '2',
  '₃': '3',
  '₄': '4',
  '₅': '5',
  '₆': '6',
  '₇': '7',
  '₈': '8',
  '₉': '9',
  '–': '-',
  '—': '-',
  '€': 'EUR',
  '£': 'PS',
  '¢': 'c',
  '¥': 'YEN',
  '₠': 'ECU',
  '₡': 'CL',
  '₢': 'Cr',
  '₣': 'Fr.',
  '₤': 'L.',
  '₥': 'mil',
  '₦': 'N',
  '₧': 'Pts',
  '₨': 'Rs',
  '₩': 'W',
  '₪': 'NS',
  '₫': 'D',
  '₭': 'K',
  '₮': 'T',
  '₯': 'Dr',
  '₲': 'PYG',
  '₳': 'ARA',
  '₴': 'UAH',
  '₵': 'GHS',
  '₸': 'KZT',
  '₹': 'Rs',
  '₺': 'TL',
  '₼': 'AZN',
  '₽': 'RUB',
  '₾': 'GEL',
  '฿': 'THB',
  '\u{1f670}': 'et',
});

/**
 * Letras latinas com decomposição canônica que o mapa do voku 2.1.1 **não**
 * traz: o `Str::ascii()` as apaga, e a NFD sozinha deixaria a letra base
 * ("Ḁbc" → "bc" no Laravel, não "abc"). Inclui os sinais de Kelvin (K, U+212A)
 * e de Ångström (Å, U+212B), que decompõem em "K" e "Å". Lista tirada da
 * comparação com o mapa do voku (lido como dado) em todos os pontos de código
 * de U+0080 a U+2FFFF; apagadas antes da NFD.
 */
const DROPPED_BY_VOKU =
  /[\u01de-\u01e3\u01e6-\u01e9\u01ec\u01ed\u01f4\u01f5\u0200-\u0217\u021e\u021f\u022a-\u022d\u0230\u0231\u1e00-\u1e35\u1e38-\u1e43\u1e48-\u1e5f\u1e64-\u1e69\u1e6e-\u1e7f\u1e86-\u1e8d\u1e94-\u1e96\u1e98\u1e99\u1e9b\u212a\u212b]/g;

/** Espaços Unicode que o voku troca por um espaço comum (o mapa `' '` dele). */
const UNICODE_SPACES = /[\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\uffa0]/g;

/**
 * Translitera para ASCII como o `Str::ascii()` do Laravel: espaços Unicode
 * viram espaço, letras acentuadas perdem o acento, as da tabela acima viram o
 * equivalente ("ß" → "ss", "€" → "EUR"), tabulação e quebra de linha viram
 * espaço e o resto que não é ASCII imprimível some (inclusive as letras
 * latinas que o voku não conhece, `DROPPED_BY_VOKU`). Diferença conhecida
 * (MIDIA-022): outros alfabetos (cirílico, grego, árabe...) e os símbolos de
 * moeda dessas escritas somem aqui, e o voku os translitera; e a chave "Aι"
 * (A latino + iota grego) do voku vira "Ai" lá e "A" aqui.
 */
export function toAscii(value: string): string {
  return value
    .replace(UNICODE_SPACES, ' ')
    .replace(DROPPED_BY_VOKU, '')
    .normalize('NFD')
    .replace(/[\u{80}-\u{10ffff}]/gu, (char) => ASCII_REPLACEMENTS[char] ?? char)
    .replace(/\p{M}/gu, '')
    .replace(/[\t\n\r]/g, ' ')
    .replace(/[^\x20-\x7e]/g, '');
}

/**
 * `Str::slug($valor, '-')` do Laravel 12 (dicionário padrão `['@' => 'at']`):
 * ASCII; "_" (em sequência) vira "-"; "@" vira "-at-"; minúsculas; tudo o que
 * não é letra, dígito, "-" ou espaço **some** (pontuação não vira "-":
 * "foto.final" → "fotofinal", "Tom's" → "toms"); "-" e espaços em sequência
 * viram um "-" só; "-" aparado nas pontas.
 */
export function slugify(value: string): string {
  return toAscii(value)
    .replace(/_+/g, '-')
    .replaceAll('@', '-at-')
    .toLowerCase()
    .replace(/[^-a-z0-9\s]+/g, '')
    .replace(/[-\s]+/g, '-')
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
