import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb, getPool } from '@/server/db/client';
import { ensureRuntimeRole, RUNTIME_GROUP_ROLE, RuntimeRoleError } from '@/server/db/runtime-role';
import { commercialEvents, quotes } from '@/server/db/schema';
import { QueueName } from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import { quoteDocumentKey } from '@/server/modules/commercial/events';
import { acceptedQuote, contractWorld } from '../../helpers/contract-flow';
import { quoteIdent, resetDb, resetRedis } from '../../helpers/db';
import { obliterateQueues } from '../../helpers/failed-jobs';
import { sqlState } from '../../helpers/locks';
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
      await refusedWith(
        app.query('delete from commercial_events where document_key = $1', [
          quoteDocumentKey(quote.ulid),
        ]),
        'P0001',
      );
      await refusedWith(
        app.query('delete from quote_acceptances where quote_id = $1', [quote.id]),
        'P0001',
      );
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
});
