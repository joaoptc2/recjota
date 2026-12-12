import 'server-only';
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise';
import { safeDatabaseErrorMessage } from '@/server/lib/db-errors';

/**
 * Leitura do MySQL/MariaDB do Laravel (importador, ARQUITETURA §31) pelo `mysql2`, já dependência
 * desde a Fase A. Uma conexão só, em modo leitura, com:
 * - `dateStrings`: datas como o texto gravado (o Laravel grava em UTC; o fuso da sessão é o de
 *   `LARAVEL_DB_TIME_ZONE`, o mesmo das sessões do Laravel em produção, para os `TIMESTAMP`
 *   voltarem como foram escritos);
 * - BIGINT e DECIMAL como texto (nada de arredondamento silencioso);
 * - JSON como texto (o MySQL 8 tem o tipo `JSON`; o MariaDB grava `longtext` com `json_valid`):
 *   o importador faz o parse e tira o NUL igual nos dois;
 * - utf8mb4 (emoji preservado).
 * Linhas sempre em lotes pela chave (`id > ?` em ordem, `LIMIT`): nunca uma tabela inteira na
 * memória. Nenhuma mensagem leva a URL, o usuário ou a senha.
 */

export type SourceRow = Record<string, unknown>;

export class LaravelSourceError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'LaravelSourceError';
  }
}

export interface SourceConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

/** `mysql://usuario:senha@host:porta/banco` (ou `mariadb://`) → partes; inválida → erro sem a URL. */
export function parseLaravelDatabaseUrl(value: string): SourceConfig {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new LaravelSourceError(
      'LARAVEL_DATABASE_URL inválida: use mysql://usuario:senha@host:porta/banco (o banco temporário com a cópia do MySQL do Laravel).',
    );
  }
  if (url.protocol !== 'mysql:' && url.protocol !== 'mariadb:') {
    throw new LaravelSourceError(
      'LARAVEL_DATABASE_URL precisa começar com mysql:// (ou mariadb://).',
    );
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (database === '' || url.hostname === '') {
    throw new LaravelSourceError(
      'LARAVEL_DATABASE_URL sem host ou sem o nome do banco: use mysql://usuario:senha@host:porta/banco.',
    );
  }
  return {
    host: url.hostname,
    port: url.port === '' ? 3306 : Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database,
  };
}

export interface LaravelSource {
  query<T extends SourceRow = SourceRow>(sql: string, params?: unknown[]): Promise<T[]>;
  tableExists(table: string): Promise<boolean>;
  countRows(table: string): Promise<number>;
  /** O próximo AUTO_INCREMENT (ids que o Laravel já entregou), ou `null` se não informado. */
  autoIncrement(table: string): Promise<number | null>;
  close(): Promise<void>;
}

/** Nome de tabela ou coluna conhecido (do código), entre crases. */
export function quoteIdentifier(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
    throw new Error(`Identificador inválido: ${name}`);
  }
  return `\`${name}\``;
}

export async function openLaravelSource(url: string, timeZone: string): Promise<LaravelSource> {
  const config = parseLaravelDatabaseUrl(url);
  let connection: Connection;
  try {
    connection = await mysql.createConnection({
      ...config,
      charset: 'utf8mb4_unicode_ci',
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      decimalNumbers: false,
      connectTimeout: 10_000,
      timezone: 'Z',
      typeCast(field, next) {
        if (field.type === 'JSON' || field.extendedFormat === 'json') {
          return field.string('utf8');
        }
        return next();
      },
    });
  } catch (error) {
    throw new LaravelSourceError(
      `Não foi possível conectar ao MySQL do Laravel (${safeDatabaseErrorMessage(error)}). Confira LARAVEL_DATABASE_URL (host, porta, usuário, senha e banco) e se o banco temporário está no ar.`,
      { cause: error },
    );
  }
  try {
    // Só leitura, no fuso das sessões do Laravel (os TIMESTAMP voltam como foram gravados).
    await connection.query('SET SESSION TRANSACTION READ ONLY');
    await connection.query('SET time_zone = ?', [timeZone]);
  } catch (error) {
    await connection.end().catch(() => undefined);
    throw new LaravelSourceError(
      `O MySQL do Laravel recusou a configuração da sessão (${safeDatabaseErrorMessage(error)}). Confira LARAVEL_DB_TIME_ZONE (ex.: +00:00).`,
      { cause: error },
    );
  }
  const run = async <T extends SourceRow>(sql: string, params: unknown[] = []): Promise<T[]> => {
    try {
      const [rows] = await connection.query<RowDataPacket[]>(sql, params);
      return rows as unknown as T[];
    } catch (error) {
      throw new LaravelSourceError(
        `Falha ao ler o MySQL do Laravel (${safeDatabaseErrorMessage(error)}).`,
        { cause: error },
      );
    }
  };
  return {
    query: run,
    async tableExists(table) {
      const rows = await run<{ n: number | string }>(
        'SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
        [table],
      );
      return Number(rows[0]?.n ?? 0) > 0;
    },
    async countRows(table) {
      const rows = await run<{ n: number | string }>(
        `SELECT COUNT(*) AS n FROM ${quoteIdentifier(table)}`,
      );
      return Number(rows[0]?.n ?? 0);
    },
    async autoIncrement(table) {
      const rows = await run<{ n: number | string | null }>(
        'SELECT AUTO_INCREMENT AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
        [table],
      );
      const value = rows[0]?.n;
      return value === null || value === undefined ? null : Number(value);
    },
    async close() {
      await connection.end().catch(() => undefined);
    },
  };
}

/**
 * Lotes de uma tabela pela chave: `WHERE chave > ? ORDER BY chave LIMIT n`. A consulta pode
 * trazer colunas a mais (`select`/`from` com JOIN), sempre com a chave da tabela principal.
 */
export async function* keysetBatches(
  source: LaravelSource,
  options: {
    table: string;
    key?: string;
    batch: number;
    select?: string;
    from?: string;
    where?: string;
  },
): AsyncGenerator<SourceRow[]> {
  const key = options.key ?? 'id';
  const alias = options.from === undefined ? quoteIdentifier(options.table) : 't';
  const from = options.from ?? quoteIdentifier(options.table);
  const select = options.select ?? '*';
  const keyColumn = `${alias}.${quoteIdentifier(key)}`;
  let after: unknown = null;
  for (;;) {
    const conditions = [after === null ? '1=1' : `${keyColumn} > ?`];
    if (options.where !== undefined) {
      conditions.push(`(${options.where})`);
    }
    const rows = await source.query(
      `SELECT ${select} FROM ${from} WHERE ${conditions.join(' AND ')} ORDER BY ${keyColumn} LIMIT ${Number(options.batch)}`,
      after === null ? [] : [after],
    );
    if (rows.length === 0) {
      return;
    }
    yield rows;
    if (rows.length < options.batch) {
      return;
    }
    after = rows[rows.length - 1]?.[key];
  }
}
