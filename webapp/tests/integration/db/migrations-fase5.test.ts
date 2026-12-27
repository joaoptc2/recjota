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
 * Migrations da Fase 5 (ESPEC-FASE-5, B.1; trilha F0): 0017 a 0021 aplicam num banco vazio e sobre
 * um banco parado na 0016 com dados (o caso real da VPS que sobe a versão nova). As colunas novas
 * das tabelas antigas ficam com o padrão nas linhas que já existiam, os CHECKs novos ficam
 * validados e os gatilhos da 0020 existem.
 */

interface JournalEntry {
  idx: number;
  tag: string;
  when: number;
}

const journal = JSON.parse(
  readFileSync(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
) as { entries: JournalEntry[] } & Record<string, unknown>;

/** Última migration antes da Fase 5 (a base com dados). */
const BASE_IDX = 16;

const PHASE5_TABLES = [
  'approval_guests',
  'client_compliance_profiles',
  'content_ideas',
  'image_consent_media',
  'image_consent_post_takedowns',
  'image_consents',
  'material_request_items',
  'material_requests',
  'post_compliance_checks',
];

const emptyName = `${testDatabaseName()}_f5_vazio`;
const baseName = `${testDatabaseName()}_f5_0016`;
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

async function recreate(name: string): Promise<string> {
  await admin(async (client) => {
    await client.query(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${quoteIdent(name)}`);
  });
  return withDatabase(getEnv().DATABASE_URL, name);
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

/** Pasta de migrations só até `lastIdx` (o journal cortado e os .sql dessas). */
function folderUpTo(lastIdx: number): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'rj-f5-migrations-'));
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

async function appliedCount(client: pg.Client): Promise<number> {
  const { rows } = await client.query<{ total: number }>(
    `select count(*)::int as total from ${quoteIdent(MIGRATIONS_SCHEMA)}.${quoteIdent(MIGRATIONS_TABLE)}`,
  );
  return rows[0]?.total ?? 0;
}

async function tablesOf(client: pg.Client): Promise<string[]> {
  const { rows } = await client.query<{ tablename: string }>(
    "select tablename from pg_tables where schemaname = 'public' order by tablename",
  );
  return rows.map((row) => row.tablename);
}

afterAll(async () => {
  for (const name of [emptyName, baseName]) {
    await admin((client) =>
      client.query(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`),
    );
  }
  for (const dir of folders) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('migrations da Fase 5 (0017 a 0021)', () => {
  it('o journal tem a 0018 a 0021 depois da 0016 e da 0017, nessa ordem', () => {
    const tags = journal.entries.map((entry) => entry.tag);
    expect(tags.slice(BASE_IDX, BASE_IDX + 6)).toEqual([
      '0016_aceite_congelado_e_cliente_do_titulo',
      '0017_modulos_e_papeis',
      '0018_aprovacao_pauta_pedidos',
      '0019_revisao_video',
      '0020_cfm_autorizacoes',
      '0021_galerias_pacotes_guarda_extras',
    ]);
    const times = journal.entries.map((entry) => entry.when);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it('aplicam num banco vazio: as 9 tabelas novas, os gatilhos da 0020 e todo CHECK validado', async () => {
    const url = await recreate(emptyName);
    expect(await runMigrations(url)).toEqual({ applied: true });
    await withClient(url, async (client) => {
      expect(await appliedCount(client)).toBe(journal.entries.length);
      expect(await tablesOf(client)).toEqual(expect.arrayContaining(PHASE5_TABLES));
      const triggers = await client.query<{ tgname: string }>(
        `select tgname from pg_trigger where not tgisinternal and tgname = any($1::text[])
          order by tgname`,
        [['image_consent_media_same_client', 'post_compliance_checks_frozen']],
      );
      expect(triggers.rows.map((row) => row.tgname)).toEqual([
        'image_consent_media_same_client',
        'post_compliance_checks_frozen',
      ]);
      const invalid = await client.query(
        "select conname from pg_constraint where connamespace = 'public'::regnamespace and not convalidated",
      );
      expect(invalid.rows).toEqual([]);
    });
  });

  it('sobre um banco parado na 0016 com dados: aplicam o resto, mantêm os dados e as colunas novas ficam com o padrão', async () => {
    const url = await recreate(baseName);
    expect(await runMigrations(url, folderUpTo(BASE_IDX))).toEqual({ applied: true });

    const ids = await withClient(url, async (client) => {
      expect(await appliedCount(client)).toBe(BASE_IDX + 1);
      const before = await tablesOf(client);
      for (const table of PHASE5_TABLES) {
        expect(before, table).not.toContain(table);
      }
      // Dados de antes da Fase 5, gravados com as colunas da 0016.
      const user = await client.query<{ id: string }>(
        `insert into users (ulid, name, email, password, type, role)
         values ('01JF5BASEUSER0000000000001', 'Gestora', 'gestora@base.test', 'x', 'agency', 'gestor')
         returning id`,
      );
      const clientRow = await client.query<{ id: string }>(
        `insert into clients (ulid, name) values ('01JF5BASECLIENTE0000000001', 'Clínica Base')
         returning id`,
      );
      const clientId = clientRow.rows[0]?.id;
      await client.query('insert into client_settings (client_id) values ($1)', [clientId]);
      const post = await client.query<{ id: string }>(
        `insert into posts (ulid, client_id, type) values ('01JF5BASEPOST0000000000001', $1, 'feed_image')
         returning id`,
        [clientId],
      );
      const postId = post.rows[0]?.id;
      await client.query(
        `insert into approvals (client_id, post_id, post_version, requested_at, status)
         values ($1, $2, 1, now(), 'changes_requested')`,
        [clientId, postId],
      );
      const link = await client.query<{ id: string }>(
        `insert into approval_links (ulid, token, client_id, post_id, expires_at)
         values ('01JF5BASELINK0000000000001', $3, $1, $2, now() + interval '7 days') returning id`,
        [clientId, postId, 'a'.repeat(64)],
      );
      const comment = await client.query<{ id: string }>(
        `insert into comments (client_id, commentable_type, commentable_id, body, user_id)
         values ($1, 'post', $2, 'Comentário antigo', $3) returning id`,
        [clientId, postId, user.rows[0]?.id],
      );
      const media = await client.query<{ id: string }>(
        `insert into media_assets (ulid, client_id, filename)
         values ('01JF5BASEMEDIA000000000001', $1, 'foto.jpg') returning id`,
        [clientId],
      );
      const gallery = await client.query<{ id: string }>(
        `insert into galleries (ulid, client_id, title, watermark, watermark_hash)
         values ('01JF5BASEGALERIA0000000001', $1, 'Ensaio antigo', '{}'::jsonb, 'h') returning id`,
        [clientId],
      );
      const catalog = await client.query<{ id: string }>(
        `insert into service_catalog_items (ulid, name, unit, default_price_cents)
         values ('01JF5BASECATALOGO000000001', 'Diária', 'diaria', 250000) returning id`,
      );
      return {
        clientId,
        postId,
        linkId: link.rows[0]?.id,
        commentId: comment.rows[0]?.id,
        mediaId: media.rows[0]?.id,
        galleryId: gallery.rows[0]?.id,
        catalogId: catalog.rows[0]?.id,
        userId: user.rows[0]?.id,
      };
    });

    // A subida da versão nova: o migrate aplica só o que falta (0017 a 0021).
    expect(await runMigrations(url)).toEqual({ applied: true });

    await withClient(url, async (client) => {
      expect(await appliedCount(client)).toBe(journal.entries.length);
      expect(await tablesOf(client)).toEqual(expect.arrayContaining(PHASE5_TABLES));
      const one = async (statement: string, id: unknown) =>
        (await client.query(statement, [id])).rows[0];
      expect(
        await one(
          'select content_plan_required, revision_rounds_limit from client_settings where client_id = $1',
          ids.clientId,
        ),
      ).toEqual({ content_plan_required: false, revision_rounds_limit: null });
      expect(await one('select content_idea_id from posts where id = $1', ids.postId)).toEqual({
        content_idea_id: null,
      });
      expect(
        await one(
          `select round_excluded_at, round_excluded_reason, declaration_text
             from approvals where post_id = $1`,
          ids.postId,
        ),
      ).toEqual({ round_excluded_at: null, round_excluded_reason: null, declaration_text: null });
      expect(await one('select access from approval_links where id = $1', ids.linkId)).toEqual({
        access: 'decide',
      });
      // O comentário antigo continua sem ulid (o app preenche nos novos; o importador deriva).
      expect(
        await one(
          'select ulid, media_asset_id, timecode_ms, body from comments where id = $1',
          ids.commentId,
        ),
      ).toEqual({ ulid: null, media_asset_id: null, timecode_ms: null, body: 'Comentário antigo' });
      expect(
        await one(
          'select patient_presence, material_request_item_id from media_assets where id = $1',
          ids.mediaId,
        ),
      ).toEqual({ patient_presence: 'unknown', material_request_item_id: null });
      expect(
        await one(
          `select package_source, retention_hold, purge_notice_stage, raw_purge_after, raw_purged_at
             from galleries where id = $1`,
          ids.galleryId,
        ),
      ).toEqual({
        package_source: 'custom',
        retention_hold: false,
        purge_notice_stage: 0,
        raw_purge_after: null,
        raw_purged_at: null,
      });
      expect(
        await one(
          'select photos_included, extra_photo_cents from service_catalog_items where id = $1',
          ids.catalogId,
        ),
      ).toEqual({ photos_included: null, extra_photo_cents: null });
      expect(await one('select modules from users where id = $1', ids.userId)).toEqual({
        modules: null,
      });
      const invalid = await client.query(
        "select conname from pg_constraint where connamespace = 'public'::regnamespace and not convalidated",
      );
      expect(invalid.rows).toEqual([]);
      // O banco migrado aceita o dado novo: um tema na pauta do cliente antigo e um termo.
      await client.query(
        `insert into content_ideas (ulid, client_id, month, title, position)
         values ('01JF5NOVOTEMA0000000000001', $1, '2027-01', 'Tema novo', 1)`,
        [ids.clientId],
      );
      await client.query(
        `insert into image_consents (ulid, client_id, subject_kind, subject_name_encrypted, purpose,
                                     channels, signed_on)
         values ('01JF5NOVOTERMO000000000001', $1, 'patient', 'cifrado', 'Divulgação',
                 '["instagram"]'::jsonb, '2027-01-10')`,
        [ids.clientId],
      );
    });
  });
});
