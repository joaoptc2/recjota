import 'server-only';

/**
 * Erros do banco sem os valores da consulta (regra do projeto: nunca token
 * ou senha em log). O `DrizzleQueryError` do drizzle-orm leva os parâmetros
 * da consulta em `params` **e no próprio texto** ("Failed query: …\nparams:
 * …", repetido no `stack`), e o erro do `pg` (`cause`) leva em `detail` o
 * valor que violou a chave ("Key (endpoint)=(https://…) already exists.") e
 * na mensagem o literal recusado ('invalid input syntax for type integer:
 * "…"'). Os parâmetros podem ser hash de token, endereço de push com a
 * credencial, e-mail, chave `auth`. Sai só o que diagnostica sem dado:
 * mensagem (sem trecho entre aspas, salvo os nomes do próprio erro), código,
 * gravidade, constraint, tabela, coluna, esquema, rotina e o SQL com os
 * marcadores `$1…` (sem valor).
 */

export const DB_ERROR_REDACTED = '[REDACTED]';

interface DrizzleQueryErrorLike extends Error {
  query: string;
  params: unknown[];
}

interface PgErrorLike extends Error {
  code: string;
  severity?: string;
}

/** O erro do drizzle que embrulha a falha de uma consulta (`DrizzleQueryError`). */
export function isDrizzleQueryError(error: unknown): error is DrizzleQueryErrorLike {
  return (
    error instanceof Error &&
    typeof (error as { query?: unknown }).query === 'string' &&
    Array.isArray((error as { params?: unknown }).params)
  );
}

/** Erro devolvido pelo servidor Postgres (`DatabaseError` do pg: `severity` + SQLSTATE). */
export function isPostgresError(error: unknown): error is PgErrorLike {
  return (
    error instanceof Error &&
    typeof (error as { code?: unknown }).code === 'string' &&
    /^[0-9A-Z]{5}$/.test((error as unknown as { code: string }).code) &&
    typeof (error as { severity?: unknown }).severity === 'string'
  );
}

interface MysqlErrorLike extends Error {
  code?: string;
  errno?: number;
  sqlState?: string;
  sqlMessage?: string;
  sql?: string;
}

/**
 * Erro do servidor MySQL/MariaDB devolvido pelo `mysql2` (importador do Laravel, ARQUITETURA
 * §31): `errno` + `sqlState`, com `sqlMessage` (pode levar o valor recusado entre aspas, como
 * "Duplicate entry '…'" e "Access denied for user '…'@'…'") e `sql` (a consulta, com os valores
 * quando formatada no cliente).
 */
export function isMysqlError(error: unknown): error is MysqlErrorLike {
  return (
    error instanceof Error &&
    typeof (error as { errno?: unknown }).errno === 'number' &&
    (typeof (error as { sqlState?: unknown }).sqlState === 'string' ||
      typeof (error as { sqlMessage?: unknown }).sqlMessage === 'string')
  );
}

/** Mensagem do MySQL sem nenhum trecho entre aspas (simples, duplas ou crase). */
export function mysqlSafeMessage(message: string): string {
  return message
    .replace(/'(?:[^'\\]|\\.)*'/g, DB_ERROR_REDACTED)
    .replace(/"(?:[^"\\]|\\.)*"/g, DB_ERROR_REDACTED)
    .replace(/'[^']*$/, DB_ERROR_REDACTED);
}

/**
 * Uma linha que descreve um erro do banco (pg, drizzle ou mysql2) ou de conexão, sem dado:
 * código, mensagem sem os trechos entre aspas e os nomes (constraint, tabela, coluna) que o
 * próprio erro declara. Erro que não é do banco: só o nome dele (a mensagem pode ter valor).
 */
export function safeDatabaseErrorMessage(error: unknown): string {
  if (isDrizzleQueryError(error)) {
    return error.cause === undefined
      ? 'Falha numa consulta ao banco.'
      : safeDatabaseErrorMessage(error.cause);
  }
  if (isPostgresError(error)) {
    const fields = safeDatabaseErrorFields(error) ?? {};
    const names = ['constraint', 'table', 'column']
      .map((field) => fields[field])
      .filter((value): value is string => typeof value === 'string');
    return `${error.code}: ${String(fields.message ?? '')}${names.length > 0 ? ` (${names.join(', ')})` : ''}`;
  }
  if (isMysqlError(error)) {
    const message = mysqlSafeMessage(error.sqlMessage ?? error.message);
    return `${error.code ?? `errno ${error.errno}`}: ${message}`;
  }
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? `${code} (${error.name})` : error.name;
  }
  return 'erro desconhecido';
}

