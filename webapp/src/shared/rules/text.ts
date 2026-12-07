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
