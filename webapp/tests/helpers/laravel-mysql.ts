import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { isCi } from './ffmpeg';

/**
 * MariaDB dos testes do importador do Laravel. Carrega o DDL real do Laravel
 * (`tests/fixtures/laravel/schema.sql`, tirado do `php artisan migrate`) e as linhas de fixture
 * (`data.sql`, gravadas pelos models do Laravel) num banco próprio por teste.
 *
 * Localmente, sem MariaDB no ar, os testes pulam com a instrução de subir; **no CI não**: lá eles
 * rodam e falham dizendo o que fazer (como os testes de vídeo sem ffmpeg).
 */

export const DEFAULT_LARAVEL_MYSQL_URL = 'mysql://root@127.0.0.1:33069';

export function laravelMysqlBaseUrl(): string {
  return process.env.LARAVEL_TEST_MYSQL_URL ?? DEFAULT_LARAVEL_MYSQL_URL;
}

const FIXTURES = new URL('../fixtures/laravel/', import.meta.url);

export interface LaravelManifest {
  app_key: string;
  previous_key: string;
  mysql_time_zone: string;
  passwords: Record<string, string>;
  approval_link_token: string;
  invitation_token: string;
  tokens: Record<string, string>;
  files: Record<string, Record<string, string>>;
  ids: Record<string, number> & { posts: Record<string, number> };
}

export const laravelManifest = JSON.parse(
  readFileSync(new URL('manifest.json', FIXTURES), 'utf8'),
) as LaravelManifest;

export const laravelCrypto = JSON.parse(readFileSync(new URL('crypto.json', FIXTURES), 'utf8')) as {
  cipher: string;
  app_key: string;
  previous_key: string;
  payloads: Array<{ key: 'current' | 'previous'; plaintext: string; payload: string }>;
  serialized: { plaintext: string; payload: string };
  bcrypt: { plaintext: string; hash: string };
};

let available: boolean | undefined;

async function connectServer(): Promise<mysql.Connection> {
  const url = new URL(laravelMysqlBaseUrl());
  return mysql.createConnection({
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username || 'root'),
    password: decodeURIComponent(url.password),
    multipleStatements: true,
    charset: 'utf8mb4_unicode_ci',
    connectTimeout: 3_000,
  });
}

/** O MariaDB local (ou o do CI) responde? */
export async function hasLaravelMysql(): Promise<boolean> {
  if (available !== undefined) {
    return available;
  }
  try {
    const connection = await connectServer();
    await connection.end();
    available = true;
  } catch {
    available = false;
  }
  return available;
}

export const LARAVEL_MYSQL_MISSING_MESSAGE =
  'MariaDB dos testes do importador não respondeu (LARAVEL_TEST_MYSQL_URL, padrão mysql://root@127.0.0.1:33069). Suba com "npm run services:up" (precisa do mariadb-server: apt-get install -y --no-install-recommends mariadb-server mariadb-client). No CI esses testes não podem ser pulados.';

/** Para `describe.skipIf(...)`: pula só fora do CI. */
export async function skipLaravelImportTests(): Promise<boolean> {
  if (await hasLaravelMysql()) {
    return false;
  }
  if (isCi()) {
    return false; // roda e falha no beforeAll com a instrução
  }
  console.warn(LARAVEL_MYSQL_MISSING_MESSAGE);
  return true;
}

export async function requireLaravelMysql(): Promise<void> {
  if (!(await hasLaravelMysql())) {
    throw new Error(LARAVEL_MYSQL_MISSING_MESSAGE);
  }
}

export interface LaravelFixtureDb {
  name: string;
  url: string;
  /** SQL avulso no banco de fixture (para montar os casos ruins). */
  exec(sql: string, params?: unknown[]): Promise<void>;
  drop(): Promise<void>;
}

/** Banco novo com o DDL do Laravel; `withData` carrega também as linhas de fixture. */
export async function createLaravelFixtureDb(
  options: { withData?: boolean } = {},
): Promise<LaravelFixtureDb> {
  const name = `rjl_${process.pid}_${randomBytes(4).toString('hex')}`;
  const server = await connectServer();
  try {
    await server.query(
      `CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
    await server.query(`USE \`${name}\``);
    await server.query(readFileSync(new URL('schema.sql', FIXTURES), 'utf8'));
    if (options.withData !== false) {
      await server.query(readFileSync(new URL('data.sql', FIXTURES), 'utf8'));
    }
  } finally {
    await server.end();
  }
  const base = new URL(laravelMysqlBaseUrl());
  base.pathname = `/${name}`;
  return {
    name,
    url: base.toString(),
    async exec(sql, params = []) {
      const connection = await connectServer();
      try {
        await connection.query(`USE \`${name}\``);
        await connection.query("SET time_zone = '+00:00'");
        await connection.query(sql, params);
      } finally {
        await connection.end();
      }
    },
    async drop() {
      const connection = await connectServer();
      try {
        await connection.query(`DROP DATABASE IF EXISTS \`${name}\``);
      } finally {
        await connection.end();
      }
    },
  };
}
