import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DATABASE_ACCESS_TEXT, MIGRATE_COMMAND } from '@/server/db/access-errors';
import { getDb, getPool } from '@/server/db/client';
import {
  APPEND_ONLY_TABLES,
  ensureRuntimeRole,
  RUNTIME_GROUP_ROLE,
  RuntimeRoleError,
} from '@/server/db/runtime-role';
import { commercialEvents, quotes } from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { getEnv, resetEnvCache } from '@/server/lib/env';
import { CLI_TEXT, EXIT, runCli } from '@/server/modules/cli/commands';
import { quoteDocumentKey, verifyCommercialTrail } from '@/server/modules/commercial/events';
import { acceptedQuote, contractWorld, signedContract } from '../../helpers/contract-flow';
import { quoteIdent, resetDb, resetRedis } from '../../helpers/db';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { sqlState } from '../../helpers/locks';
import { captureLogger } from '../../helpers/log-capture';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Papel de runtime do banco (C15-03, passo C16): o `migrate.js` garante, com a conexão do dono, um
 * papel só de leitura e escrita para o DATABASE_URL. Com ele o app grava e lê normalmente, mas não
 * desliga gatilho (`session_replication_role`, `alter table … disable trigger`), não esvazia
 * tabela, não cria tabela e não apaga prova. Os papéis do teste têm nome único (os papéis são do
 * servidor inteiro, não do banco do teste) e saem no fim.
 */

setupTemporaryStorage('rj-c16-papel-');

const tag = `${process.pid}_${randomBytes(3).toString('hex')}`;
const createdRoles: string[] = [];

function urlFor(user: string, password: string): string {
  const url = new URL(getEnv().DATABASE_URL);
  url.username = encodeURIComponent(user);
  url.password = encodeURIComponent(password);
  return url.toString();
}

async function connectAs(url: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}

async function refusedWith(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(sqlState(error), (error as Error).message).toBe(code);
    return;
  }
  throw new Error(`esperava o erro ${code}`);
}

