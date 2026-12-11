import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { Redis } from 'ioredis';
import pg from 'pg';
import { closeDb, getPool } from '@/server/db/client';
import { MIGRATIONS_FOLDER, MIGRATIONS_TABLE, runMigrations } from '@/server/db/migrate';
import { closeQueues } from '@/server/jobs/queues';
import { getEnv, resetEnvCache } from '@/server/lib/env';

/**
 * Banco e Redis de teste.
 *
 * - globalSetup (processo principal do Vitest): confere se Postgres e Redis
 *   respondem, apaga sobras de execuções mortas, cria o banco-modelo
 *   `rjt_<host>_<pid>_tpl` e aplica as migrations de drizzle/ nele.
 * - Cada processo de teste (um por arquivo, pool forks) clona o modelo em
 *   `rjt_<host>_<pid>_w<worker>_<pid do processo>` e usa um prefixo de Redis
 *   com o mesmo nome. O banco é apagado ao fim do arquivo.
 * Os nomes levam o pid do processo principal: dois `npm test` simultâneos
 * nunca usam o mesmo banco.
 */

export const DEFAULT_TEST_DATABASE_URL = 'postgres://postgres@127.0.0.1:54329/recjota';
export const DEFAULT_TEST_REDIS_URL = 'redis://127.0.0.1:63799';

const NAME_ROOT = 'rjt';

/** O que o globalSetup repassa aos processos de teste (via provide/inject). */
export interface TestServicesInfo {
  /** URL do Postgres informada (DATABASE_URL); o nome do banco é trocado pelos clones. */
  databaseUrl: string;
  redisUrl: string;
  /** `rjt_<host>_<pid principal>`: prefixo de tudo que esta execução cria. */
  runPrefix: string;
  templateDatabase: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    testServices: TestServicesInfo;
  }
}

export class TestServicesUnavailableError extends Error {
  constructor(service: 'Postgres' | 'Redis', url: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(
      `${service} de teste não respondeu em ${redactUrl(url)} (${detail}). ` +
        'Rode "npm run services:up" para subir os serviços locais (ou aponte ' +
        `${service === 'Postgres' ? 'DATABASE_URL' : 'REDIS_URL'} para um ${service} no ar) e rode os testes de novo.`,
    );
    this.name = 'TestServicesUnavailableError';
  }
}

// ---------------------------------------------------------------------------
// Nomes e URLs

function hostTag(): string {
  return createHash('sha256').update(hostname()).digest('hex').slice(0, 6);
}

export function runPrefixFor(pid: number = process.pid): string {
  return `${NAME_ROOT}_${hostTag()}_${pid}`;
}

