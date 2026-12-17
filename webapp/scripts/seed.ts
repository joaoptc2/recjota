import { closeDb } from '@/server/db/client';
import { DEMO_PASSWORD, seedDemo } from '@/server/db/seed';
import { getEnv } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';

/**
 * Dados de demonstração (npm run db:seed): agência demo com Acme Café e
 * Bonsai Studio e 5 usuários (ver src/server/db/seed.ts). Idempotente.
 * Em produção só roda com --force, para ninguém povoar o banco real sem querer.
 */
const log = logger.child({ component: 'seed' });

async function main(): Promise<void> {
  if (getEnv().NODE_ENV === 'production' && !process.argv.includes('--force')) {
    log.error(
      'O seed de demonstração não roda em produção sem confirmação. ' +
        'Se quer mesmo criar os dados de exemplo neste banco, rode de novo com --force.',
    );
    process.exitCode = 1;
    return;
  }
  const summary = await seedDemo();
  log.info(
    summary,
    `Dados de demonstração prontos. Entre com owner@agencia.test e a senha "${DEMO_PASSWORD}".`,
  );
}

main()
  .catch((error: unknown) => {
    log.fatal(
      { err: error },
      'Falha ao criar os dados de demonstração. Confira se as migrations foram aplicadas (npm run db:migrate) e rode de novo.',
    );
    process.exitCode = 1;
  })
  .finally(() => closeDb());
