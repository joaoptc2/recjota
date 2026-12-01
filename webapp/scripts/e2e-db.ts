import { Redis } from 'ioredis';
import pg from 'pg';
import { closeDb } from '@/server/db/client';
import { runMigrations } from '@/server/db/migrate';
import { seedDemo } from '@/server/db/seed';
import { getEnv } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';

/**
 * Prepara o banco dos testes e2e (chamado pelo webServer do
 * playwright.config.ts antes do `next start`): recria do zero o banco de
 * DATABASE_URL (que precisa terminar em "_e2e", para nunca apagar outro),
 * aplica as migrations, roda o seed de demonstração e limpa as chaves do
 * Redis com o REDIS_PREFIX (limites de tentativas de execuções anteriores).
 */
const log = logger.child({ component: 'e2e-db' });

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

async function recreateDatabase(databaseUrl: string): Promise<void> {
  const url = new URL(databaseUrl);
  const name = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (!name.endsWith('_e2e')) {
    throw new Error(
      `DATABASE_URL aponta para "${name}". O banco dos testes e2e precisa terminar em "_e2e" (ele é apagado a cada execução).`,
    );
  }
  url.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  try {
    await admin.query(`drop database if exists ${quoteIdent(name)} with (force)`);
    await admin.query(`create database ${quoteIdent(name)}`);
  } finally {
    await admin.end();
  }
}

async function clearRedis(redisUrl: string, prefix: string): Promise<void> {
  const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, lazyConnect: true });
  await redis.connect();
  try {
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}:*`, 'COUNT', 500);
      cursor = next;
      if (keys.length > 0) {
        await redis.del(...keys);
      }
    } while (cursor !== '0');
  } finally {
    redis.disconnect();
  }
}

async function main(): Promise<void> {
  const env = getEnv();
  await recreateDatabase(env.DATABASE_URL);
  await runMigrations(env.DATABASE_URL);
  await seedDemo();
  await clearRedis(env.REDIS_URL, env.REDIS_PREFIX);
  log.info('Banco dos testes e2e pronto (migrations + seed de demonstração).');
}

main()
  .catch((error: unknown) => {
    log.fatal(
      { err: error },
      'Falha ao preparar o banco dos testes e2e. Rode `npm run services:up` e tente de novo.',
    );
    process.exitCode = 1;
  })
  .finally(() => closeDb());
