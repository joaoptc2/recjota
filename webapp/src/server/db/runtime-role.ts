import 'server-only';
import pg from 'pg';

/**
 * Papel de runtime do banco (C16, achado C15-03 da revisão adversarial da Fase 3).
 *
 * O app conectava como o usuário da imagem oficial do Postgres (superusuário e dono das tabelas):
 * quem tivesse essa conexão (uma injeção de SQL, um processo do web comprometido) desligava os
 * gatilhos de prova com `set session_replication_role = replica` ou `alter table … disable
 * trigger` e reescrevia aceite, assinatura e trilha. Agora há dois papéis:
 *
 * - o **dono** (`MIGRATION_DATABASE_URL`, o `POSTGRES_USER` da imagem): aplica as migrations,
 *   faz o backup e a restauração;
 * - o **de runtime** (`DATABASE_URL`, `app_recjota` no compose): só SELECT, INSERT, UPDATE e
 *   DELETE nas tabelas e uso das sequências, por meio do grupo `recjota_runtime`. Não é
 *   superusuário nem dono de nada, então não altera tabela, não desliga gatilho e não troca
 *   `session_replication_role`; os gatilhos de imutabilidade (0009, 0011) valem para ele.
 *
 * `ensureRuntimeRole` roda no `migrate.js`, com a conexão do dono, depois das migrations: cria o
 * grupo e o papel de login do `DATABASE_URL` (ou acerta a senha e os atributos), e dá as
 * permissões em todas as tabelas e sequências — inclusive as recriadas por uma restauração
 * (`pg_dump --no-privileges`), por isso a cada subida e não só numa migration. Idempotente.
 */

/** Grupo que carrega as permissões de DML (o papel de login herda dele). */
export const RUNTIME_GROUP_ROLE = 'recjota_runtime';

export type RuntimeRoleOutcome =
  | { separated: true; role: string; created: boolean }
  | { separated: false; reason: 'same_role' };

export class RuntimeRoleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RuntimeRoleError';
  }
}

interface ConnectionUser {
  user: string;
  password: string;
}

function userOf(databaseUrl: string): ConnectionUser {
  const url = new URL(databaseUrl);
  return {
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
  };
}

/** CREATE ROLE tolerante a outra sessão criando o mesmo papel ao mesmo tempo. */
async function createRoleIfMissing(client: pg.Client, statement: string): Promise<boolean> {
  try {
    await client.query('savepoint runtime_role_create');
    await client.query(statement);
    await client.query('release savepoint runtime_role_create');
    return true;
  } catch (error) {
    const code = (error as { code?: string }).code;
    await client.query('rollback to savepoint runtime_role_create');
    if (code === '42710' || code === '23505') {
      return false;
    }
    throw error;
  }
}

/** As permissões de DML do grupo nas tabelas e sequências do banco atual. */
async function grantRuntimePrivileges(client: pg.Client): Promise<void> {
  const group = client.escapeIdentifier(RUNTIME_GROUP_ROLE);
  await client.query(`grant usage on schema public to ${group}`);
  await client.query(
    `grant select, insert, update, delete on all tables in schema public to ${group}`,
  );
  await client.query(`grant usage, select, update on all sequences in schema public to ${group}`);
  await client.query(
    `alter default privileges in schema public grant select, insert, update, delete on tables to ${group}`,
  );
  await client.query(
    `alter default privileges in schema public grant usage, select, update on sequences to ${group}`,
  );
  // O importador lê a data da última migration (drizzle.__drizzle_migrations), só leitura.
  const drizzleSchema = await client.query<{ exists: boolean }>(
    `select exists(select 1 from pg_namespace where nspname = 'drizzle') as "exists"`,
  );
  if (drizzleSchema.rows[0]?.exists === true) {
    await client.query(`grant usage on schema drizzle to ${group}`);
    await client.query(`grant select on all tables in schema drizzle to ${group}`);
  }
}

/**
 * Garante o papel de runtime do `runtimeUrl` usando a conexão do dono (`ownerUrl`). Se as duas
 * URLs usam o mesmo papel, não há separação a fazer (`separated: false`): quem chama avisa. Um
 * papel de runtime que já existe como superusuário, com CREATEROLE/CREATEDB/BYPASSRLS ou dono de
 * tabelas não é rebaixado em silêncio: o erro diz o que trocar.
 */
export async function ensureRuntimeRole(
  ownerUrl: string,
  runtimeUrl: string,
): Promise<RuntimeRoleOutcome> {
  const runtime = userOf(runtimeUrl);
  const client = new pg.Client({ connectionString: ownerUrl, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    const owner = await client.query<{ name: string }>('select current_user as name');
    if (runtime.user === '' || runtime.user === owner.rows[0]?.name) {
      return { separated: false, reason: 'same_role' };
    }
    await client.query('begin');
    // Duas subidas ao mesmo tempo (web e um migrate.js manual) não disputam as mesmas linhas.
    await client.query(`select pg_advisory_xact_lock(hashtextextended('recjota:runtime-role', 0))`);
    const group = client.escapeIdentifier(RUNTIME_GROUP_ROLE);
    await createRoleIfMissing(
      client,
      `create role ${group} nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls`,
    );
    await grantRuntimePrivileges(client);

    const login = client.escapeIdentifier(runtime.user);
    const password =
      runtime.password === '' ? '' : ` password ${client.escapeLiteral(runtime.password)}`;
    const attributes = `login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls${password}`;
    const existing = await client.query<{
      rolsuper: boolean;
      rolcreaterole: boolean;
      rolcreatedb: boolean;
      rolbypassrls: boolean;
      owns: boolean;
    }>(
      `select r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls,
              exists(select 1 from pg_class c where c.relowner = r.oid
                       and c.relnamespace = 'public'::regnamespace) as owns
         from pg_roles r where r.rolname = $1`,
      [runtime.user],
    );
    const found = existing.rows[0];
    let created = false;
    if (found === undefined) {
      created = await createRoleIfMissing(
        client,
        `create role ${login} ${attributes} in role ${group}`,
      );
    } else if (
      found.rolsuper ||
      found.rolcreaterole ||
      found.rolcreatedb ||
      found.rolbypassrls ||
      found.owns
    ) {
      throw new RuntimeRoleError(
        `O papel "${runtime.user}" do DATABASE_URL tem poderes de administração no banco (superusuário, cria papéis ou bancos, ou é dono de tabelas). O app precisa de um papel só de leitura e escrita: use outro nome no DATABASE_URL (no Docker, app_recjota) e suba de novo.`,
      );
    }
    if (!created) {
      await client.query(`alter role ${login} ${attributes}`);
      await client.query(`grant ${group} to ${login}`);
    }
    await client.query('commit');
    return { separated: true, role: runtime.user, created };
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}