describe('papel de runtime do banco (ensureRuntimeRole)', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    await obliterateQueues([QueueName.Mail, QueueName.Reports]);
    resetFakeRequest();
  });

  afterAll(async () => {
    for (const role of createdRoles) {
      await getPool()
        .query(`drop role if exists ${quoteIdent(role)}`)
        .catch(() => undefined);
    }
  });

  it('cria o papel só com DML: lê e grava, mas não desliga gatilho, não esvazia tabela, não cria tabela e não apaga prova', async () => {
    const world = await contractWorld();
    const quote = await acceptedQuote(world);
    const user = `rjt_app_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));

    const outcome = await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    expect(outcome).toEqual({ separated: true, role: user, created: true });

    const app = await connectAs(runtimeUrl);
    try {
      const role = await app.query<{ rolsuper: boolean; member: boolean }>(
        `select rolsuper, pg_has_role(current_user, $1, 'member') as member
           from pg_roles where rolname = current_user`,
        [RUNTIME_GROUP_ROLE],
      );
      expect(role.rows[0]).toEqual({ rolsuper: false, member: true });

      // O que o app faz: ler, gravar, avançar sequência (o importador usa setval).
      const read = await app.query('select title from quotes where id = $1', [quote.id]);
      expect(read.rowCount).toBe(1);
      await app.query(`update quotes set title = 'Título pelo papel do app' where id = $1`, [
        quote.id,
      ]);
      await app.query(
        `select setval(pg_get_serial_sequence('quotes', 'id'), (select max(id) from quotes))`,
      );
      await app.query('select 1 from drizzle.__drizzle_migrations limit 1');

      // O que a revisão fez com o superusuário e o papel do app não consegue mais.
      await refusedWith(app.query('set session_replication_role = replica'), '42501');
      await refusedWith(app.query('alter table commercial_events disable trigger user'), '42501');
      await refusedWith(app.query('truncate commercial_events'), '42501');
      await refusedWith(app.query('create table sonda_c16 (id int)'), '42501');
      // As tabelas só de inclusão nem chegam ao gatilho: o papel não tem DELETE nelas (AUD-01).
      await refusedWith(
        app.query('delete from commercial_events where document_key = $1', [
          quoteDocumentKey(quote.ulid),
        ]),
        '42501',
      );
      await refusedWith(
        app.query('delete from quote_acceptances where quote_id = $1', [quote.id]),
        '42501',
      );
      // O documento numerado continua protegido pelo gatilho (0011).
      await refusedWith(app.query('delete from quotes where id = $1', [quote.id]), 'P0001');
    } finally {
      await app.end();
    }
    const [row] = await getDb().select().from(quotes).where(eq(quotes.id, quote.id));
    expect(row?.title).toBe('Título pelo papel do app');
    expect(
      (
        await getDb()
          .select({ id: commercialEvents.id })
          .from(commercialEvents)
          .where(eq(commercialEvents.documentKey, quoteDocumentKey(quote.ulid)))
      ).length,
    ).toBeGreaterThan(0);
  });

  it('é idempotente e troca a senha; mesmo papel das migrations não é separação', async () => {
    const user = `rjt_app2_${tag}`;
    createdRoles.push(user);
    const first = urlFor(user, 'senha1senha1');
    expect(await ensureRuntimeRole(getEnv().DATABASE_URL, first)).toMatchObject({
      created: true,
    });
    const second = urlFor(user, 'senha2senha2');
    expect(await ensureRuntimeRole(getEnv().DATABASE_URL, second)).toEqual({
      separated: true,
      role: user,
      created: false,
    });
    const app = await connectAs(second);
    await app.end();

    expect(await ensureRuntimeRole(getEnv().DATABASE_URL, getEnv().DATABASE_URL)).toEqual({
      separated: false,
      reason: 'same_role',
    });
  });

  it('papel do DATABASE_URL que já existe com poder de administração não é rebaixado em silêncio', async () => {
    const user = `rjt_adm_${tag}`;
    createdRoles.push(user);
    await getPool().query(`create role ${quoteIdent(user)} login createdb`);
    await expect(
      ensureRuntimeRole(getEnv().DATABASE_URL, urlFor(user, 'senha3senha3')),
    ).rejects.toBeInstanceOf(RuntimeRoleError);
    const kept = await getPool().query<{ rolcreatedb: boolean }>(
      'select rolcreatedb from pg_roles where rolname = $1',
      [user],
    );
    expect(kept.rows[0]?.rolcreatedb).toBe(true);
  });

  it('AUD-01: sem TEMP no banco e sem UPDATE/DELETE nas tabelas só de inclusão, o gatilho de tabela temporária não roda e a trilha fica; a cascata da exclusão LGPD continua', async () => {
    const world = await contractWorld();
    const quote = await acceptedQuote(world);
    const key = quoteDocumentKey(quote.ulid);
    const user = `rjt_aud01_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    // A próxima subida (migrate.js de novo) refaz o GRANT em bloco: os REVOKEs têm de voltar junto.
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);

    const app = await connectAs(runtimeUrl);
    try {
      const privileges = await app.query<{ temp: boolean; createPublic: boolean }>(
        `select has_database_privilege(current_user, current_database(), 'TEMP') as temp,
                has_schema_privilege(current_user, 'public', 'CREATE') as "createPublic"`,
      );
      expect(privileges.rows[0]).toEqual({ temp: false, createPublic: false });
      for (const { table, revoke } of APPEND_ONLY_TABLES) {
        const row = await app.query<{ ins: boolean; upd: boolean; del: boolean }>(
          `select has_table_privilege(current_user, $1, 'INSERT') as ins,
                  has_table_privilege(current_user, $1, 'UPDATE') as upd,
                  has_table_privilege(current_user, $1, 'DELETE') as del`,
          [table],
        );
        expect(row.rows[0], table).toEqual({ ins: true, upd: revoke === 'delete', del: false });
      }

      // A sonda da auditoria: tabela temporária com gatilho que apaga aceite e trilha.
      await refusedWith(app.query('create temp table zz_gatilho (quote_id bigint)'), '42501');
      await refusedWith(
        app.query(`create function pg_temp.zz_apaga() returns trigger language plpgsql as $$
           begin delete from quote_acceptances where quote_id = new.quote_id; return null; end $$`),
        '42501',
      );
      await refusedWith(
        app.query('update commercial_events set actor_label = $2 where document_key = $1', [
          key,
          'outro',
        ]),
        '42501',
      );
      await refusedWith(app.query('delete from finance_events'), '42501');
      await refusedWith(app.query('delete from finance_payments'), '42501');
    } finally {
      await app.end();
    }
    const counts = async () => ({
      events: Number(
        (
          await getPool().query<{ n: string }>(
            'select count(*)::text as n from commercial_events where document_key = $1',
            [key],
          )
        ).rows[0]?.n,
      ),
      acceptances: Number(
        (
          await getPool().query<{ n: string }>(
            'select count(*)::text as n from quote_acceptances where quote_id = $1',
            [quote.id],
          )
        ).rows[0]?.n,
      ),
    });
    expect(await counts()).toEqual({ events: 7, acceptances: 1 });
    expect((await verifyCommercialTrail(getDb(), key)).ok).toBe(true);

    // A exclusão LGPD do cliente pelo papel do app: as chaves estrangeiras apagam em cascata
    // como o dono da tabela, então o REVOKE não a impede.
    const [row] = await getDb()
      .select({ clientId: quotes.clientId })
      .from(quotes)
      .where(eq(quotes.id, quote.id));
    const eraser = await connectAs(runtimeUrl);
    try {
      await eraser.query('delete from clients where id = $1', [row?.clientId]);
    } finally {
      await eraser.end();
    }
    expect(await counts()).toEqual({ events: 0, acceptances: 0 });
  });

  it('AUD-02: o papel do app não anula o número do contrato assinado nem do orçamento aceito para depois apagá-los', async () => {
    const world = await contractWorld();
    const signed = await signedContract(world);
    const user = `rjt_aud02_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    const app = await connectAs(runtimeUrl);
    try {
      await refusedWith(
        app.query('update contracts set number_seq = null where ulid = $1', [signed.contractUlid]),
        'P0001',
      );
      await refusedWith(
        app.query(
          'update quotes set number_seq = null, number_year = null where id = (select quote_id from contracts where ulid = $1)',
          [signed.contractUlid],
        ),
        'P0001',
      );
      await refusedWith(
        app.query('delete from contracts where ulid = $1', [signed.contractUlid]),
        'P0001',
      );
    } finally {
      await app.end();
    }
    const left = await getPool().query<{ n: string }>(
      `select count(*)::text as n from contract_signers s
         join contract_versions v on v.id = s.contract_version_id
         join contracts c on c.id = v.contract_id
        where c.ulid = $1 and s.signed_at is not null`,
      [signed.contractUlid],
    );
    expect(Number(left.rows[0]?.n)).toBe(2);
  });

  it('AUD-08: com o grupo já criado, não tenta o CREATE ROLE (que gravaria um ERROR no log do Postgres a cada subida)', async () => {
    const user = `rjt_aud08_${tag}`;
    createdRoles.push(user);
    const runtimeUrl = urlFor(user, randomBytes(12).toString('hex'));
    await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    const statements: string[] = [];
    const original = pg.Client.prototype.query;
    const recorder = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
      this: pg.Client,
      ...args: unknown[]
    ) {
      if (typeof args[0] === 'string') {
        statements.push(args[0]);
      }
      return (original as (...a: unknown[]) => unknown).apply(this, args) as never;
    });
    try {
      await ensureRuntimeRole(getEnv().DATABASE_URL, runtimeUrl);
    } finally {
      recorder.mockRestore();
    }
    expect(statements.some((sql) => /create role "recjota_runtime"/i.test(sql))).toBe(false);
    expect(statements.some((sql) => /create role/i.test(sql))).toBe(false);
    expect(statements.some((sql) => /revoke temporary on database/i.test(sql))).toBe(true);
  });

  it('SEC-01: DATABASE_URL com senha que quebra a URL dá RuntimeRoleError sem a senha, antes de conectar', async () => {
    for (const url of [
      'postgres://app_recjota:Segredo/Barra1@127.0.0.1:54329/recjota',
      'postgres://app_recjota:Segredo%zzPct1@127.0.0.1:54329/recjota',
    ]) {
      const failure = await ensureRuntimeRole(getEnv().DATABASE_URL, url).catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(RuntimeRoleError);
      expect((failure as Error).message).toContain('APP_DB_PASSWORD');
      expect((failure as Error).message).not.toContain('Segredo');
      expect(JSON.stringify(failure)).not.toContain('Segredo');
    }
  });

  it('AUD-06/UPG-03: a CLI com o papel do app sem permissão (backup restaurado antes do migrate) ou recusado manda rodar o serviço migrate', async () => {
    const user = `rjt_semgrant_${tag}`;
    createdRoles.push(user);
    const password = randomBytes(12).toString('hex');
    await getPool().query(
      `create role ${quoteIdent(user)} login password '${password}' nosuperuser nocreatedb nocreaterole`,
    );
    const run = async (url: string, ...argv: string[]) => {
      vi.stubEnv('DATABASE_URL', url);
      resetEnvCache();
      const out: string[] = [];
      const err: string[] = [];
      const log = captureLogger();
      const code = await runCli(
        argv,
        { out: (text) => out.push(text), err: (text) => err.push(text), ask: null },
        { now: () => new Date('2026-12-24T10:00:00Z'), logger: log.logger },
      );
      return { code, out, err, log };
    };
    try {
      const noGrant = await run(urlFor(user, password), 'posts:due');
      expect(noGrant.code).toBe(EXIT.failed);
      expect(noGrant.err.join('\n')).toBe(DATABASE_ACCESS_TEXT.appPermission);
      expect(noGrant.err.join('\n')).not.toContain('erro inesperado');

      const missingRole = await run(urlFor(`rjt_inexistente_${tag}`, 'x1'), 'posts:due');
      expect(missingRole.code).toBe(EXIT.failed);
      expect(missingRole.err.join('\n')).toBe(DATABASE_ACCESS_TEXT.appRole);

      // UPG-02: num Postgres novo (servidor perdido) o papel do app ainda não existe; o
      // posts:before-restore diz que não há como guardar a lista, como no banco que não existe.
      const before = await run(
        urlFor(`rjt_inexistente_${tag}`, 'x1'),
        'posts:before-restore',
        '--desde=recjota-20261224-005633.sql.gz',
      );
      expect(before.code).toBe(EXIT.failed);
      const text = before.err.join('\n');
      expect(text).toContain(CLI_TEXT.noList);
      expect(text).toContain('num Postgres novo');
      expect(text).toContain(MIGRATE_COMMAND);
      expect(text).not.toContain('erro inesperado');
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
    }
  });
});
