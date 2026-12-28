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
 * `ensureRuntimeRole` roda no `migrate.js` (no Docker, o serviço `migrate`), com a conexão do dono,
 * depois das migrations: cria o grupo e o papel de login do `DATABASE_URL` (ou acerta a senha e os
 * atributos), e dá as permissões em todas as tabelas e sequências — inclusive as recriadas por uma
 * restauração (`pg_dump --no-privileges`), por isso a cada subida e não só numa migration.
 * Idempotente. O web e o worker não recebem a conexão do dono (só o serviço `migrate`): um
 * processo do web comprometido fica com o papel de runtime.
 *
 * Revisão do papel (achado AUD-01): as guardas de DELETE da 0009/0011 deixam passar a cascata
 * (`pg_trigger_depth() > 1`). Com TEMP no banco (concedido a PUBLIC por padrão), o papel de
 * runtime criava uma função e um gatilho numa tabela temporária e apagava aceite e trilha "de
 * dentro de um gatilho". Por isso, aqui: (1) TEMP sai de PUBLIC neste banco (o app não usa tabela
 * temporária) e (2) as tabelas só de inclusão ficam sem UPDATE/DELETE para o grupo
 * (`APPEND_ONLY_TABLES`) — a cascata da exclusão LGPD continua, porque as ações das chaves
 * estrangeiras rodam como o dono da tabela. Os dois REVOKEs ficam aqui, e não numa migration,
 * porque o GRANT em bloco de cada subida os desfaria.
 */

/** Grupo que carrega as permissões de DML (o papel de login herda dele). */
export const RUNTIME_GROUP_ROLE = 'recjota_runtime';

/**
 * Tabelas de prova só de inclusão e o que o papel de runtime não faz nelas (achado AUD-01). A
 * trilha comercial e o histórico do financeiro nunca mudam nem saem pelo app; o aceite e o
 * recebimento mudam (o comprovante em PDF do aceite, o estorno do recebimento), mas nunca saem. O
 * que o banco faz sozinho (ON DELETE CASCADE / SET NULL) roda como o dono e continua.
 */
export const APPEND_ONLY_TABLES: ReadonlyArray<{
  table: string;
  revoke: 'update, delete' | 'delete';
}> = [
  { table: 'commercial_events', revoke: 'update, delete' },
  { table: 'finance_events', revoke: 'update, delete' },
  { table: 'quote_acceptances', revoke: 'delete' },
  { table: 'finance_payments', revoke: 'delete' },
  // Fase 5 (ESPEC-FASE-5, B.2; trilha F0): a conferência CFM confirmada é prova (o rascunho muda
  // por UPDATE; a confirmada congela pelo gatilho `post_compliance_checks_frozen`) e o registro da
  // retirada de um post publicado nunca muda. Sem UPDATE, o papel de runtime também não trava
  // `image_consent_post_takedowns` com FOR UPDATE/SHARE: nenhuma lista de travas a inclui.
  { table: 'post_compliance_checks', revoke: 'delete' },
  { table: 'image_consent_post_takedowns', revoke: 'update, delete' },
];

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

/**
 * Usuário e senha do `DATABASE_URL`. A URL inválida (senha com `/`, `#`, `?` ou `%` solto, que o
 * compose põe crua na URL) vira `RuntimeRoleError` sem o valor: o erro do Node leva a URL inteira
 * (com a senha) no campo `input` (achado SEC-01).
 */
