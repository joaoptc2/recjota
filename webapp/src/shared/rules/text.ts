/**
 * Limpeza de texto livre vindo do navegador (código puro, servidor e
 * navegador). Remove:
 *
 * - caracteres de controle C0 e o DEL (`U+0000`–`U+001F`, `U+007F`): o
 *   Postgres recusa o byte NUL em `text`, e a consulta viraria erro 500 em
 *   vez de uma resposta útil;
 * - os controles de direção do Unicode (`U+061C`, `U+200E`, `U+200F`,
 *   `U+202A`–`U+202E`, `U+2066`–`U+2069`): um `U+202E` (RLO) no meio de um
 *   nome inverte o resto na tela e disfarça a extensão
 *   (`foto\u202egnp.exe` aparece como `fotoexe.png`).
 *
 * Quem quer manter a separação das palavras troca os espaços de controle
 * (tabulação, quebra de linha) por espaço antes de chamar.
 */
const UNSAFE_CHARACTERS =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: é exatamente o que se remove
  /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export function stripUnsafeCharacters(value: string): string {
  return value.replace(UNSAFE_CHARACTERS, '');
}

/**
 * Texto de uma linha (nomes, razão social, documento): tabulação e quebras de
 * linha (que um formulário montado à mão pode mandar) viram espaço, para as
 * palavras não grudarem; o resto do que é inseguro sai. Não apara: quem chama
 * apara depois (`.trim()` do zod).
 */
export function cleanSingleLineText(value: string): string {
  return stripUnsafeCharacters(value.replace(/[\t\n\v\f\r]/g, ' '));
}

/**
 * Texto de várias linhas (observações, diretrizes): mantém tabulação e
 * quebras de linha, normalizadas para `\n` (o navegador envia `\r\n`, mas
 * conta cada quebra como 1 caractere no `maxLength` do `<textarea>`: assim o
 * limite do servidor é o mesmo da tela), e tira os demais controles (o NUL)
 * e os de direção.
 */
export function cleanMultilineText(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(UNSAFE_MULTILINE_CHARACTERS, '');
}

const UNSAFE_MULTILINE_CHARACTERS =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: é exatamente o que se remove
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Faixas de largura dupla (East Asian Wide/Fullwidth do Unicode: CJK,
 * hangul, kana, formas de largura total e os emojis de apresentação larga),
 * como a tabela do `mb_strwidth` do PHP. Aproximação das faixas principais:
 * o resto conta 1.
 */
const WIDE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x115f],
  [0x231a, 0x231b],
  [0x2329, 0x232a],
  [0x23e9, 0x23ec],
  [0x23f0, 0x23f0],
  [0x23f3, 0x23f3],
  [0x25fd, 0x25fe],
  [0x2614, 0x2615],
  [0x2648, 0x2653],
  [0x267f, 0x267f],
  [0x2693, 0x2693],
  [0x26a1, 0x26a1],
  [0x26aa, 0x26ab],
  [0x26bd, 0x26be],
  [0x26c4, 0x26c5],
  [0x26ce, 0x26ce],
  [0x26d4, 0x26d4],
  [0x26ea, 0x26ea],
  [0x26f2, 0x26f3],
  [0x26f5, 0x26f5],
  [0x26fa, 0x26fa],
  [0x26fd, 0x26fd],
  [0x2705, 0x2705],
  [0x270a, 0x270b],
  [0x2728, 0x2728],
  [0x274c, 0x274c],
  [0x274e, 0x274e],
  [0x2753, 0x2755],
  [0x2757, 0x2757],
  [0x2795, 0x2797],
  [0x27b0, 0x27b0],
  [0x27bf, 0x27bf],
  [0x2b1b, 0x2b1c],
  [0x2b50, 0x2b50],
  [0x2b55, 0x2b55],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xa960, 0xa97f],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f004, 0x1f004],
  [0x1f0cf, 0x1f0cf],
  [0x1f18e, 0x1f18e],
  [0x1f191, 0x1f19a],
  [0x1f200, 0x1f251],
  [0x1f300, 0x1f64f],
  [0x1f680, 0x1f6ff],
  [0x1f7e0, 0x1f7eb],
  [0x1f90c, 0x1f9ff],
  [0x1fa70, 0x1faff],
  [0x20000, 0x2fffd],
  [0x30000, 0x3fffd],
];

/** Largura de exibição de um caractere (ponto de código): 2 nas faixas largas, senão 1. */
export function charWidth(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  for (const [start, end] of WIDE_RANGES) {
    if (code >= start && code <= end) {
      return 2;
    }
    if (code < start) {
      break;
    }
  }
  return 1;
}

/** `mb_strwidth`: soma das larguras dos caracteres. */
export function displayWidth(value: string): number {
  let width = 0;
  for (const char of value) {
    width += charWidth(char);
  }
  return width;
}

/**
 * `Str::limit($valor, $limite)` do Laravel 12: texto que cabe na largura
 * sai inteiro; o que passa é cortado pela largura de exibição (caractere
 * largo conta 2, `mb_strimwidth`), os espaços do fim são aparados e entra
 * "..." (três pontos ASCII).
 */
export function limitText(value: string, limit: number): string {
  if (displayWidth(value) <= limit) {
    return value;
  }
  let width = 0;
  let cut = '';
  for (const char of value) {
    const next = charWidth(char);
    if (width + next > limit) {
      break;
    }
    width += next;
    cut += char;
  }
  return `${cut.trimEnd()}...`;
}
