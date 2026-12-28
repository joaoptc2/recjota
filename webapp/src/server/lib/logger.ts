import 'server-only';
import pino, { type Logger, type LoggerOptions } from 'pino';
import { PUBLIC_TOKEN_PREFIXES } from '@/shared/public-links';
import { safeDatabaseErrorFields } from './db-errors';

/**
 * Log estruturado (JSON) com mascaramento de segredos em qualquer
 * profundidade: chaves sensíveis viram "[REDACTED]" e strings com tokens em
 * query string, cabeçalho Bearer ou JSON cru são mascaradas. Nunca confie só
 * nisso: não passe segredos para o log de propósito.
 */

export type { Logger };

export const REDACTED = '[REDACTED]';

/**
 * Chaves cujo valor nunca vai para o log (comparação sem caixa, sem "_"/"-"):
 * o nome exato ou terminado nele. Sem `key` puro, que pegaria `settings.key`.
 */
export const SENSITIVE_KEYS = [
  'access_token',
  'refresh_token',
  'password',
  'pass', // auth do nodemailer, SMTP_PASS
  'passwd',
  'token',
  'authorization',
  'cookie',
  'secret',
  'api_key',
  'private_key', // VAPID_PRIVATE_KEY
  'app_key', // APP_KEY
  'secret_key',
  'credential',
  'signature',
  'p256dh', // assinatura de push
  'auth_code',
  'authorization_code',
  'oauth_code',
  // Galerias (ESPEC-FASES-2-4, C-1): o PIN de 6 dígitos (`pin`, `galleryPin`), toda coluna
  // cifrada (`token_encrypted`, `pin_encrypted`) e o hash do link (`token_hash`, que `token` não
  // pega: a comparação é pelo fim da chave).
  'pin',
  'encrypted',
  'token_hash',
  // Código por e-mail (ESPEC-FASES-2-4, A.5 e C-1; passo C2): o código em si (`otp`, `otpCode`,
  // `otp_code`) e o HMAC dele (`code_hmac`, `hmac`). O código nunca vai para o log com a chave
  // `code`, que só é redigida com 32 caracteres ou mais.
  'otp',
  'otp_code',
  'hmac',
  // Cobrança (ESPEC-FASES-2-4, H.9 e C-1; passo F4-6): o código Pix copia e cola (`brcode`), a
  // chave Pix (`pixKey`, `pix_key`) e a linha digitável do boleto (`boletoLine`, `boleto_line`).
  'brcode',
  'pix_key',
  'boleto_line',
  // Termos de imagem e conferência CFM (ESPEC-FASE-5, CFM-D11; trilha F0): nome de paciente nunca
  // no log. O nome de quem aparece e o do responsável (`subjectName`, `subject_name_encrypted`
  // também caem aqui pela normalização) e o texto livre que pode citar paciente: a finalidade do
  // termo, a nota da revogação e a justificativa de um termo de atenção (revisão adversarial).
  // Atenção: `purpose` redige também a finalidade de um link do comercial num log (só o valor).
  'subject_name',
  'guardian_name',
  'purpose',
  'revocation_note',
  'justification',
] as const;

/**
 * Chaves sensíveis só quando o valor é texto: `auth` (assinatura de push;
 * `auth: { user, pass }` do nodemailer é objeto e só o `pass` sai) e `code`
 * longo (código OAuth; códigos de erro como `23505`, `ECONNREFUSED` ou
 * `invalid_state_transition` são curtos e continuam no log).
 */
const SENSITIVE_WHEN_STRING: Record<string, (value: string) => boolean> = {
  auth: () => true,
  code: (value) => value.length >= 32,
  // O `input` do erro de URL inválida do Node (ERR_INVALID_URL) é a URL inteira: com usuário e
  // senha, sai inteiro (achado SEC-01). O `input` sem "://…@" continua no log.
  input: (value) => /:\/\/[^\s]*@/.test(value),
};

const NORMALIZED_SENSITIVE = SENSITIVE_KEYS.map((key) => normalizeKey(key));
const MAX_DEPTH = 10;

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * `true` para chaves sensíveis: o nome exato ou terminado nele
 * (`client_secret`, `igAccessToken`, `set-cookie`, `tokens`, `SMTP_PASS`,
 * `VAPID_PRIVATE_KEY`, `credentials`), além de qualquer chave que comece com
 * "password".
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

