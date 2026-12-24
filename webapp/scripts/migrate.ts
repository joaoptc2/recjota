import pg from 'pg';
import { type MigrateStage, migrateFailureMessage } from '@/server/db/access-errors';
import { hasMigrations, MIGRATIONS_FOLDER, runMigrations } from '@/server/db/migrate';
import { ensureRuntimeRole, RuntimeRoleError, userOf } from '@/server/db/runtime-role';
import { EnvValidationError, getEnv, productionWarnings } from '@/server/lib/env';
import { logger } from '@/server/lib/logger';
import { firstAccessUrl } from '@/server/modules/users/first-access-key';
import { pushConfigWarning } from '@/server/push/config';

/**
 * Aplica as migrations pendentes (com MIGRATION_DATABASE_URL, o dono das tabelas; sem ela, com
 * DATABASE_URL).
 *   npm run db:migrate                 (desenvolvimento)
 *   node dist/migrate.js --wait        (serviço migrate do compose: espera o banco e aplica)
 *   node dist/migrate.js --wait-only   (entrypoint do web e do worker: espera o banco com o papel
 *                                       do app e confere que ele lê as tabelas)
 *
 * Com MIGRATION_DATABASE_URL (o compose sempre define), depois das migrations garante o papel do
 * DATABASE_URL só com leitura e escrita (`ensureRuntimeRole`, C16): o app não conecta como
 * superusuário nem como dono das tabelas, então não desliga os gatilhos de prova do comercial.
 *
 * Depois de aplicar, com a tabela `users` vazia, imprime no stdout o link do
 * primeiro acesso com a chave de instalação (`docker compose logs migrate`).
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
/**
 * No `--wait-only` (o web e o worker, com o papel do app), o banco que recusa o papel (`28000`,
 * `28P01`) também é esperado até o prazo: quem cria o papel e acerta a senha é o serviço `migrate`,
 * que pode ainda estar rodando (achado UPG-03).
 */
const ROLE_PENDING_CODES = new Set(['28000', '28P01']);
const log = logger.child({ component: 'migrate' });

function errorCode(error: unknown): string | undefined {
  return (error as { code?: string } | undefined)?.code;
}

/**
 * Espera o Postgres aceitar conexões (até DATABASE_WAIT_TIMEOUT_MS). Com `appRole`, também espera o
 * papel ser criado (`ROLE_PENDING_CODES`) e confere que ele lê as tabelas: sem as permissões
 * (backup restaurado sem o `migrate`) o web e o worker não sobem com "erro inesperado" depois.
 */
async function waitForDatabase(databaseUrl: string, appRole: boolean): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  for (;;) {
    const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 });
    try {
      await client.connect();
      await client.query('select 1');
      if (appRole) {
        // 42P01 sem as tabelas (migrations não rodaram), 42501 sem as permissões: não esperam.
        await client.query('select 1 from users limit 1');
      }
      return;
    } catch (error) {
      const code = errorCode(error);
      const rolePending = appRole && code !== undefined && ROLE_PENDING_CODES.has(code);
      const retriable =
        code === undefined
          ? /timeout|terminated/i.test(String(error))
          : RETRIABLE_CODES.has(code) || rolePending;
      if (!retriable || Date.now() > deadline) {
        throw error;
      }
      log.warn(
        { code },
        rolePending
          ? 'O banco ainda recusa o papel do app (quem cria é o serviço migrate); tentando de novo em 2 s'
          : 'Banco ainda não aceita conexões; tentando de novo em 2 s',
      );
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

let stage: MigrateStage = 'wait-app';
let hasOwnerUrl = false;

async function main(): Promise<void> {
  const waitOnly = process.argv.includes('--wait-only');
  const wait = waitOnly || process.argv.includes('--wait');
  const env = getEnv();
  const { DATABASE_URL } = env;
  const migrationUrl = env.MIGRATION_DATABASE_URL ?? DATABASE_URL;
  hasOwnerUrl = env.MIGRATION_DATABASE_URL !== undefined;
  // A URL que não se lê (senha com / # ? % solto) já parou no getEnv() acima, antes de tocar no
  // banco, com EnvValidationError sem o valor (`connectionUrlProblem`, achado SEC-01; teste
  // "migrate.js com a APP_DB_PASSWORD que quebra a URL" em tests/integration/cli/bundle.test.ts).
  // A segunda conferência que ficava aqui (userOf das duas URLs) nunca disparava: foi tirada
  // (IND-03).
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
    // Na primeira subida o papel do DATABASE_URL ainda não existe: o migrate espera pelo dono; o
    // web e o worker (--wait-only), pelo papel do app.
    stage = waitOnly ? 'wait-app' : 'wait-owner';
    await waitForDatabase(waitOnly ? DATABASE_URL : migrationUrl, waitOnly);
    log.info('Banco disponível');
  }
  if (waitOnly) {
    return;
  }
  if (!hasMigrations()) {
    log.info({ folder: MIGRATIONS_FOLDER }, 'Nenhuma migration gerada ainda; nada a aplicar');
    return;
  }
  stage = 'migrations';
  await runMigrations(migrationUrl);
  log.info({ folder: MIGRATIONS_FOLDER }, 'Migrations aplicadas');
  if (hasOwnerUrl) {
    stage = 'runtime-role';
    const runtime = await ensureRuntimeRole(migrationUrl, DATABASE_URL);
    if (runtime.separated) {
      log.info(
        { papel: runtime.role, criado: runtime.created },
        'Papel do app no banco conferido (só leitura e escrita)',
      );
    }
  }
  const runtimeIsOwner =
    !hasOwnerUrl ||
    userOf(migrationUrl, 'MIGRATION_DATABASE_URL').user === userOf(DATABASE_URL).user;
  if (env.NODE_ENV === 'production' && runtimeIsOwner) {
    log.warn(
      'O app conecta ao banco com o mesmo papel das migrations (dono das tabelas): quem tiver essa conexão consegue desligar as proteções dos comprovantes. Defina APP_DB_PASSWORD no .env e suba com o docker-compose.yml do projeto (DEPLOY.md, seção 4).',
    );
  }
  await printFirstAccessLink(DATABASE_URL);
}

/**
 * A linha `fatal` do `.env` inválido: as variáveis e o que corrigir, numa linha só (a última de
 * `docker compose logs migrate`, e também de `logs web` e `logs worker`, que rodam o `--wait-only`
 * no entrypoint), sem a frase do banco — o problema não está no Postgres. Só nomes,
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
  if (error instanceof RuntimeRoleError) {
    // A mensagem já diz o que trocar e não leva valor nenhum.
    log.fatal({ codigo: 'runtime_role' }, error.message);
    process.exit(1);
  }
  log.fatal({ err: error, passo: stage }, migrateFailureMessage(stage, error, hasOwnerUrl));
  process.exit(1);
});
