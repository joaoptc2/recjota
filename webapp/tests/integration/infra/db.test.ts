import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db, getPool, withTransaction } from '@/server/db/client';
import { getEnv } from '@/server/lib/env';
import { listTables, resetDb, runPrefixFor, testDatabaseName } from '../../helpers/db';

describe('banco de teste por processo', () => {
  it('usa um banco clonado exclusivo deste processo', async () => {
    const name = testDatabaseName();
    expect(name).toContain(`_${process.pid}`);
    expect(name).toMatch(new RegExp(`_w${process.env.VITEST_POOL_ID}_`));
    expect(name.startsWith(runPrefixFor(process.ppid))).toBe(true);
    expect(getEnv().DATABASE_URL.endsWith(`/${name}`)).toBe(true);
    const { rows } = await getPool().query<{ db: string; tz: string }>(
      "select current_database() as db, current_setting('TimeZone') as tz",
    );
    expect(rows[0]?.db).toBe(name);
  });

  it('o prefixo do Redis também é exclusivo', () => {
    expect(getEnv().REDIS_PREFIX).toBe(testDatabaseName());
  });
});

describe('withTransaction e resetDb', () => {
  beforeAll(async () => {
    await getPool().query(
      'create table infra_probe (id bigint generated always as identity primary key, name text not null)',
    );
  });

  afterAll(async () => {
    await getPool().query('drop table if exists infra_probe');
  });

  beforeEach(async () => {
    await resetDb();
  });

  it('grava quando a função resolve', async () => {
    await withTransaction(async (tx) => {
      await tx.execute(sql`insert into infra_probe (name) values ('a'), ('b')`);
    });
    const result = await db.execute<{ total: string }>(
      sql`select count(*)::text as total from infra_probe`,
    );
    expect(result.rows[0]?.total).toBe('2');
  });

  it('desfaz tudo quando a função lança', async () => {
    await expect(
      withTransaction(async (tx) => {
        await tx.execute(sql`insert into infra_probe (name) values ('a')`);
        throw new Error('falha no meio do caso de uso');
      }),
    ).rejects.toThrow('falha no meio do caso de uso');
    const { rows } = await getPool().query('select * from infra_probe');
    expect(rows).toHaveLength(0);
  });

  it('resetDb esvazia as tabelas e reinicia as sequências', async () => {
    await getPool().query("insert into infra_probe (name) values ('x'), ('y')");
    expect(await listTables()).toContain('infra_probe');
    await resetDb();
    const { rows } = await getPool().query<{ id: string }>(
      "insert into infra_probe (name) values ('z') returning id",
    );
    expect(rows[0]?.id).toBe('1');
  });
});