/** Texto do drizzle sem a linha dos parâmetros: "Failed query: <sql>". */
export function drizzleSafeMessage(error: DrizzleQueryErrorLike): string {
  return `Failed query: ${error.query}`;
}

/**
 * Mensagem do Postgres sem nenhum valor entre aspas. O Postgres põe o valor
 * recusado no fim (`invalid input syntax for type integer: "…"`) ou no meio
 * (`value "…" is out of range`, `relation "…" does not exist` de um cast
 * para regclass, `time zone "…" not recognized`), e não escapa as aspas de
 * dentro do valor (`"a"b"`). Ficam só os nomes do próprio erro (`keep`:
 * constraint, tabela, coluna, esquema, tipo, que vêm do esquema e não do
 * parâmetro); todo o resto, do primeiro ao último `"` que sobrar, vira
 * `[REDACTED]` (redige demais quando há dois trechos, nunca de menos).
 */
export function postgresSafeMessage(message: string, keep: readonly string[] = []): string {
  // Trechos `"nome"` dos nomes do próprio erro: as aspas deles não contam.
  const kept: Array<readonly [number, number]> = [];
  for (const name of keep) {
    if (name === '' || name.includes('"')) {
      continue;
    }
    const quoted = `"${name}"`;
    for (let at = message.indexOf(quoted); at !== -1; at = message.indexOf(quoted, at + 1)) {
      kept.push([at, at + quoted.length]);
    }
  }
  const isKept = (index: number) => kept.some(([from, to]) => index >= from && index < to);
  let first = -1;
  let last = -1;
  for (let index = 0; index < message.length; index++) {
    if (message[index] === '"' && !isKept(index)) {
      if (first === -1) {
        first = index;
      }
      last = index;
    }
  }
  if (first === -1) {
    return message;
  }
  return last > first
    ? `${message.slice(0, first)}${DB_ERROR_REDACTED}${message.slice(last + 1)}`
    : `${message.slice(0, first)}${DB_ERROR_REDACTED}`;
}

/** Nomes que o próprio erro do Postgres declara (vêm do esquema, não do valor). */
function postgresIdentifiers(error: PgErrorLike): string[] {
  const record = error as unknown as Record<string, unknown>;
  return ['constraint', 'table', 'column', 'schema', 'dataType']
    .map((field) => record[field])
    .filter((value): value is string => typeof value === 'string');
}

/** Campos do erro do Postgres que só descrevem o erro (sem valor de linha nem de parâmetro). */
const POSTGRES_SAFE_FIELDS = [
  'code',
  'severity',
  'constraint',
  'table',
  'column',
  'schema',
  'dataType',
  'routine',
] as const;

/** Campos do erro do Postgres com valores de dado: `detail`, `where`, `internalQuery`, `hint`… */
const POSTGRES_UNSAFE_FIELDS = [
  'detail',
  'hint',
  'where',
  'internalQuery',
  'internalPosition',
  'position',
  'file',
  'line',
] as const;

/** Nome da classe (`DrizzleQueryError`, `DatabaseError`): o `name` dos dois é "Error"/"error". */
function errorType(error: Error): string {
  const name = error.constructor?.name;
  return typeof name === 'string' && name !== '' && name !== 'Error' ? name : error.name;
}

/** Troca a primeira linha do `stack` (o "Nome: mensagem") pela mensagem segura. */
function safeStack(error: Error, original: string, safe: string): string | undefined {
  const stack = error.stack;
  if (stack === undefined) {
    return undefined;
  }
  if (stack.includes(original)) {
    return stack.replace(original, safe);
  }
  // A mensagem não está inteira no stack (formatada por outro caminho): só os quadros.
  const frames = stack.indexOf('\n    at ');
  return `${error.name}: ${safe}${frames === -1 ? '' : stack.slice(frames)}`;
}

/**
 * Versão serializável e sem dado de um erro do banco, para o logger
 * (`redactError`): `null` se não é erro do banco. `cause` fica para quem
 * chama serializar (é o erro do pg, tratado aqui também).
 */
