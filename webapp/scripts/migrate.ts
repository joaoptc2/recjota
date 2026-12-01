import { hasMigrations, MIGRATIONS_FOLDER, runMigrations } from '@/server/db/migrate';
import { getEnv } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';

/**
 * Aplica as migrations pendentes em DATABASE_URL.
 *   npm run db:migrate            (desenvolvimento)
 *   node dist/migrate.js --wait   (container: espera o banco aceitar conexões)
 */

const WAIT_TIMEOUT_MS = 90_000;
const log = logger.child({ component: 'migrate' });

async function main(): Promise<void> {
  const wait = process.argv.includes('--wait');
  const { DATABASE_URL } = getEnv();
  if (!hasMigrations()) {
    log.info({ folder: MIGRATIONS_FOLDER }, 'Nenhuma migration gerada ainda; nada a aplicar');
    return;
  }
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  for (;;) {
    try {
      await runMigrations(DATABASE_URL);
      log.info({ folder: MIGRATIONS_FOLDER }, 'Migrations aplicadas');
      return;
    } catch (error) {
      const code = (error as { code?: string }).code;
      const retriable = code === 'ECONNREFUSED' || code === '57P03' || code === 'ENOTFOUND';
      if (!wait || !retriable || Date.now() > deadline) {
        throw error;
      }
      log.warn({ code }, 'Banco ainda não aceita conexões; tentando de novo em 2 s');
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

main().catch((error: unknown) => {
  log.fatal(
    { err: error },
    'Falha ao aplicar as migrations. Confira DATABASE_URL e se o Postgres está no ar.',
  );
  process.exit(1);
});
