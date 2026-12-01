import 'server-only';
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import { drizzle, type NodePgDatabase, type NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { PgTransaction, PgTransactionConfig } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { getEnv } from '../lib/env';
import { logger } from '../lib/logger';
import * as schema from './schema';

/**
 * Conexão única com o Postgres (pool do node-postgres + Drizzle).
 * Criada no primeiro uso; em desenvolvimento fica em `globalThis` para o hot
 * reload do Next não abrir um pool novo a cada edição.
 */

export type Schema = typeof schema;
export type Database = NodePgDatabase<Schema>;
export type Transaction = PgTransaction<
  NodePgQueryResultHKT,
  Schema,
  ExtractTablesWithRelations<Schema>
>;
/** Aceita o banco ou uma transação em andamento. */
export type DbOrTx = Database | Transaction;

interface DbState {
  pool: pg.Pool;
  db: Database;
  url: string;
}

const GLOBAL_KEY = Symbol.for('recjota.db');
type GlobalWithDb = typeof globalThis & { [GLOBAL_KEY]?: DbState };

function state(): DbState {
  const holder = globalThis as GlobalWithDb;
  const url = getEnv().DATABASE_URL;
  const current = holder[GLOBAL_KEY];
  if (current && current.url === url) {
    return current;
  }
  if (current) {
    // DATABASE_URL mudou (testes): fecha o pool antigo.
    void current.pool.end().catch(() => undefined);
  }
  const pool = new pg.Pool({
    connectionString: url,
    max: Number(process.env.DATABASE_POOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  pool.on('error', (error) => {
    logger.error({ err: error }, 'Erro numa conexão ociosa do Postgres');
  });
  const created: DbState = { pool, db: drizzle({ client: pool, schema }), url };
  holder[GLOBAL_KEY] = created;
  return created;
}

/** Instância do Drizzle (cria o pool no primeiro uso). */
export function getDb(): Database {
  return state().db;
}

/** Pool do node-postgres, para SQL cru e ferramentas. */
export function getPool(): pg.Pool {
  return state().pool;
}

/** `db.select()...`: atalho preguiçoso para `getDb()`. */
export const db: Database = new Proxy({} as Database, {
  get(_target, property) {
    const instance = getDb();
    const value = Reflect.get(instance, property, instance);
    return typeof value === 'function' ? value.bind(instance) : value;
  },
});

/**
 * Executa `fn` numa transação: commit se resolver, rollback se lançar.
 * Casos de uso devem receber o `tx` e repassá-lo às consultas.
 */
export function withTransaction<T>(
  fn: (tx: Transaction) => Promise<T>,
  config?: PgTransactionConfig,
): Promise<T> {
  return getDb().transaction(fn, config);
}

/** Fecha o pool (encerramento do worker, fim dos testes). */
export async function closeDb(): Promise<void> {
  const holder = globalThis as GlobalWithDb;
  const current = holder[GLOBAL_KEY];
  if (current) {
    holder[GLOBAL_KEY] = undefined;
    await current.pool.end();
  }
}
