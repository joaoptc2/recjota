import pg from 'pg';
import { hasMigrations, MIGRATIONS_FOLDER, runMigrations } from '@/server/db/migrate';
import { getEnv } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';

/**
 * Aplica as migrations pendentes em DATABASE_URL.
 *   npm run db:migrate                 (desenvolvimento)
 *   node dist/migrate.js --wait        (container: espera o banco e aplica)
 *   node dist/migrate.js --wait-only   (container do worker: só espera o banco)
 */

const WAIT_TIMEOUT_MS = Number(process.env.DATABASE_WAIT_TIMEOUT_MS ?? 120_000);
const RETRY_DELAY_MS = 2_000;
const RETRIABLE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  '57P03', // cannot_connect_now: o Postgres ainda está iniciando
  '3D000', // o banco ainda não foi criado pelo init do container
]);
const log = logger.child({ component: 'migrate' });

function errorCode(error: unknown): string | undefined {
  return (error as { code?: string } | undefined)?.code;
}

/** Espera o Postgres aceitar conexões (até DATABASE_WAIT_TIMEOUT_MS). */
async function waitForDatabase(databaseUrl: string): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  for (;;) {
    const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 });
    try {
      await client.connect();
      await client.query('select 1');
      return;
    } catch (error) {
      const code = errorCode(error);
      const retriable =
        code === undefined ? /timeout|terminated/i.test(String(error)) : RETRIABLE_CODES.has(code);
      if (!retriable || Date.now() > deadline) {
        throw error;
      }
      log.warn({ code }, 'Banco ainda não aceita conexões; tentando de novo em 2 s');
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    } finally {
      await client.end().catch(() => undefined);
    }
  }
}

async function main(): Promise<void> {
  const waitOnly = process.argv.includes('--wait-only');
  const wait = waitOnly || process.argv.includes('--wait');
  const { DATABASE_URL } = getEnv();

  if (wait) {
    await waitForDatabase(DATABASE_URL);
    log.info('Banco disponível');
  }
  if (waitOnly) {
    return;
  }
  if (!hasMigrations()) {
    log.info({ folder: MIGRATIONS_FOLDER }, 'Nenhuma migration gerada ainda; nada a aplicar');
    return;
  }
  await runMigrations(DATABASE_URL);
  log.info({ folder: MIGRATIONS_FOLDER }, 'Migrations aplicadas');
}

main().catch((error: unknown) => {
  log.fatal(
    { err: error },
    'Falha ao preparar o banco. Confira DATABASE_URL, se o Postgres está no ar e a última migration; depois reinicie.',
  );
  process.exit(1);
});
