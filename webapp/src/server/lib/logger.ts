import 'server-only';
import pino, { type Logger, type LoggerOptions } from 'pino';

/**
 * Log estruturado (JSON) com mascaramento de segredos em qualquer
 * profundidade: chaves sensíveis viram "[REDACTED]" e strings com tokens em
 * query string, cabeçalho Bearer ou JSON cru são mascaradas. Nunca confie só
 * nisso: não passe segredos para o log de propósito.
 */

export type { Logger };

export const REDACTED = '[REDACTED]';

/** Chaves cujo valor nunca vai para o log (comparação sem caixa, sem "_"/"-"). */
export const SENSITIVE_KEYS = [
  'access_token',
  'refresh_token',
  'password',
  'token',
  'authorization',
  'cookie',
  'secret',
] as const;

const NORMALIZED_SENSITIVE = SENSITIVE_KEYS.map((key) => normalizeKey(key));
const MAX_DEPTH = 10;

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * `true` para chaves sensíveis: o nome exato ou terminado nele
 * (`client_secret`, `igAccessToken`, `set-cookie`, `tokens`), além de
 * qualquer chave que comece com "password".
 */
export function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKey(key);
  const singular = normalized.endsWith('s') ? normalized.slice(0, -1) : normalized;
  return (
    normalized.startsWith('password') ||
    NORMALIZED_SENSITIVE.some(
      (sensitive) =>
        normalized === sensitive ||
        normalized.endsWith(sensitive) ||
        singular === sensitive ||
        singular.endsWith(sensitive),
    )
  );
}

const STRING_PATTERNS: Array<[RegExp, string]> = [
  // ?access_token=...&  (URLs da Graph API, corpo form-urlencoded)
  [
    /(^|[?&;\s"'])((?:access_token|refresh_token|client_secret|password|token|code)=)[^&#\s"';]+/gi,
    `$1$2${REDACTED}`,
  ],
  // "access_token": "..." dentro de JSON cru
  [
    /("(?:access_token|refresh_token|client_secret|password|token)"\s*:\s*")(?:[^"\\]|\\.)*"/gi,
    `$1${REDACTED}"`,
  ],
  // Authorization: Bearer xxx / Basic xxx
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/g, `$1 ${REDACTED}`],
];

/** Mascara tokens embutidos num texto. */
export function sanitizeString(value: string): string {
  let result = value;
  for (const [pattern, replacement] of STRING_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Cópia de `value` com segredos mascarados, em qualquer profundidade (trata ciclos). */
export function redactDeep(value: unknown): unknown {
  return redactValue(value, 0, new WeakSet());
}

function redactValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    return sanitizeString(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  if (depth >= MAX_DEPTH) {
    return '[profundidade máxima]';
  }
  if (value instanceof Date) {
    return value;
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return `[binário ${value.byteLength} bytes]`;
  }
  if (value instanceof URL) {
    return sanitizeString(value.href);
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactValue(item, depth + 1, seen));
    }
    if (value instanceof Error) {
      return redactError(value, depth, seen);
    }
    if (value instanceof Map) {
      return redactEntries(value.entries(), depth, seen);
    }
    if (typeof Headers !== 'undefined' && value instanceof Headers) {
      return redactEntries(value.entries(), depth, seen);
    }
    if (isPlainObject(value)) {
      return redactEntries(Object.entries(value), depth, seen);
    }
    // Instâncias de classe: só as propriedades próprias enumeráveis.
    return redactEntries(Object.entries(value), depth, seen);
  } finally {
    seen.delete(value);
  }
}

function redactEntries(
  entries: Iterable<[unknown, unknown]>,
  depth: number,
  seen: WeakSet<object>,
): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [rawKey, item] of entries) {
    const key = String(rawKey);
    output[key] = isSensitiveKey(key) ? REDACTED : redactValue(item, depth + 1, seen);
  }
  return output;
}

function redactError(error: Error, depth: number, seen: WeakSet<object>): Record<string, unknown> {
  const output: Record<string, unknown> = {
    type: error.name,
    message: sanitizeString(error.message),
  };
  if (error.stack) {
    output.stack = sanitizeString(error.stack);
  }
  for (const [key, item] of Object.entries(error)) {
    output[key] = isSensitiveKey(key) ? REDACTED : redactValue(item, depth + 1, seen);
  }
  if (error.cause !== undefined) {
    output.cause = redactValue(error.cause, depth + 1, seen);
  }
  return output;
}

/** Caminhos do redact nativo do pino (defesa extra; o mascaramento profundo roda antes). */
function nativeRedactPaths(): string[] {
  const paths: string[] = [];
  for (const key of SENSITIVE_KEYS) {
    paths.push(key, `*.${key}`, `*.*.${key}`);
  }
  return paths;
}

function defaultLevel(): string {
  const configured = process.env.LOG_LEVEL?.trim();
  if (configured) {
    return configured;
  }
  return process.env.NODE_ENV === 'test' ? 'silent' : 'info';
}

export function buildLoggerOptions(overrides: LoggerOptions = {}): LoggerOptions {
  return {
    level: defaultLevel(),
    base: { app: 'recjota' },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: nativeRedactPaths(), censor: REDACTED },
    // Erros já chegam serializados e mascarados pelo hook abaixo (redactError).
    serializers: { err: (value: unknown) => value },
    formatters: {
      level: (label) => ({ level: label }),
      bindings: (bindings) => redactDeep(bindings) as Record<string, unknown>,
    },
    hooks: {
      logMethod(args, method) {
        const [first, ...rest] = args;
        const safeArgs: unknown[] = [];
        if (first instanceof Error) {
          // logger.error(err, 'msg?'): mantém o formato { err: {...} } do pino.
          safeArgs.push({ err: redactDeep(first) });
          if (rest.length === 0) {
            safeArgs.push(sanitizeString(first.message));
          }
        } else {
          safeArgs.push(redactDeep(first));
        }
        for (const arg of rest) {
          safeArgs.push(redactDeep(arg));
        }
        method.apply(this, safeArgs as Parameters<typeof method>);
      },
    },
    ...overrides,
  };
}

/** Logger raiz da aplicação. */
export const logger: Logger = pino(buildLoggerOptions());

/** Logger filho com contexto fixo (ex.: `{ module: 'publishing', postId }`). */
export function createLogger(bindings: Record<string, unknown>): Logger {
  return logger.child(bindings);
}
