import pg from 'pg';
import { hasMigrations, MIGRATIONS_FOLDER, runMigrations } from '@/server/db/migrate';
import { EnvValidationError, getEnv, productionWarnings } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';
import { firstAccessUrl } from '@/server/modules/users/first-access-key';
import { pushConfigWarning } from '@/server/push/config';

/**
 * Aplica as migrations pendentes em DATABASE_URL.
 *   npm run db:migrate                 (desenvolvimento)
 *   node dist/migrate.js --wait        (container: espera o banco e aplica)
 *   node dist/migrate.js --wait-only   (container do worker: só espera o banco)
 *
 * Depois de aplicar, com a tabela `users` vazia, imprime no stdout o link do
 * primeiro acesso com a chave de instalação (`docker compose logs web`).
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

/**
 * Com a tabela `users` vazia, imprime o link de primeiro acesso. Vai como
 * texto simples no stdout (não pelo logger, cujo `redact` cortaria a chave).
 */
async function printFirstAccessLink(databaseUrl: string): Promise<void> {
  const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 });
  try {
    await client.connect();
    const result = await client.query<{ exists: boolean }>(
      'select exists(select 1 from users) as "exists"',
    );
    if (result.rows[0]?.exists === false) {
      console.log(`Primeiro acesso: ${firstAccessUrl()}`);
      console.log(
        'Abra o link acima para criar o proprietário da agência (só funciona enquanto não existe nenhum usuário).',
      );
    }
  } catch (error) {
    log.warn(
      { err: error },
      'Não foi possível conferir a tabela de usuários para o primeiro acesso',
    );
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const waitOnly = process.argv.includes('--wait-only');
  const wait = waitOnly || process.argv.includes('--wait');
  const env = getEnv();
  const { DATABASE_URL } = env;
  if (!waitOnly) {
    for (const warning of productionWarnings(env)) {
      log.warn(warning);
    }
    // Web Push sem chaves VAPID não impede a subida: só avisa (o botão diz que não está disponível).
    const pushWarning = pushConfigWarning(env);
    if (pushWarning !== null) {
      log.warn(pushWarning);
    }
  }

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
  await printFirstAccessLink(DATABASE_URL);
}

/**
 * A linha `fatal` do `.env` inválido: as variáveis e o que corrigir, numa linha só (a última de
 * `docker compose logs web`), sem a frase do banco — o problema não está no Postgres. Só nomes,
 * mensagens e dicas do esquema (nunca o valor de uma variável).
 */
function envFailureMessage(error: EnvValidationError): string {
  const details = error.issues
    .map(
      (issue) =>
        `${issue.variable}: ${issue.message}.${issue.hint ? ` Como corrigir: ${issue.hint}.` : ''}`,
    )
    .join(' ');
  return `Configuração de ambiente inválida (.env): ${details} Corrija o .env e suba de novo (docker compose up -d); nada foi aplicado no banco.`;
}

main().catch((error: unknown) => {
  if (error instanceof EnvValidationError) {
    log.fatal({ variaveis: error.issues.map((issue) => issue.variable) }, envFailureMessage(error));
    process.exit(1);
  }
  log.fatal(
    { err: error },
    'Falha ao preparar o banco. Confira DATABASE_URL, se o Postgres está no ar e a última migration; depois reinicie.',
  );
  process.exit(1);
});