export function safeDatabaseErrorFields(error: unknown): Record<string, unknown> | null {
  if (isDrizzleQueryError(error)) {
    const message = drizzleSafeMessage(error);
    const output: Record<string, unknown> = {
      type: errorType(error),
      message,
      query: error.query,
      params: `${DB_ERROR_REDACTED} (${error.params.length})`,
    };
    const stack = safeStack(error, error.message, message);
    if (stack !== undefined) {
      output.stack = stack;
    }
    return output;
  }
  if (isMysqlError(error)) {
    const message = mysqlSafeMessage(error.sqlMessage ?? error.message);
    const output: Record<string, unknown> = {
      type: errorType(error),
      message,
      code: error.code,
      errno: error.errno,
      sqlState: error.sqlState,
    };
    const stack = safeStack(error, error.message, message);
    if (stack !== undefined) {
      output.stack = stack;
    }
    return output;
  }
  if (isPostgresError(error)) {
    const message = postgresSafeMessage(error.message, postgresIdentifiers(error));
    const output: Record<string, unknown> = { type: errorType(error), message };
    for (const field of POSTGRES_SAFE_FIELDS) {
      const value = (error as unknown as Record<string, unknown>)[field];
      if (value !== undefined) {
        output[field] = value;
      }
    }
    const stack = safeStack(error, error.message, message);
    if (stack !== undefined) {
      output.stack = stack;
    }
    return output;
  }
  return null;
}

/**
 * Limpa **no próprio objeto** os erros do banco de uma cadeia (`cause`),
 * para os caminhos que não passam pelo logger: o erro que sobe de uma página
 * e o Next imprime no stderr, e o `failedReason`/`stacktrace` que o BullMQ
 * grava no Redis quando um job falha. Nada no código lê `params`, `detail`
 * nem o texto do erro do banco (as decisões usam `code`/`constraint`).
 */
export function scrubDatabaseErrors(error: unknown, depth = 0): void {
  if (depth > 5 || !(error instanceof Error)) {
    return;
  }
  if (isDrizzleQueryError(error)) {
    const original = error.message;
    const message = drizzleSafeMessage(error);
    const stack = safeStack(error, original, message);
    error.message = message;
    if (stack !== undefined) {
      error.stack = stack;
    }
    error.params = [];
  } else if (isMysqlError(error)) {
    const original = error.message;
    const message = mysqlSafeMessage(error.sqlMessage ?? original);
    const stack = safeStack(error, original, message);
    error.message = message;
    if (stack !== undefined) {
      error.stack = stack;
    }
    error.sqlMessage = message;
    delete error.sql;
  } else if (isPostgresError(error)) {
    const original = error.message;
    const message = postgresSafeMessage(original, postgresIdentifiers(error));
    const stack = safeStack(error, original, message);
    error.message = message;
    if (stack !== undefined) {
      error.stack = stack;
    }
    for (const field of POSTGRES_UNSAFE_FIELDS) {
      if (field in error) {
        delete (error as unknown as Record<string, unknown>)[field];
      }
    }
  }
  scrubDatabaseErrors(error.cause, depth + 1);
}

const CONSOLE_PATCHED = Symbol.for('recjota.console.db-errors');

/**
 * O Next imprime no stderr, com `console.error`, o erro que sobe de uma
 * página, de um `generateMetadata` ou de uma Server Action que não o tratou
 * (o `DrizzleQueryError` de uma consulta que falhou, com os parâmetros no
 * texto). Ligado uma vez no `register()` do `src/instrumentation.ts`: antes de
 * imprimir, limpa no próprio objeto os erros do banco recebidos
 * (`scrubDatabaseErrors`). Idempotente.
 */
export function redactDatabaseErrorsInConsole(
  target: Pick<Console, 'error' | 'warn' | 'log'> = console,
): void {
  const flagged = target as typeof target & { [CONSOLE_PATCHED]?: true };
  if (flagged[CONSOLE_PATCHED]) {
    return;
  }
  flagged[CONSOLE_PATCHED] = true;
  for (const method of ['error', 'warn', 'log'] as const) {
    const original = target[method].bind(target);
    target[method] = (...args: unknown[]) => {
      for (const arg of args) {
        scrubDatabaseErrors(arg);
      }
      original(...args);
    };
  }
}
