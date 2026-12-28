import 'server-only';

/**
 * Falhas de acesso do papel ao banco, com o que fazer no Docker (achados UPG-02, UPG-03 e AUD-06 da
 * revisão do papel de runtime). Sem o valor de nada: só o código do Postgres.
 *
 * - `role`: o banco recusou o papel na conexão — `28000` (o papel não existe, com `pg_hba` em
 *   `trust`) ou `28P01` (senha errada; com `scram-sha-256`, o padrão da imagem oficial, o papel que
 *   não existe também responde assim). Num Postgres novo o `app_recjota` só passa a existir depois
 *   do serviço `migrate`.
 * - `permission`: `42501`, o papel conecta mas não tem a permissão — o caso comum é logo depois de
 *   restaurar um backup (`pg_dump --no-privileges`), antes do `migrate` devolver os GRANTs. Quando
 *   as permissões do papel estão em dia (`runtimeGrantsInPlace`, src/server/db/runtime-role.ts), o
 *   42501 é outra coisa: o código pediu ao banco algo que o papel do app não pode fazer de propósito
 *   (UPDATE/DELETE numa tabela só de inclusão, achado VER-01). Aí rodar o migrate não resolve, e a
 *   mensagem manda abrir um chamado com o comando que falhou (`appOperationRefusedMessage`).
 */

export type DatabaseAccessProblem = 'role' | 'permission';

const ROLE_CODES = new Set(['28000', '28P01']);
const PERMISSION_CODES = new Set(['42501']);

/** O código do Postgres no erro ou nas causas (o Drizzle embrulha o do `pg`). */
export function databaseErrorCode(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current instanceof Error; depth += 1) {
    const { code } = current as { code?: unknown };
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) {
      return code;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

export function databaseAccessProblem(error: unknown): DatabaseAccessProblem | null {
  const code = databaseErrorCode(error);
  if (code === null) {
    return null;
  }
  if (ROLE_CODES.has(code)) {
    return 'role';
  }
  return PERMISSION_CODES.has(code) ? 'permission' : null;
}

/** O comando que aplica as migrations e acerta o papel do app no Docker (o serviço `migrate`). */
export const MIGRATE_COMMAND = 'docker compose run --rm --no-deps migrate';

export const DATABASE_ACCESS_TEXT = Object.freeze({
  appRole: `O banco recusou o papel do app (no Docker, app_recjota): ele ainda não foi criado ou a senha não é a APP_DB_PASSWORD do .env. Rode ${MIGRATE_COMMAND} (cria o papel e acerta a senha com o dono das tabelas) e tente de novo.`,
  appPermission: `O papel do app no banco está sem permissão nas tabelas (comum logo depois de restaurar um backup, que não leva as permissões). Rode ${MIGRATE_COMMAND} (devolve as permissões) e tente de novo.`,
  appTablesMissing: `O banco não tem as tabelas do webapp: as migrations não rodaram. Rode ${MIGRATE_COMMAND} e tente de novo.`,
  ownerRole:
    'O banco recusou o dono das tabelas (MIGRATION_DATABASE_URL; no Docker, POSTGRES_USER e POSTGRES_PASSWORD do .env): a senha não confere com a do volume do Postgres. A POSTGRES_PASSWORD só vale na criação do volume: volte no .env a senha com que o banco foi criado e suba de novo (docker compose up -d).',
  migrateWithoutOwner: `As migrations precisam do dono das tabelas, e este processo só tem o papel do app (sem MIGRATION_DATABASE_URL). No Docker, rode ${MIGRATE_COMMAND}.`,
} as const);

/**
 * O banco recusou (42501) uma operação do papel do app que já tem as permissões em dia: erro do
 * sistema (o código pediu algo que o papel não pode fazer de propósito), não da instalação.
 */
export function appOperationRefusedMessage(command: string): string {
  return `O banco recusou uma operação que o app não tem permissão para fazer, e as permissões do papel do app estão em dia: é um erro do sistema, não da instalação, e a operação não foi concluída. Rodar o ${MIGRATE_COMMAND} de novo não resolve. Abra um chamado com o suporte informando o comando que falhou (${command}) e a hora; o log do container tem os detalhes, sem dados sensíveis.`;
}

/**
 * A mensagem para o papel do app (DATABASE_URL), ou `null` se o erro não é de acesso. Com 42501 e
 * `grantsInPlace` (o papel tem as permissões que o migrate dá), não manda rodar o migrate: diz que
 * é erro do sistema e pede o chamado com o `command` que falhou.
 */
export function appAccessMessage(
  error: unknown,
  options: { grantsInPlace?: boolean | null; command?: string } = {},
): string | null {
  const problem = databaseAccessProblem(error);
  if (problem === 'role') {
    return DATABASE_ACCESS_TEXT.appRole;
  }
  if (problem !== 'permission') {
    return null;
  }
  return options.grantsInPlace === true
    ? appOperationRefusedMessage(options.command ?? 'o comando que você rodou')
    : DATABASE_ACCESS_TEXT.appPermission;
}

/** Em que passo o migrate.js estava: diz qual conexão falhou e o que fazer. */
export type MigrateStage = 'wait-app' | 'wait-owner' | 'migrations' | 'runtime-role';

/**
 * A linha `fatal` de uma falha do banco, pelo passo e pelo código do Postgres (sem valor nenhum).
 * O papel do app recusado ou sem permissão manda rodar o serviço `migrate`; o dono recusado manda
 * conferir a POSTGRES_PASSWORD; as migrations com o papel do app (sem MIGRATION_DATABASE_URL)
 * mandam rodar pelo serviço `migrate`.
 */
export function migrateFailureMessage(
  stage: MigrateStage,
  error: unknown,
  hasOwnerUrl: boolean,
): string {
  const problem = databaseAccessProblem(error);
  const code = databaseErrorCode(error);
  if (stage === 'wait-app') {
    if (problem === 'role') {
      return DATABASE_ACCESS_TEXT.appRole;
    }
    if (problem === 'permission') {
      return DATABASE_ACCESS_TEXT.appPermission;
    }
    if (code === '42P01') {
      return DATABASE_ACCESS_TEXT.appTablesMissing;
    }
  }
  if (stage === 'wait-owner' || stage === 'migrations' || stage === 'runtime-role') {
    if (problem === 'role') {
      return hasOwnerUrl ? DATABASE_ACCESS_TEXT.ownerRole : DATABASE_ACCESS_TEXT.appRole;
    }
    if (problem === 'permission' && !hasOwnerUrl) {
      return DATABASE_ACCESS_TEXT.migrateWithoutOwner;
    }
  }
  return 'Falha ao preparar o banco. Confira se o Postgres está no ar (docker compose ps postgres), a conexão (no Docker, POSTGRES_PASSWORD e APP_DB_PASSWORD do .env) e a última migration; depois suba de novo (docker compose up -d).';
}