/** Chave sensível para este valor (inclui `auth` e `code` longo quando texto). */
export function isSensitiveEntry(key: string, value: unknown): boolean {
  if (isSensitiveKey(key)) {
    return true;
  }
  const check = SENSITIVE_WHEN_STRING[normalizeKey(key)];
  return check !== undefined && typeof value === 'string' && check(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Prefixos de caminho cujo segmento seguinte é um token: os links do próprio sistema (redefinição
 * de senha, convite, link mágico de aprovação e lote, mídia assinada para a Meta) e as páginas
 * públicas por token, da **mesma lista** que o proxy usa para os cabeçalhos
 * (`PUBLIC_TOKEN_PREFIXES`: galeria, orçamento, contrato, verificar, pagar). Prefixo público novo
 * entra lá e já sai redigido aqui (revisão F4-15, F415-04: `/pagar/`, `/orcamento/` e
 * `/contrato/` ficavam de fora da lista solta de antes). O mais longo vem antes (`aprovar/lote`).
 */
export const TOKEN_PATH_PREFIXES: readonly string[] = Object.freeze(
  [
    'redefinir-senha',
    'convite',
    'aprovar/lote',
    'aprovar',
    'm',
    ...PUBLIC_TOKEN_PREFIXES.map((prefix) => prefix.replace(/^\/+|\/+$/g, '')),
  ].sort((a, b) => b.length - a.length),
);

const TOKEN_PATH_PATTERN = new RegExp(
  `\\/(${TOKEN_PATH_PREFIXES.map(escapeRegExp).join('|')})\\/[^/?#\\s"']+`,
  'g',
);

const STRING_PATTERNS: Array<[RegExp, string]> = [
  // ?access_token=...&  (URLs da Graph API, corpo form-urlencoded), inclusive
  // com prefixo: fb_exchange_token=, id_token=, appsecret_proof=; e a chave de
  // instalação do /primeiro-acesso (?chave=).
  [
    /(^|[?&;\s"'])((?:[a-z_]*_)?(?:token|secret)=|(?:appsecret_proof|password|code|chave)=)[^&#\s"';]+/gi,
    `$1$2${REDACTED}`,
  ],
  // "access_token": "..." dentro de JSON cru
  [
    /("(?:access_token|refresh_token|id_token|client_secret|password|token|code)"\s*:\s*")(?:[^"\\]|\\.)*"/gi,
    `$1${REDACTED}"`,
  ],
  // Tokens no caminho dos links do sistema e das páginas públicas (TOKEN_PATH_PREFIXES).
  [TOKEN_PATH_PATTERN, `/$1/${REDACTED}`],
  // Authorization: Bearer xxx / Basic xxx
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/g, `$1 ${REDACTED}`],
  // Senha em URL de conexão (postgres://usuario:senha@host, redis://:senha@host), inclusive a
  // senha que quebra a URL (com / # ? %), até o último @ antes de um espaço (achado SEC-01).
  [/\b((?:postgres(?:ql)?|rediss?|mysql|mariadb):\/\/[^:/?#@\s"']*:)[^\s"']*@/gi, `$1${REDACTED}@`],
];

const EMAIL_PATTERN =
  /([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;

/**
 * Mascara os e-mails de um texto como `a***@dominio` (revisão F4-15, F415-02): a mensagem, a
 * resposta e o stack de um erro do SMTP trazem o destinatário recusado. Os erros passam por aqui no
 * log (`redactError`) e o transporte de e-mail já devolve o erro do SMTP mascarado.
 */
export function maskEmails(value: string): string {
  return value.replace(EMAIL_PATTERN, '$1***@$2');
}

/** Texto de erro para o log: tokens mascarados e e-mails mascarados. */
function sanitizeErrorText(value: string): string {
  return maskEmails(sanitizeString(value));
}

/**
 * Erro do nodemailer (tem `command`, `responseCode`, `rejected`…): no log só o código, a resposta
 * numérica, o comando e se é permanente — `response`, `rejected`, `rejectedErrors`, `accepted`,
 * `envelope` e `recipient` levam os endereços (F415-02). Mensagem e stack saem mascarados.
 */
const SMTP_ERROR_MARKERS = ['command', 'responseCode', 'rejected', 'rejectedErrors', 'envelope'];

function isSmtpError(error: Error): boolean {
  return SMTP_ERROR_MARKERS.some((key) => Object.hasOwn(error, key));
}

function smtpErrorFields(error: Error): Record<string, unknown> {
  const fields = error as Error & {
    code?: unknown;
    responseCode?: unknown;
    command?: unknown;
    permanent?: unknown;
  };
  const output: Record<string, unknown> = {
    type: error.name,
    message: sanitizeErrorText(error.message),
  };
  if (error.stack) {
    output.stack = sanitizeErrorText(error.stack);
  }
  if (typeof fields.code === 'string') output.code = fields.code;
  if (typeof fields.responseCode === 'number') output.responseCode = fields.responseCode;
  if (typeof fields.command === 'string') output.command = sanitizeErrorText(fields.command);
  if (typeof fields.permanent === 'boolean') output.permanent = fields.permanent;
  return output;
}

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
    output[key] = isSensitiveEntry(key, item) ? REDACTED : redactValue(item, depth + 1, seen);
  }
  return output;
}

function redactError(error: Error, depth: number, seen: WeakSet<object>): Record<string, unknown> {
  // Erro do banco (`DrizzleQueryError`, erro do pg): só os campos sem dado — os
  // parâmetros da consulta e o `detail` do Postgres podem trazer token, endereço
  // de push ou e-mail (`src/server/lib/db-errors.ts`). O resto das propriedades
  // não entra; a causa (o erro do pg) passa pelo mesmo caminho.
  const database = safeDatabaseErrorFields(error);
  if (database !== null) {
    if (error.cause !== undefined) {
      database.cause = redactValue(error.cause, depth + 1, seen);
    }
    return database;
  }
  if (isSmtpError(error)) {
    const smtp = smtpErrorFields(error);
    if (error.cause !== undefined) {
      smtp.cause = redactValue(error.cause, depth + 1, seen);
    }
    return smtp;
  }
  const output: Record<string, unknown> = {
    type: error.name,
    message: sanitizeErrorText(error.message),
  };
  if (error.stack) {
    output.stack = sanitizeErrorText(error.stack);
  }
  for (const [key, item] of Object.entries(error)) {
    output[key] = isSensitiveEntry(key, item)
      ? REDACTED
      : typeof item === 'string'
        ? sanitizeErrorText(item)
        : redactValue(item, depth + 1, seen);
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
          const err = redactDeep(first) as { message?: unknown };
          safeArgs.push({ err });
          if (rest.length === 0) {
            // A mensagem já redigida (a do erro do banco sai sem os parâmetros).
            safeArgs.push(typeof err.message === 'string' ? err.message : '');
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

/**
 * O pino não passa os campos de `child(bindings)` pelo `formatters.bindings`
 * (ele o troca por um que devolve os campos como vieram): sem isto, um
 * segredo ou um erro do banco num `child({...})` iria cru para o log. Os
 * filhos herdam o `child` trocado (cada filho é `Object.create(pai)`).
 */
function redactChildBindings(instance: Logger): Logger {
  const original = instance.child;
  instance.child = function child(this: Logger, bindings, options) {
    return original.call(this, redactDeep(bindings) as typeof bindings, options);
  } as Logger['child'];
  return instance;
}

/** Monta um logger com as opções e o mascaramento (o raiz e os testes usam). */
export function buildLogger(
  overrides: LoggerOptions = {},
  destination?: pino.DestinationStream,
): Logger {
  const options = buildLoggerOptions(overrides);
  return redactChildBindings(
    destination === undefined ? pino(options) : pino(options, destination),
  );
}

/** Logger raiz da aplicação. */
export const logger: Logger = buildLogger();

/** Logger filho com contexto fixo (ex.: `{ module: 'publishing', postId }`). */
export function createLogger(bindings: Record<string, unknown>): Logger {
  return logger.child(bindings);
}
