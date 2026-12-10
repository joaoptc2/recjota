import 'server-only';

/**
 * Mascaramento de segredos para log, `publish_logs`, auditoria e mensagens de erro
 * (`../app/Support/SecretMask.php`, INSTAGRAM-124, INSTAGRAM-125, INSTAGRAM-388).
 *
 * Um token nunca aparece inteiro: só os 4 primeiros e os 4 últimos caracteres, o bastante
 * para reconhecer qual token é sem permitir usá-lo. Valores de até 8 caracteres viram
 * máscara completa. A contagem é por caractere (como o `mb_strlen`/`mb_substr` do PHP), não
 * por unidade de UTF-16.
 */

export const SECRET_VISIBLE_CHARS = 4;

/** `SecretMask::mask`: "" para vazio/nulo, `*` em tudo até 8 caracteres, 4 + "…" + 4 acima. */
export function maskSecret(secret: string | null | undefined): string {
  if (secret === null || secret === undefined || secret === '') {
    return '';
  }
  const chars = Array.from(secret);
  if (chars.length <= SECRET_VISIBLE_CHARS * 2) {
    return '*'.repeat(chars.length);
  }
  return `${chars.slice(0, SECRET_VISIBLE_CHARS).join('')}…${chars.slice(-SECRET_VISIBLE_CHARS).join('')}`;
}

/**
 * `urlencode` do PHP: espaço vira "+" e todo byte fora de `[A-Za-z0-9_.-]` vira `%XX` com hexa
 * maiúsculo — inclusive `~`, `*`, `!`, `'`, `(` e `)`, que o `encodeURIComponent` deixa como
 * estão (INSTAGRAM-388).
 */
export function phpUrlencode(value: string): string {
  let out = '';
  for (const byte of Buffer.from(value, 'utf8')) {
    const char = String.fromCharCode(byte);
    if (/[A-Za-z0-9_.-]/.test(char)) {
      out += char;
    } else if (byte === 0x20) {
      out += '+';
    } else {
      out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

/** As formas em que um segredo pode aparecer num texto (cru, na URL do `fetch`, no corpo). */
function encodedForms(secret: string): string[] {
  const forms = new Set<string>([
    secret,
    phpUrlencode(secret),
    encodeURIComponent(secret),
    // URLSearchParams (query do fetch e corpo form-urlencoded): espaço vira "+".
    new URLSearchParams({ v: secret }).toString().slice(2),
  ]);
  // A mais longa primeiro: a forma crua pode estar dentro da codificada.
  return [...forms].filter((form) => form !== '').sort((a, b) => b.length - a.length);
}

/**
 * `SecretMask::scrub`: troca cada ocorrência dos segredos (crus e codificados para URL) pela
 * máscara. Segredos nulos ou vazios são ignorados.
 */
export function scrubSecrets(
  text: string,
  secrets: ReadonlyArray<string | null | undefined>,
): string {
  let result = text;
  for (const secret of secrets) {
    if (secret === null || secret === undefined || secret === '') {
      continue;
    }
    const mask = maskSecret(secret);
    for (const form of encodedForms(secret)) {
      result = result.split(form).join(mask);
    }
  }
  return result;
}