export function userOf(databaseUrl: string, variable = 'DATABASE_URL'): ConnectionUser {
  try {
    const url = new URL(databaseUrl);
    return {
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
    };
  } catch {
    throw new RuntimeRoleError(
      `${variable} não é uma URL de conexão válida: a senha (no Docker, APP_DB_PASSWORD ou POSTGRES_PASSWORD) tem caractere que quebra a URL (/ # ? % @ : ou espaço). Gere outra só com letras e números (openssl rand -hex 24), troque no .env e suba de novo (docker compose up -d).`,
    );
  }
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
 * O que o papel de runtime não pode ter (achado AUD-01), depois do GRANT em bloco: UPDATE/DELETE nas
 * tabelas só de inclusão (do grupo e, se alguém deu direto, do login), TEMP no banco (de PUBLIC,
 * de onde vem por padrão) e CREATE no esquema public (o padrão do Postgres 15+, reforçado para um
 * banco criado antes dele).
 */
async function revokeRuntimeEscapes(client: pg.Client, roles: string[]): Promise<void> {
  const targets = roles.map((role) => client.escapeIdentifier(role)).join(', ');
  for (const { table, revoke } of APPEND_ONLY_TABLES) {
    const exists = await client.query<{ exists: boolean }>(
      `select to_regclass($1) is not null as "exists"`,
      [`public.${table}`],
    );
    if (exists.rows[0]?.exists === true) {
      await client.query(`revoke ${revoke} on ${client.escapeIdentifier(table)} from ${targets}`);
    }
  }
  const database = await client.query<{ name: string }>('select current_database() as name');
  const name = client.escapeIdentifier(database.rows[0]?.name ?? '');
  await client.query(`revoke temporary on database ${name} from public, ${targets}`);
  await client.query(`revoke create on schema public from public, ${targets}`);
}

/**
 * Poderes que o papel de runtime teria por fora dos próprios atributos (achado V11-03 da revisão do
 * papel), conferidos no fim, já com o grupo dado (a herança pelo grupo também conta). Os quatro vêm
 * de um GRANT (ou ALTER) manual do administrador e os quatro contornam os gatilhos de prova:
 *
 * - **membro do papel dono de alguma tabela do public** (`pg_has_role(…, 'MEMBER')`: com herança,
 *   ou só com SET ROLE): o membro altera a tabela como o dono, desliga gatilho (`alter table … disable
 *   trigger`) e reescreve a prova. A guarda de `owns` acima só olha o próprio papel;
 * - **CREATE no banco**: cria um esquema e, nele, função e gatilho numa tabela própria; o DELETE de
 *   dentro de um gatilho passa pela exceção de cascata (`pg_trigger_depth() > 1`), o mesmo vetor do
 *   AUD-01 com TEMP;
 * - **dono do banco** (ou membro do dono): tem CREATE por padrão e, mesmo que o tenha tirado de si,
 *   pode dá-lo de volta a qualquer momento (`GRANT CREATE ON DATABASE`);
 * - **CREATE num esquema que já existe** (achado VV11-03 da revisão do papel), por GRANT ou por ser
 *   dono do esquema ou membro do dono (com herança ou só com SET ROLE): o mesmo desvio do CREATE no
 *   banco, sem precisar criar o esquema (a sonda usou o `drizzle`, do dono das migrations). Conta
 *   todo esquema menos os temporários e os de TOAST (`pg_temp_*`, `pg_toast*`, cobertos pelo TEMP).
 *   O CREATE no public sai antes, em `revokeRuntimeEscapes`; se continuar (um REVOKE que não tirou
 *   nada, ou um grupo que o dá), a recusa pega aqui.
 *
 * Recusa com `RuntimeRoleError` e a transação desfaz tudo (o papel fica como estava), como os
 * atributos de administração. O CREATE no banco não é tirado em silêncio, ao contrário do TEMP: o
 * TEMP vem de PUBLIC por padrão em todo banco (ninguém o deu ao app de propósito), o CREATE não —
 * alguém o deu, e o REVOKE em PUBLIC tiraria também o CREATE de um dono das migrations que só o tem
 * por PUBLIC (o migrator do Drizzle cria o esquema `drizzle`). O CREATE em esquema segue a mesma
 * regra, em vez de um REVOKE no `drizzle`: o PUBLIC não tem CREATE nele (o esquema é do dono das
 * migrations, que o cria e continua com tudo por ser o dono), então só sobraria tirar um GRANT dado
 * de propósito ao app, e só naquele esquema — a recusa vale para qualquer esquema e não mexe no
 * que é do dono. O erro diz o que trocar.
 *
 * Alcance: `has_*_privilege` conta só privilégio direto ou herdado, a pertença só com SET ROLE
 * conta apenas para os donos, e os atributos de administração são olhados só no próprio login.
 * Não são recusados: a pertença (com ou sem herança: o atributo nunca é herdado e só vale depois
 * do `set role`) a outro papel superusuário ou com outro atributo de administração, a pertença só
 * com SET ROLE a papel com TEMP ou CREATE, o TRUNCATE e o TRIGGER dados por GRANT e a pertença a
 * `pg_execute_server_program`; todos exigem GRANT manual do administrador (PENDENCIAS, VVV-02).
 */
async function refuseInheritedPowers(client: pg.Client, user: string): Promise<void> {
  const found = await client.query<{
    owners: string[] | null;
    createDb: boolean;
    ownsDb: boolean;
    createSchemas: string[] | null;
  }>(
    `select (select array_agg(distinct pg_get_userbyid(c.relowner)::text order by pg_get_userbyid(c.relowner)::text)
               from pg_class c
              where c.relnamespace = 'public'::regnamespace
                and pg_has_role($1::name, c.relowner, 'MEMBER')) as owners,
            has_database_privilege($1::name, current_database(), 'CREATE') as "createDb",
            exists(select 1 from pg_database d
                    where d.datname = current_database()
                      and pg_has_role($1::name, d.datdba, 'MEMBER')) as "ownsDb",
            (select array_agg(n.nspname::text order by n.nspname::text)
               from pg_namespace n
              where n.nspname !~ '^pg_(temp|toast)'
                and (has_schema_privilege($1::name, n.oid, 'CREATE')
                     or pg_has_role($1::name, n.nspowner, 'MEMBER'))) as "createSchemas"`,
    [user],
  );
  const row = found.rows[0];
  const owners = row?.owners ?? [];
  const createSchemas = row?.createSchemas ?? [];
  if (owners.length > 0) {
    throw new RuntimeRoleError(
      `O papel "${user}" do DATABASE_URL pertence ao papel dono das tabelas do banco (${owners.map((name) => `"${name}"`).join(', ')}) e, com isso, altera tabela e desliga os gatilhos de prova como o dono. O app precisa de um papel só de leitura e escrita: tire essa ligação (REVOKE do papel dono para "${user}", como o dono) ou use outro nome no DATABASE_URL (no Docker, app_recjota) e suba de novo.`,
    );
  }
  if (row?.ownsDb === true) {
    throw new RuntimeRoleError(
      `O papel "${user}" do DATABASE_URL é o dono do banco (ou pertence ao papel dono) e pode se dar de volta a permissão de criar esquemas, função e gatilho que contornam as guardas de prova. Use no DATABASE_URL um papel que não é dono do banco (no Docker, app_recjota; o banco fica com o POSTGRES_USER) e suba de novo.`,
    );
  }
  if (row?.createDb === true) {
    throw new RuntimeRoleError(
      `O papel "${user}" do DATABASE_URL pode criar esquemas no banco (CREATE no banco) e, com isso, função e gatilho que contornam as guardas de prova. Tire essa permissão (REVOKE CREATE ON DATABASE, do papel "${user}" e de PUBLIC, como o dono do banco) ou use outro nome no DATABASE_URL (no Docker, app_recjota) e suba de novo.`,
    );
  }
  if (createSchemas.length > 0) {
    const names = createSchemas.map((name) => `"${name}"`).join(', ');
    throw new RuntimeRoleError(
      `O papel "${user}" do DATABASE_URL pode criar objetos no esquema ${names} (CREATE no esquema, ou é dono do esquema ou pertence ao papel dono) e, com isso, função e gatilho que contornam as guardas de prova. Tire essa permissão (REVOKE CREATE ON SCHEMA, do papel "${user}" e de PUBLIC, como o dono do esquema; se o papel for o dono ou pertencer a ele, tire essa ligação) ou use outro nome no DATABASE_URL (no Docker, app_recjota) e suba de novo.`,
    );
  }
}

/**
 * O papel conectado tem as permissões de DML que o `migrate` dá (SELECT, INSERT, UPDATE e DELETE em
 * `clients`)? Serve para distinguir, num 42501, o banco restaurado antes do migrate (sem GRANT
 * nenhum: rodar o migrate resolve) de uma operação que o papel não pode fazer de propósito (as
 * permissões em dia: erro do sistema, achado VER-01). `null` quando nem a pergunta deu certo.
 */
export async function runtimeGrantsInPlace(db: {
  query: (sql: string) => Promise<{ rows: Array<Record<string, unknown>> }>;
}): Promise<boolean | null> {
  try {
    const result = await db.query(
      `select case when to_regclass('public.clients') is null then false
                   else has_table_privilege(current_user, 'public.clients', 'SELECT')
                    and has_table_privilege(current_user, 'public.clients', 'INSERT')
                    and has_table_privilege(current_user, 'public.clients', 'UPDATE')
                    and has_table_privilege(current_user, 'public.clients', 'DELETE') end as ok`,
    );
    return result.rows[0]?.ok === true;
  } catch {
    return null;
  }
}

/**
 * Garante o papel de runtime do `runtimeUrl` usando a conexão do dono (`ownerUrl`). Se as duas
 * URLs usam o mesmo papel, não há separação a fazer (`separated: false`): quem chama avisa. Um
 * papel de runtime que já existe como superusuário, com CREATEROLE/CREATEDB/BYPASSRLS/REPLICATION,
 * dono de tabelas no esquema public, membro do papel dono delas, dono do banco, com CREATE no
 * banco ou com CREATE num esquema (`refuseInheritedPowers`) não é rebaixado em silêncio: o erro diz
 * o que trocar.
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
    // Só tenta o CREATE quando o grupo não existe: o CREATE que falha por já existir, mesmo
    // capturado, grava um ERROR no log do Postgres a cada subida (achado AUD-08). O savepoint fica
    // para a corrida (outra sessão criando o grupo entre a consulta e o CREATE).
    const groupExists = await client.query<{ exists: boolean }>(
      `select exists(select 1 from pg_roles where rolname = $1) as "exists"`,
      [RUNTIME_GROUP_ROLE],
    );
    if (groupExists.rows[0]?.exists !== true) {
      await createRoleIfMissing(
        client,
        `create role ${group} nologin nosuperuser nocreatedb nocreaterole noreplication nobypassrls`,
      );
    }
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
      rolreplication: boolean;
      owns: boolean;
    }>(
      `select r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolbypassrls, r.rolreplication,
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
      found.rolreplication ||
      found.owns
    ) {
      throw new RuntimeRoleError(
        `O papel "${runtime.user}" do DATABASE_URL tem poderes de administração no banco (superusuário, cria papéis ou bancos, ignora RLS, faz replicação ou é dono de tabelas). O app precisa de um papel só de leitura e escrita: use outro nome no DATABASE_URL (no Docker, app_recjota) e suba de novo.`,
      );
    }
    if (!created) {
      await client.query(`alter role ${login} ${attributes}`);
      await client.query(`grant ${group} to ${login}`);
    }
    await revokeRuntimeEscapes(client, [RUNTIME_GROUP_ROLE, runtime.user]);
    // Sem ser dono do banco (um MIGRATION_DATABASE_URL que não é superusuário nem dono), o REVOKE
    // do TEMP só avisa e não tira nada: a guarda de cascata continuaria contornável. Recusa.
    const temp = await client.query<{ temp: boolean }>(
      `select has_database_privilege($1, current_database(), 'TEMP') as temp`,
      [runtime.user],
    );
    if (temp.rows[0]?.temp === true) {
      throw new RuntimeRoleError(
        `O papel "${runtime.user}" do DATABASE_URL continua podendo criar tabela temporária no banco, e o dono do MIGRATION_DATABASE_URL não conseguiu tirar essa permissão (ele não é o dono do banco). Use no MIGRATION_DATABASE_URL o dono do banco (no Docker, o POSTGRES_USER) e suba de novo.`,
      );
    }
    await refuseInheritedPowers(client, runtime.user);
    await client.query('commit');
    return { separated: true, role: runtime.user, created };
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}
