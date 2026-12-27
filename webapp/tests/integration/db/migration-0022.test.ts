import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import {
  MIGRATIONS_FOLDER,
  MIGRATIONS_SCHEMA,
  MIGRATIONS_TABLE,
  runMigrations,
} from '@/server/db/migrate';
import { getEnv } from '@/server/lib/env';
import { quoteIdent, testDatabaseName, withDatabase } from '../../helpers/db';

/**
 * Migration 0022 (ESPEC-FASE-5, G5-D7 e G5-D10; trilha G1): sobre um banco parado na 0021 com
 * galerias, a galeria **aberta**, de seleção, com a regra antiga "Continuar aberta" e o prazo já
 * vencido ganha mais 7 dias de prazo (nunca além da validade: no máximo 1 hora antes de
 * "Disponível até"), com os lembretes e o aviso de vencido zerados; as outras não mudam. Depois do
 * UPDATE, a coluna `deadline_rule` e o CHECK dela saem.
 */

interface JournalEntry {
  idx: number;
  tag: string;
  when: number;
}

const journal = JSON.parse(
  readFileSync(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
) as { entries: JournalEntry[] } & Record<string, unknown>;

/** A 0021 (a última antes da 0022). */
const BASE_IDX = 21;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const baseName = `${testDatabaseName()}_g1_0021`;
const folders: string[] = [];

async function admin<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: getEnv().DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function withClient<T>(url: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

function folderUpTo(lastIdx: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'rj-g1-migrations-'));
  folders.push(dir);
  mkdirSync(path.join(dir, 'meta'));
  const entries = journal.entries.filter((entry) => entry.idx <= lastIdx);
  for (const entry of entries) {
    copyFileSync(
      path.join(MIGRATIONS_FOLDER, `${entry.tag}.sql`),
      path.join(dir, `${entry.tag}.sql`),
    );
  }
  writeFileSync(path.join(dir, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
  return dir;
}

afterAll(async () => {
  await admin((client) =>
    client.query(`DROP DATABASE IF EXISTS ${quoteIdent(baseName)} WITH (FORCE)`),
  );
  for (const dir of folders) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface Seed {
  key: string;
  status: string;
  mode?: string;
  rule: string;
  /** Deslocamento do prazo em relação a agora (ms); `null` = sem prazo. */
  dueIn: number | null;
  /** Deslocamento da validade (ms); `null` = sem validade. */
  expiresIn: number | null;
}

const SEEDS: Seed[] = [
  // Ganha +7 dias (validade longe).
  { key: 'A', status: 'open', rule: 'keep_open', dueIn: -2 * DAY, expiresIn: 30 * DAY },
  // Ganha só até 1 hora antes da validade (que vence em 3 dias).
  { key: 'B', status: 'open', rule: 'keep_open', dueIn: -2 * DAY, expiresIn: 3 * DAY },
  // Sem validade: +7 dias.
  { key: 'G', status: 'open', rule: 'keep_open', dueIn: -10 * DAY, expiresIn: null },
  // "Travar a escolha": não muda (passa a ser link expirado).
  { key: 'C', status: 'open', rule: 'lock', dueIn: -2 * DAY, expiresIn: 30 * DAY },
  // Prazo no futuro: não muda.
  { key: 'D', status: 'open', rule: 'keep_open', dueIn: 2 * DAY, expiresIn: 30 * DAY },
  // Escolha enviada: não muda.
  { key: 'E', status: 'submitted', rule: 'keep_open', dueIn: -2 * DAY, expiresIn: 30 * DAY },
  // Validade já vencida: não há prazo possível antes dela; não muda.
  { key: 'F', status: 'open', rule: 'keep_open', dueIn: -2 * DAY, expiresIn: -HOUR },
  // Só entrega: não tem escolha; não muda.
  {
    key: 'H',
    status: 'open',
    mode: 'delivery',
    rule: 'keep_open',
    dueIn: -2 * DAY,
    expiresIn: 30 * DAY,
  },
  // Validade em 30 minutos: o novo prazo cairia antes de agora; não muda.
  { key: 'I', status: 'open', rule: 'keep_open', dueIn: -DAY, expiresIn: 30 * 60_000 },
];

describe('migration 0022 (prazo único das galerias)', () => {
  it('o journal tem a 0022 depois da 0021, com o UPDATE antes do DROP', () => {
    const tags = journal.entries.map((entry) => entry.tag);
    expect(tags.slice(BASE_IDX, BASE_IDX + 2)).toEqual([
      '0021_galerias_pacotes_guarda_extras',
      '0022_galerias_prazo_unico',
    ]);
    const sql = readFileSync(path.join(MIGRATIONS_FOLDER, '0022_galerias_prazo_unico.sql'), 'utf8');
    expect(sql.indexOf('UPDATE "galleries"')).toBeGreaterThan(-1);
    expect(sql.indexOf('UPDATE "galleries"')).toBeLessThan(
      sql.indexOf('DROP COLUMN "deadline_rule"'),
    );
    expect(sql).not.toMatch(/\bGRANT\b/i);
  });

  it('sobre a 0021 com dados: "Continuar aberta" vencida ganha +7 dias (nunca além da validade) e o resto não muda', async () => {
    await admin(async (client) => {
      await client.query(`DROP DATABASE IF EXISTS ${quoteIdent(baseName)} WITH (FORCE)`);
      await client.query(`CREATE DATABASE ${quoteIdent(baseName)}`);
    });
    const url = withDatabase(getEnv().DATABASE_URL, baseName);
    expect(await runMigrations(url, folderUpTo(BASE_IDX))).toEqual({ applied: true });

    const seededAt = Date.now();
    const ids = await withClient(url, async (client) => {
      const applied = await client.query<{ total: number }>(
        `select count(*)::int as total from ${quoteIdent(MIGRATIONS_SCHEMA)}.${quoteIdent(MIGRATIONS_TABLE)}`,
      );
      expect(applied.rows[0]?.total).toBe(BASE_IDX + 1);
      const clientRow = await client.query<{ id: string }>(
        `insert into clients (ulid, name) values ('01JG1BASECLIENTE0000000001', 'Clínica Base')
         returning id`,
      );
      const clientId = clientRow.rows[0]?.id;
      const out = new Map<string, string>();
      for (const [index, seed] of SEEDS.entries()) {
        const ulid = `01JG1GALERIA${seed.key}${String(index).padStart(13, '0')}`;
        const row = await client.query<{ id: string }>(
          `insert into galleries (ulid, client_id, title, watermark, watermark_hash, status, mode,
                                  deadline_rule, selection_due_at, expires_at,
                                  deadline_reminder_stage, deadline_handled_at, lock_version)
           values ($1, $2, $3, '{}'::jsonb, 'h', $4, $5, $6, $7, $8, 3, now(), 4)
           returning id`,
          [
            ulid,
            clientId,
            `Galeria ${seed.key}`,
            seed.status,
            seed.mode ?? 'selection',
            seed.rule,
            seed.dueIn === null ? null : new Date(seededAt + seed.dueIn),
            seed.expiresIn === null ? null : new Date(seededAt + seed.expiresIn),
          ],
        );
        out.set(seed.key, row.rows[0]?.id ?? '');
      }
      return out;
    });

    const migratedAt = Date.now();
    expect(await runMigrations(url)).toEqual({ applied: true });

    await withClient(url, async (client) => {
      const columns = await client.query(
        "select column_name from information_schema.columns where table_name = 'galleries' and column_name = 'deadline_rule'",
      );
      expect(columns.rows).toEqual([]);
      const check = await client.query(
        "select conname from pg_constraint where conname = 'galleries_deadline_rule_check'",
      );
      expect(check.rows).toEqual([]);
      const invalid = await client.query(
        "select conname from pg_constraint where connamespace = 'public'::regnamespace and not convalidated",
      );
      expect(invalid.rows).toEqual([]);

      const rowOf = async (key: string) => {
        const { rows } = await client.query<{
          selection_due_at: Date | null;
          expires_at: Date | null;
          deadline_reminder_stage: number;
          deadline_handled_at: Date | null;
          lock_version: number;
        }>(
          `select selection_due_at, expires_at, deadline_reminder_stage, deadline_handled_at,
                  lock_version
             from galleries where id = $1`,
          [ids.get(key)],
        );
        const row = rows[0];
        if (row === undefined) {
          throw new Error(`galeria ${key} sumiu`);
        }
        return row;
      };
      const seedOf = (key: string) => SEEDS.find((seed) => seed.key === key) as Seed;

      // A e G: +7 dias a partir da migração, lembretes zerados e versão nova.
      for (const key of ['A', 'G']) {
        const row = await rowOf(key);
        const due = row.selection_due_at?.getTime() ?? 0;
        expect(due, key).toBeGreaterThanOrEqual(seededAt + 7 * DAY - 1000);
        expect(due, key).toBeLessThanOrEqual(migratedAt + 7 * DAY + 60_000);
        expect(row.deadline_reminder_stage, key).toBe(0);
        expect(row.deadline_handled_at, key).toBeNull();
        expect(row.lock_version, key).toBe(5);
      }
      // B: 1 hora antes da validade (nunca além dela).
      const b = await rowOf('B');
      expect(b.selection_due_at?.getTime()).toBe((b.expires_at?.getTime() ?? 0) - HOUR);
      expect(b.selection_due_at?.getTime() ?? 0).toBeLessThan(b.expires_at?.getTime() ?? 0);
      expect(b.deadline_reminder_stage).toBe(0);
      expect(b.deadline_handled_at).toBeNull();

      // C, D, E, F, H e I: nada muda.
      for (const key of ['C', 'D', 'E', 'F', 'H', 'I']) {
        const row = await rowOf(key);
        const seed = seedOf(key);
        expect(row.selection_due_at?.getTime(), key).toBe(
          seed.dueIn === null ? undefined : seededAt + seed.dueIn,
        );
        expect(row.deadline_reminder_stage, key).toBe(3);
        expect(row.deadline_handled_at, key).not.toBeNull();
        expect(row.lock_version, key).toBe(4);
      }
    });
  });
});
