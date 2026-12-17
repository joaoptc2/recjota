import 'server-only';
import type { IssueSink } from './report';

/**
 * Conversões de valor do MySQL do Laravel para o Postgres do webapp (ARQUITETURA §31), puras.
 * O leitor (`mysql-source.ts`) pede ao mysql2 datas como texto (`dateStrings`), BIGINT como texto
 * (`bigNumberStrings`) e JSON como texto (MySQL 8 e MariaDB iguais), e cada coluna passa por uma
 * destas funções. Problemas viram aviso (valor corrigido) ou erro (recusa a importação) no
 * relatório, com a tabela, a coluna e o id — nunca o valor.
 */

export interface CellContext {
  table: string;
  column: string;
  id: number | string | null;
  sink: IssueSink;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: é exatamente o NUL que o Postgres recusa
const NUL = /\u0000/g;

/**
 * Controles que não têm uso em texto digitado e que viram ataque fora do navegador: C0 (menos a
 * tabulação e as quebras de linha, que legendas e comentários usam), DEL, C1 (`U+0080`–`U+009F`,
 * onde mora o CSI de 8 bits) e os de direção do Unicode — os mesmos que o `stripUnsafeCharacters`
 * tira da entrada do webapp. Um `ESC [2J` num nome de cliente gravado pelo Laravel limparia o
 * terminal de quem roda a CLI (que imprime nomes) e um `U+202E` inverteria o texto na tela.
 */
const UNSAFE_CONTROLS =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: é exatamente o que se remove
  /[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Texto sem os controles inseguros (puro, sem aviso; o `\u0000` também sai). */
export function stripImportedControls(value: string): string {
  return value.replace(NUL, '').replace(UNSAFE_CONTROLS, '');
}

/**
 * Texto sem NUL (o Postgres recusa `\u0000` em `text`) e sem os controles inseguros
 * (`UNSAFE_CONTROLS`), cada um com o seu aviso; o resto, inclusive emoji, acentos, tabulação e
 * quebras de linha, fica igual. `keepControls`: só tira o NUL (caminho de arquivo, que a checagem
 * de caminho recusa inteiro se tiver controle).
 */
export function cleanText(
  value: string,
  ctx: CellContext,
  options: { keepControls?: boolean } = {},
): string {
  let text = value;
  if (text.includes('\u0000')) {
    ctx.sink.warn(
      ctx.table,
      `nul:${ctx.column}`,
      `${ctx.column}: caractere NUL removido (o Postgres não aceita)`,
      ctx.id,
    );
    text = text.replace(NUL, '');
  }
  if (options.keepControls !== true) {
    const cleaned = text.replace(UNSAFE_CONTROLS, '');
    if (cleaned !== text) {
      ctx.sink.warn(
        ctx.table,
        `control:${ctx.column}`,
        `${ctx.column}: caracteres de controle removidos (sequências de terminal ou de direção do texto, que a tela do webapp também recusa)`,
        ctx.id,
      );
      text = cleaned;
    }
  }
  return text;
}

export function toText(
  value: unknown,
  ctx: CellContext,
  options: { keepControls?: boolean } = {},
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (Buffer.isBuffer(value)) {
    return cleanText(value.toString('utf8'), ctx, options);
  }
  return cleanText(String(value), ctx, options);
}

/** Texto e JSON aninhado sem NUL, nem nos valores nem nas chaves. */
export function stripNulDeep(value: unknown, onNul: () => void): unknown {
  if (typeof value === 'string') {
    if (value.includes('\u0000')) {
      onNul();
      return value.replace(NUL, '');
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripNulDeep(item, onNul));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      let cleanKey = key;
      if (key.includes('\u0000')) {
        onNul();
        cleanKey = key.replace(NUL, '');
      }
      out[cleanKey] = stripNulDeep(item, onNul);
    }
    return out;
  }
  return value;
}

/**
 * JSON gravado como texto (`json` do Laravel: `longtext` com `json_valid` no MariaDB, `JSON` no
 * MySQL 8). `\u0000` escapado vira NUL no parse e sai (o `jsonb` recusa). JSON inválido: nulo
 * com aviso (coluna anulável) ou erro (`required`).
 */
export function toJson(
  value: unknown,
  ctx: CellContext,
  options: { required?: boolean } = {},
): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  const text = Buffer.isBuffer(value) ? value.toString('utf8') : String(value);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    if (options.required) {
      ctx.sink.error(
        ctx.table,
        `json:${ctx.column}`,
        `${ctx.column}: JSON inválido numa coluna obrigatória`,
        ctx.id,
      );
    } else {
      ctx.sink.warn(
        ctx.table,
        `json:${ctx.column}`,
        `${ctx.column}: JSON inválido, gravado como vazio (nulo)`,
        ctx.id,
      );
    }
    return null;
  }
  let warned = false;
  return stripNulDeep(parsed, () => {
    if (!warned) {
      warned = true;
      ctx.sink.warn(
        ctx.table,
        `nul:${ctx.column}`,
        `${ctx.column}: caractere NUL removido do JSON (o Postgres não aceita)`,
        ctx.id,
      );
    }
  });
}

const DATETIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?$/;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

function validCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1 || month < 1 || month > 12 || day < 1) {
    return false;
  }
  const probe = new Date(Date.UTC(2000, month - 1, day));
  probe.setUTCFullYear(year);
  return probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

/**
 * `DATETIME`/`TIMESTAMP` do MySQL, em UTC sem fuso (o Laravel grava em `APP_TIMEZONE=UTC`; a
 * sessão de leitura usa o fuso informado em `LARAVEL_DB_TIME_ZONE`). Data zerada
 * (`0000-00-00 00:00:00`) ou inválida (31/02, mês 13) → `null` com aviso (`invalid`). Devolve
 * também se houve correção, para a coluna obrigatória escolher o substituto.
 */
export function parseMysqlDateTime(value: unknown): { date: Date | null; invalid: boolean } {
  if (value === null || value === undefined) {
    return { date: null, invalid: false };
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? { date: null, invalid: true }
      : { date: value, invalid: false };
  }
  const match = DATETIME.exec(String(value).trim());
  if (match === null) {
    return { date: null, invalid: true };
  }
  const [, y, mo, d, h, mi, s, frac] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s);
  if (!validCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) {
    return { date: null, invalid: true };
  }
  const millis = frac === undefined ? 0 : Math.floor(Number(frac.padEnd(6, '0')) / 1000);
  const date = new Date(Date.UTC(2000, month - 1, day, hour, minute, second, millis));
  date.setUTCFullYear(year);
  return { date, invalid: false };
}

export function toTimestamp(value: unknown, ctx: CellContext): Date | null {
  const { date, invalid } = parseMysqlDateTime(value);
  if (invalid) {
    ctx.sink.warn(
      ctx.table,
      `date:${ctx.column}`,
      `${ctx.column}: data zerada ou inválida, gravada como vazia (nulo)`,
      ctx.id,
    );
  }
  return date;
}

/** `DATE` do MySQL → `'AAAA-MM-DD'`; zerada ou inválida → `null` (o chamador decide aviso ou erro). */
export function parseMysqlDate(value: unknown): { day: string | null; invalid: boolean } {
  if (value === null || value === undefined) {
    return { day: null, invalid: false };
  }
  const text = String(value).trim().slice(0, 10);
  const match = DATE_ONLY.exec(text);
  if (match === null || !validCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]))) {
    return { day: null, invalid: true };
  }
  return { day: text, invalid: false };
}

/** `tinyint(1)` → boolean (0 falso; qualquer outro número, verdadeiro, como o cast do Laravel). */
export function toBoolean(value: unknown): boolean | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  return Number(value) !== 0;
}

/** Inteiro dentro de uma faixa; fora dela (ou não inteiro) → `undefined`. */
export function toInteger(value: unknown, min: number, max: number): number | null | undefined {
  if (value === null || value === undefined) {
    return null;
  }
  const number = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isSafeInteger(number) || number < min || number > max) {
    return undefined;
  }
  return number;
}

/** `decimal` (texto no mysql2) → número; inválido → `undefined`. */
export function toDecimal(value: unknown): number | null | undefined {
  if (value === null || value === undefined) {
    return null;
  }
  const number = Number(String(value).trim());
  return Number.isFinite(number) ? number : undefined;
}

/** Faixas dos tipos inteiros do Postgres. */
export const INT_RANGES = Object.freeze({
  smallint: [-32_768, 32_767] as const,
  integer: [-2_147_483_648, 2_147_483_647] as const,
  bigint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER] as const,
});