/** Troca o banco de uma URL do Postgres. */
export function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.password) parsed.password = '***';
    return parsed.toString();
  } catch {
    return url;
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Pid do processo principal embutido no nome (`rjt_<host>_<pid>_...`). */
function pidFromName(name: string): number | undefined {
  const pid = Number(name.split('_')[2]);
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

// ---------------------------------------------------------------------------
// Conexões administrativas (fora do pool da aplicação)

async function withAdminClient<T>(
  databaseUrl: string,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({
    connectionString: withDatabase(databaseUrl, 'postgres'),
    connectionTimeoutMillis: 5_000,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

function adminRedis(redisUrl: string): Redis {
  const redis = new Redis(redisUrl, {
    lazyConnect: true,
    connectTimeout: 3_000,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
  });
  // Sem ouvinte, o ioredis imprime "Unhandled error event"; a falha já chega
  // pela promessa de connect()/comando.
  redis.on('error', () => undefined);
  return redis;
}

async function deleteRedisKeys(redis: Redis, pattern: string): Promise<number> {
  let cursor = '0';
  let deleted = 0;
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
    cursor = next;
    if (keys.length > 0) {
      deleted += await redis.unlink(...keys);
    }
  } while (cursor !== '0');
  return deleted;
}

async function dropDatabase(client: pg.Client, name: string): Promise<void> {
  await client.query(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`);
}

// ---------------------------------------------------------------------------
// globalSetup

/** Falha com `TestServicesUnavailableError` se Postgres ou Redis não responderem. */
export async function assertServicesAvailable(
  databaseUrl: string,
  redisUrl: string,
): Promise<void> {
  try {
    await withAdminClient(databaseUrl, (client) => client.query('select 1'));
  } catch (error) {
    throw new TestServicesUnavailableError('Postgres', databaseUrl, error);
  }
  const redis = adminRedis(redisUrl);
  let connectionError: unknown;
  redis.on('error', (error) => {
    connectionError ??= error;
  });
  try {
    await redis.connect();
    await redis.ping();
  } catch (error) {
    throw new TestServicesUnavailableError('Redis', redisUrl, connectionError ?? error);
  } finally {
    redis.disconnect();
  }
}

/** Apaga bancos e chaves deixados por execuções deste host cujo processo já morreu. */
async function removeOrphans(databaseUrl: string, redisUrl: string): Promise<void> {
  const hostPrefix = `${NAME_ROOT}_${hostTag()}_`;
  await withAdminClient(databaseUrl, async (client) => {
    const { rows } = await client.query<{ datname: string }>(
      'select datname from pg_database where starts_with(datname, $1)',
      [hostPrefix],
    );
    for (const { datname } of rows) {
      const pid = pidFromName(datname);
      if (pid !== undefined && !isProcessAlive(pid)) {
        await dropDatabase(client, datname);
      }
    }
  });

  const redis = adminRedis(redisUrl);
  try {
    await redis.connect();
    const deadRuns = new Set<string>();
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `${hostPrefix}*`, 'COUNT', 500);
      cursor = next;
      for (const key of keys) {
        const pid = pidFromName(key);
        if (pid !== undefined && !isProcessAlive(pid)) {
          deadRuns.add(`${hostPrefix}${pid}_*`);
        }
      }
    } while (cursor !== '0');
    for (const pattern of deadRuns) {
      await deleteRedisKeys(redis, pattern);
    }
  } finally {
    redis.disconnect();
  }
}

/** Cria o banco-modelo desta execução com as migrations aplicadas. */
export async function setupTemplateDatabase(): Promise<TestServicesInfo> {
  const databaseUrl = process.env.DATABASE_URL || DEFAULT_TEST_DATABASE_URL;
  const redisUrl = process.env.REDIS_URL || DEFAULT_TEST_REDIS_URL;
  await assertServicesAvailable(databaseUrl, redisUrl);
  await removeOrphans(databaseUrl, redisUrl);

  const runPrefix = runPrefixFor(process.pid);
  const templateDatabase = `${runPrefix}_tpl`;
  await withAdminClient(databaseUrl, async (client) => {
    await dropDatabase(client, templateDatabase);
    await client.query(`CREATE DATABASE ${quoteIdent(templateDatabase)}`);
  });
  try {
    await runMigrations(withDatabase(databaseUrl, templateDatabase), MIGRATIONS_FOLDER);
  } catch (error) {
    await teardownTestDatabases({ databaseUrl, redisUrl, runPrefix, templateDatabase });
    throw new Error(
      `Falha ao aplicar as migrations de ${MIGRATIONS_FOLDER} no banco de teste. ` +
        'Corrija a migration (ou rode "npm run db:generate" de novo) e repita os testes.',
      { cause: error },
    );
  }
  return { databaseUrl, redisUrl, runPrefix, templateDatabase };
}

/** Apaga o modelo, os clones e as chaves de Redis desta execução. */
export async function teardownTestDatabases(info: TestServicesInfo): Promise<void> {
  await withAdminClient(info.databaseUrl, async (client) => {
    const { rows } = await client.query<{ datname: string }>(
      'select datname from pg_database where starts_with(datname, $1)',
      [`${info.runPrefix}_`],
    );
    for (const { datname } of rows) {
      await dropDatabase(client, datname);
    }
  });
  const redis = adminRedis(info.redisUrl);
  try {
    await redis.connect();
    await deleteRedisKeys(redis, `${info.runPrefix}_*`);
  } finally {
    redis.disconnect();
  }
}

// ---------------------------------------------------------------------------
// Processo de teste

export interface WorkerDatabase {
  info: TestServicesInfo;
  databaseName: string;
  databaseUrl: string;
  redisPrefix: string;
}

let current: WorkerDatabase | undefined;

/**
 * Aponta DATABASE_URL, REDIS_URL e REDIS_PREFIX deste processo para o seu
 * banco/prefixo exclusivos. Síncrono: roda antes de qualquer módulo ler o env.
 */
export function prepareWorkerEnv(info: TestServicesInfo): WorkerDatabase {
  const poolId = process.env.VITEST_POOL_ID ?? process.env.VITEST_WORKER_ID ?? '0';
  const databaseName = `${info.runPrefix}_w${poolId}_${process.pid}`;
  const databaseUrl = withDatabase(info.databaseUrl, databaseName);
  process.env.DATABASE_URL = databaseUrl;
  process.env.REDIS_URL = info.redisUrl;
  process.env.REDIS_PREFIX = databaseName;
  resetEnvCache();
  current = { info, databaseName, databaseUrl, redisPrefix: databaseName };
  return current;
}

/** Clona o banco-modelo para este processo. */
export async function createWorkerDatabase(
  worker: WorkerDatabase = requireWorker(),
): Promise<void> {
  await withAdminClient(worker.info.databaseUrl, async (client) => {
    await dropDatabase(client, worker.databaseName);
    await client.query(
      `CREATE DATABASE ${quoteIdent(worker.databaseName)} TEMPLATE ${quoteIdent(worker.info.templateDatabase)}`,
    );
  });
}

/** Fecha conexões da aplicação, apaga o banco e as chaves deste processo. */
export async function dropWorkerDatabase(worker: WorkerDatabase = requireWorker()): Promise<void> {
  await closeQueues();
  await closeDb();
  await withAdminClient(worker.info.databaseUrl, (client) =>
    dropDatabase(client, worker.databaseName),
  );
  const redis = adminRedis(worker.info.redisUrl);
  try {
    await redis.connect();
    await deleteRedisKeys(redis, `${worker.redisPrefix}:*`);
  } finally {
    redis.disconnect();
  }
}

function requireWorker(): WorkerDatabase {
  if (current === undefined) {
    throw new Error(
      'Banco de teste não preparado: este helper só funciona no projeto "integration" do Vitest.',
    );
  }
  return current;
}

/** Nome do banco exclusivo deste processo de teste. */
export function testDatabaseName(): string {
  return requireWorker().databaseName;
}

/** Tabelas do schema public (a de controle das migrations fica no schema "drizzle"). */
export async function listTables(): Promise<string[]> {
  const { rows } = await getPool().query<{ tablename: string }>(
    "select tablename from pg_tables where schemaname = 'public' and tablename <> $1 order by tablename",
    [MIGRATIONS_TABLE],
  );
  return rows.map((row) => row.tablename);
}

/** Esvazia todas as tabelas (exceto a de migrations) e reinicia as sequências. */
export async function resetDb(): Promise<void> {
  const tables = await listTables();
  if (tables.length === 0) {
    return;
  }
  const list = tables.map((table) => `public.${quoteIdent(table)}`).join(', ');
  await getPool().query(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

/** Apaga as chaves de Redis deste processo (filas, rate limit). Fecha as filas antes. */
/**
 * Tudo o que está no Redis do teste (chaves e valores do `REDIS_PREFIX`, de qualquer tipo:
 * texto, hash, lista, conjunto, conjunto ordenado e stream), num texto só, para conferir que
 * um segredo nunca foi parar lá (payload de job, pedido do OAuth, aviso de retorno).
 */
export async function dumpRedis(): Promise<string> {
  const { REDIS_URL, REDIS_PREFIX } = getEnv();
  const redis = adminRedis(REDIS_URL);
  const parts: string[] = [];
  try {
    await redis.connect();
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `${REDIS_PREFIX}:*`, 'COUNT', 500);
      cursor = next;
      for (const key of keys) {
        const type = await redis.type(key);
        const value =
          type === 'string'
            ? await redis.get(key)
            : type === 'hash'
              ? await redis.hgetall(key)
              : type === 'list'
                ? await redis.lrange(key, 0, -1)
                : type === 'set'
                  ? await redis.smembers(key)
                  : type === 'zset'
                    ? await redis.zrange(key, 0, -1)
                    : type === 'stream'
                      ? await redis.xrange(key, '-', '+')
                      : null;
        parts.push(`${key}=${JSON.stringify(value)}`);
      }
    } while (cursor !== '0');
  } finally {
    redis.disconnect();
  }
  return parts.join('\n');
}

export async function resetRedis(): Promise<void> {
  await closeQueues();
  const { REDIS_URL, REDIS_PREFIX } = getEnv();
  const redis = adminRedis(REDIS_URL);
  try {
    await redis.connect();
    await deleteRedisKeys(redis, `${REDIS_PREFIX}:*`);
  } finally {
    redis.disconnect();
  }
}
