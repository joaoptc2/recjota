import { readFileSync } from 'node:fs';
import path from 'node:path';
import { eq, getTableColumns, getTableName, is, sql } from 'drizzle-orm';
import { type PgColumn, PgTable } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb, getPool } from '@/server/db/client';
import {
  MIGRATIONS_FOLDER,
  MIGRATIONS_SCHEMA,
  MIGRATIONS_TABLE,
  runMigrations,
} from '@/server/db/migrate';
import * as schema from '@/server/db/schema';
import {
  briefs,
  calendarEvents,
  galleryComments,
  galleryDownloads,
  galleryEvents,
  posts,
  publishLogs,
  ReportRequestStatus,
  reportRequests,
  settings,
  systemHeartbeats,
  users,
} from '@/server/db/schema';
import { getEnv } from '@/server/lib/env';
import {
  AccountType,
  ApprovalLinkScope,
  ApprovalStatus,
  BriefStatus,
  CalendarEventType,
  ClientStatus,
  CloudProvider,
  ConnectionStatus,
  DecisionChannel,
  GalleryClosedReason,
  GalleryCommentShortcut,
  GalleryDeadlineRule,
  GalleryDownloadStatus,
  GalleryEventKind,
  GalleryItemKind,
  GalleryMode,
  GalleryProofStatus,
  GalleryReviewerRole,
  GalleryStatus,
  GallerySubmissionChannel,
  MediaProcessingStatus,
  MediaSource,
  PostStatus,
  PostType,
  PublishStage,
  RoleName,
  SocialPlatform,
  TaskPriority,
  TaskStatus,
  UserType,
} from '@/shared/enums';
import { listTables, quoteIdent, resetDb, testDatabaseName, withDatabase } from '../../helpers/db';
import {
  createApproval,
  createApprovalLink,
  createClient,
  createCloudConnection,
  createComment,
  createGallery,
  createGalleryItem,
  createGalleryReviewer,
  createGallerySubmission,
  createInvitation,
  createMediaAsset,
  createPost,
  createSocialAccount,
  createTask,
  createUser,
} from '../../helpers/factories';

const EXPECTED_TABLES = [
  'activity_log',
  'approval_links',
  'approvals',
  'briefs',
  'calendar_events',
  'campaigns',
  'client_settings',
  'client_user',
  'clients',
  'cloud_connections',
  'comments',
  'galleries',
  'gallery_comments',
  'gallery_downloads',
  'gallery_events',
  'gallery_items',
  'gallery_reviewers',
  'gallery_selection_items',
  'gallery_submissions',
  'gallery_suggestions',
  'hashtag_sets',
  'invitations',
  'media_assets',
  'media_folders',
  'metrics_account_daily',
  'metrics_post',
  'notifications',
  'password_reset_tokens',
  'post_media',
  'post_versions',
  'posts',
  'publish_logs',
  'publishing_quotas',
  'push_subscriptions',
  'report_requests',
  'reports',
  'sessions',
  'settings',
  'social_accounts',
  'system_heartbeats',
  'tasks',
  'users',
];

/**
 * Tabelas só do webapp cujo registro aparece em URL (ESPEC-FASES-2-4 A.3: `ulidColumn` só nelas).
 * As demais tabelas novas (escolhas, sugestões, eventos) nunca saem do servidor por chave.
 */
const WEBAPP_ULID_TABLES: readonly string[] = [
  'galleries',
  'gallery_comments',
  'gallery_downloads',
  'gallery_items',
  'gallery_reviewers',
  'gallery_submissions',
];

/** Tabelas do Laravel que não existem no webapp (fila/cache no Redis, papéis no código). */
const REMOVED_TABLES = [
  'jobs',
  'job_batches',
  'failed_jobs',
  'cache',
  'cache_locks',
  'permissions',
  'roles',
  'model_has_permissions',
  'model_has_roles',
  'role_has_permissions',
];

/** Toda coluna de enum e os valores que o check precisa aceitar. */
const ENUM_COLUMNS: Array<[table: string, column: string, values: readonly string[]]> = [
  ['users', 'type', UserType.values],
  ['users', 'role', RoleName.values],
  ['invitations', 'type', UserType.values],
  ['invitations', 'role', RoleName.values],
  ['clients', 'status', ClientStatus.values],
  ['report_requests', 'status', ReportRequestStatus.values],
  ['client_user', 'role', RoleName.values],
  ['social_accounts', 'platform', SocialPlatform.values],
  ['social_accounts', 'account_type', AccountType.values],
  ['social_accounts', 'connection_status', ConnectionStatus.values],
  ['cloud_connections', 'provider', CloudProvider.values],
  ['cloud_connections', 'status', ConnectionStatus.values],
  ['media_assets', 'source', MediaSource.values],
  ['media_assets', 'processing_status', MediaProcessingStatus.values],
  ['posts', 'type', PostType.values],
  ['posts', 'status', PostStatus.values],
  ['posts', 'approval_status', ApprovalStatus.values],
  ['publish_logs', 'stage', PublishStage.values],
  ['approvals', 'status', ApprovalStatus.values],
  ['approvals', 'decided_via', DecisionChannel.values],
  ['approval_links', 'scope', ApprovalLinkScope.values],
  ['comments', 'commentable_type', ['post', 'brief']],
  ['tasks', 'priority', TaskPriority.values],
  ['tasks', 'status', TaskStatus.values],
  ['calendar_events', 'type', CalendarEventType.values],
  ['briefs', 'status', BriefStatus.values],
  // Galerias (só do webapp; ESPEC-FASES-2-4, F.3.2). `status_before_close` guarda o status de
  // antes do encerramento e aceita os mesmos valores de `status`.
  ['galleries', 'mode', GalleryMode.values],
  ['galleries', 'status', GalleryStatus.values],
  ['galleries', 'status_before_close', GalleryStatus.values],
  ['galleries', 'deadline_rule', GalleryDeadlineRule.values],
  ['galleries', 'closed_reason', GalleryClosedReason.values],
  ['gallery_items', 'kind', GalleryItemKind.values],
  ['gallery_items', 'proof_status', GalleryProofStatus.values],
  ['gallery_reviewers', 'role', GalleryReviewerRole.values],
  ['gallery_comments', 'shortcut', GalleryCommentShortcut.values],
  ['gallery_submissions', 'channel', GallerySubmissionChannel.values],
  ['gallery_events', 'kind', GalleryEventKind.values],
  ['gallery_downloads', 'status', GalleryDownloadStatus.values],
];

/**
 * Triggers que recusam UPDATE de propósito (comprovante imutável). No teste dos checks eles
 * ficam desligados dentro da transação desfeita, para o erro que chega ser o do check.
 */
const IMMUTABLE_TRIGGERS: Record<string, string> = {
  gallery_submissions: 'gallery_submissions_immutable',
};

/** Roda `fn` numa transação sempre desfeita, com o trigger de imutabilidade da tabela desligado. */
async function inRolledBackTransaction(
  table: string,
  fn: (conn: pg.PoolClient) => Promise<void>,
): Promise<void> {
  const conn = await getPool().connect();
  try {
    await conn.query('begin');
    const trigger = IMMUTABLE_TRIGGERS[table];
    if (trigger) {
      await conn.query(`alter table ${quoteIdent(table)} disable trigger ${quoteIdent(trigger)}`);
    }
    await fn(conn);
  } finally {
    await conn.query('rollback');
    conn.release();
  }
}

function pgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  while (current instanceof Error) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string') {
      return code;
    }
    current = current.cause;
  }
  return undefined;
}

async function expectPgError(promise: Promise<unknown>, code: string): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, `esperava erro ${code} do Postgres`).toBeDefined();
  expect(pgErrorCode(error)).toBe(code);
}

describe('migrations', () => {
  const freshName = `${testDatabaseName()}_fresh`;
  const adminUrl = () => getEnv().DATABASE_URL;

  async function admin<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = new pg.Client({ connectionString: adminUrl() });
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await client.end();
    }
  }

  afterAll(async () => {
    await admin((client) =>
      client.query(`DROP DATABASE IF EXISTS ${quoteIdent(freshName)} WITH (FORCE)`),
    );
  });

  it('aplicam do zero num banco vazio e uma segunda execução não muda nada', async () => {
    await admin(async (client) => {
      await client.query(`DROP DATABASE IF EXISTS ${quoteIdent(freshName)} WITH (FORCE)`);
      await client.query(`CREATE DATABASE ${quoteIdent(freshName)}`);
    });
    const freshUrl = withDatabase(adminUrl(), freshName);
    expect(await runMigrations(freshUrl)).toEqual({ applied: true });
    expect(await runMigrations(freshUrl)).toEqual({ applied: true });

    const journal = JSON.parse(
      readFileSync(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: unknown[] };
    const fresh = new pg.Client({ connectionString: freshUrl });
    await fresh.connect();
    try {
      const applied = await fresh.query(
        `select count(*)::int as total from ${quoteIdent(MIGRATIONS_SCHEMA)}.${quoteIdent(MIGRATIONS_TABLE)}`,
      );
      expect(applied.rows[0]?.total).toBe(journal.entries.length);
      const tables = await fresh.query<{ tablename: string }>(
        "select tablename from pg_tables where schemaname = 'public' order by tablename",
      );
      expect(tables.rows.map((row) => row.tablename)).toEqual(EXPECTED_TABLES);
    } finally {
      await fresh.end();
    }
  });

  it('o banco de teste (clonado do modelo) tem exatamente as tabelas de negócio', async () => {
    const tables = await listTables();
    expect(tables).toEqual(EXPECTED_TABLES);
    for (const removed of REMOVED_TABLES) {
      expect(tables).not.toContain(removed);
    }
  });

  it('todo timestamp é timestamptz', async () => {
    const { rows } = await getPool().query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
        where table_schema = 'public' and data_type = 'timestamp without time zone'`,
    );
    expect(rows).toEqual([]);
  });
});

describe('check constraints dos enums', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it.each(ENUM_COLUMNS)(
    '%s.%s aceita exatamente os valores do enum',
    async (table, column, values) => {
      const { rows } = await getPool().query<{ def: string }>(
        `select pg_get_constraintdef(oid) as def from pg_constraint
        where conrelid = $1::regclass and conname = $2 and contype = 'c'`,
        [`public.${table}`, `${table}_${column}_check`],
      );
      expect(rows, `falta o check ${table}_${column}_check`).toHaveLength(1);
      const def = rows[0]?.def ?? '';
      const accepted = [...def.matchAll(/'((?:[^']|'')*)'::text/g)].map((match) => match[1]);
      expect(accepted.sort()).toEqual([...values].sort());
    },
  );

  it('nenhuma coluna de enum ficou sem check (todos os *_check foram conferidos)', async () => {
    const { rows } = await getPool().query<{ conname: string }>(
      `select conname from pg_constraint c join pg_namespace n on n.oid = c.connamespace
        where n.nspname = 'public' and contype = 'c' order by conname`,
    );
    expect(rows.map((row) => row.conname).sort()).toEqual(
      ENUM_COLUMNS.map(([table, column]) => `${table}_${column}_check`).sort(),
    );
  });

  it('recusam valor fora do enum em toda coluna de enum', async () => {
    const db = getDb();
    const client = await createClient();
    const user = await createUser({ role: RoleName.Gestor, clients: [client] });
    const post = await createPost({ clientId: client.id });
    await createInvitation({ clientId: client.id });
    await createSocialAccount({ clientId: client.id });
    await createCloudConnection({ clientId: client.id, userId: user.id });
    await createMediaAsset({ clientId: client.id });
    await createApproval({ post });
    await createApprovalLink({ post });
    await createComment({ post });
    await createTask({ clientId: client.id });
    await db.insert(publishLogs).values({ postId: post.id, stage: PublishStage.Container });
    await db
      .insert(calendarEvents)
      .values({ clientId: client.id, title: 'Reunião de pauta', startsAt: new Date() });
    await db.insert(briefs).values({ clientId: client.id, title: 'Campanha de verão' });
    await db.insert(reportRequests).values({ clientId: client.id, periodStart: '2026-09-01' });

    const gallery = await createGallery({ clientId: client.id, state: 'published' });
    const item = await createGalleryItem({ gallery });
    const { reviewer } = await createGalleryReviewer({ gallery });
    await createGallerySubmission({ gallery, items: [item], reviewerId: reviewer.id });
    await db.insert(galleryComments).values({
      clientId: client.id,
      galleryId: gallery.id,
      itemId: item.id,
      authorName: 'Dra. Ana',
      body: 'Clarear um pouco',
    });
    await db
      .insert(galleryEvents)
      .values({ clientId: client.id, galleryId: gallery.id, kind: GalleryEventKind.Opened });
    await db.insert(galleryDownloads).values({
      clientId: client.id,
      galleryId: gallery.id,
      releaseVersion: 1,
      itemCount: 1,
      estimatedBytes: 1000,
    });

    for (const [table, column, values] of ENUM_COLUMNS) {
      const target = `${quoteIdent(table)} set ${quoteIdent(column)}`;
      await inRolledBackTransaction(table, async (conn) => {
        await expectPgError(conn.query(`update ${target} = 'valor-fora-do-enum'`), '23514');
      });
      for (const value of values) {
        // Cada valor válido passa no check (dentro de transação desfeita no fim).
        await inRolledBackTransaction(table, async (conn) => {
          const result = await conn.query(`update ${target} = $1`, [value]);
          expect(result.rowCount, `${table}.${column} = ${value}`).toBeGreaterThan(0);
        });
      }
    }
  });

  it('o Drizzle também recusa: o erro chega como violação de check', async () => {
    const client = await createClient();
    await expectPgError(
      getDb()
        .insert(posts)
        .values({
          clientId: client.id,
          type: PostType.FeedImage,
          status: 'publicado' as PostStatus,
        }),
      '23514',
    );
  });
});

describe('unicidades e chaves estrangeiras', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('toda chave estrangeira tem índice que começa por ela (o InnoDB os criava sozinho)', async () => {
    // Sem índice, todo ON DELETE CASCADE/SET NULL varre a tabela filha e as
    // consultas por FK viram varredura completa (ARQUITETURA §3.1). Índice
    // parcial não conta; FK de várias colunas compara o prefixo inteiro.
    const { rows } = await getPool().query<{ tabela: string; colunas: string }>(
      `select c.conrelid::regclass::text as tabela,
              (select string_agg(a.attname, ', ' order by k.ord)
                 from unnest(c.conkey) with ordinality as k(attnum, ord)
                 join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum) as colunas
         from pg_constraint c
        where c.contype = 'f'
          and c.connamespace = 'public'::regnamespace
          and not exists (
            select 1 from pg_index i
             where i.indrelid = c.conrelid
               and i.indpred is null
               and i.indisvalid
               and (string_to_array(i.indkey::text, ' ')::int2[])[1:array_length(c.conkey, 1)] = c.conkey
          )
        order by 1, 2`,
    );
    expect(rows).toEqual([]);
  });

  it('system_heartbeats com as colunas do Laravel: name único, last_run_at, last_duration_ms e last_message nulos, last_status com padrão "ok", timestamps (CLIENTES-048)', async () => {
    const { rows } = await getPool().query<{
      column_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      `select column_name, data_type, is_nullable, column_default
         from information_schema.columns
        where table_schema = 'public' and table_name = 'system_heartbeats'
        order by ordinal_position`,
    );
    expect(rows.map((row) => [row.column_name, row.data_type, row.is_nullable])).toEqual([
      ['id', 'bigint', 'NO'],
      ['name', 'text', 'NO'],
      ['last_run_at', 'timestamp with time zone', 'YES'],
      // `unsignedInteger` do Laravel → integer; `string(16)` → text (§3.1).
      ['last_duration_ms', 'integer', 'YES'],
      ['last_status', 'text', 'NO'],
      ['last_message', 'text', 'YES'],
      ['created_at', 'timestamp with time zone', 'NO'],
      ['updated_at', 'timestamp with time zone', 'NO'],
    ]);
    expect(rows.find((row) => row.column_name === 'last_status')?.column_default).toBe(
      "'ok'::text",
    );
    await getDb().insert(systemHeartbeats).values({ name: 'scheduler' });
    const [row] = await getDb().select().from(systemHeartbeats);
    expect(row).toMatchObject({
      name: 'scheduler',
      lastRunAt: null,
      lastDurationMs: null,
      lastStatus: 'ok',
      lastMessage: null,
    });
    await expectPgError(getDb().insert(systemHeartbeats).values({ name: 'scheduler' }), '23505');
  });

  it('e-mail é único sem diferenciar maiúsculas', async () => {
    await createUser({ email: 'ana@agencia.test' });
    await expectPgError(createUser({ email: 'Ana@Agencia.TEST' }), '23505');
  });

  it('configuração da agência (client_id nulo) existe uma vez por chave', async () => {
    const db = getDb();
    await db.insert(settings).values({ key: 'agency.name', value: 'Agência', clientId: null });
    await expectPgError(
      db.insert(settings).values({ key: 'agency.name', value: 'Outra', clientId: null }),
      '23505',
    );
    const client = await createClient();
    await db
      .insert(settings)
      .values({ key: 'agency.name', value: 'Do cliente', clientId: client.id });
  });

  it('excluir o cliente apaga os dados dele; excluir o usuário só desvincula a autoria', async () => {
    const db = getDb();
    const client = await createClient({ settings: true });
    const author = await createUser({ role: RoleName.Criador, clients: [client] });
    const post = await createPost({ clientId: client.id, createdBy: author.id });
    await createComment({ post, userId: author.id });

    await db.delete(users).where(eq(users.id, author.id));
    const [kept] = await db.select().from(posts).where(eq(posts.id, post.id));
    expect(kept?.createdBy).toBeNull();

    await getPool().query('delete from clients where id = $1', [client.id]);
    for (const table of ['posts', 'comments', 'client_settings', 'client_user']) {
      const { rows } = await getPool().query(`select count(*)::int as total from ${table}`);
      expect(rows[0]?.total, table).toBe(0);
    }
  });

  it('ulid só nas 15 tabelas dos models com HasUlidKey: NOT NULL, único no banco e gerado na criação (AUTH-087)', async () => {
    const withUlid = (Object.values(schema) as unknown[]).flatMap((value) =>
      is(value, PgTable) &&
      'ulid' in getTableColumns(value) &&
      !WEBAPP_ULID_TABLES.includes(getTableName(value))
        ? [value]
        : [],
    );
    expect(withUlid.map((table) => getTableName(table)).sort()).toEqual([
      'approval_links',
      'briefs',
      'calendar_events',
      'campaigns',
      'clients',
      'cloud_connections',
      'hashtag_sets',
      'invitations',
      'media_assets',
      'media_folders',
      'posts',
      'reports',
      'social_accounts',
      'tasks',
      'users',
    ]);
    for (const table of withUlid) {
      const name = getTableName(table);
      const column = (getTableColumns(table) as Record<string, PgColumn>).ulid;
      const first = column?.defaultFn?.();
      const second = column?.defaultFn?.();
      expect(first, name).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(second, name).not.toBe(first);

      const { rows } = await getPool().query<{ nullable: string; unique: boolean }>(
        `select c.is_nullable as nullable,
                exists (
                  select 1 from pg_index i
                  join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
                  where i.indrelid = $1::regclass and i.indisunique and i.indnatts = 1
                    and a.attname = 'ulid'
                ) as unique
           from information_schema.columns c
          where c.table_schema = current_schema() and c.table_name = $2 and c.column_name = 'ulid'`,
        [name, name],
      );
      expect(rows, name).toEqual([{ nullable: 'NO', unique: true }]);
    }
  });

  it('as tabelas só do webapp com registro em URL também têm ulid NOT NULL, único e gerado na criação (ESPEC-FASES-2-4 A.3)', async () => {
    const tables = (Object.values(schema) as unknown[]).flatMap((value) =>
      is(value, PgTable) && WEBAPP_ULID_TABLES.includes(getTableName(value)) ? [value] : [],
    );
    expect(tables.map((table) => getTableName(table)).sort()).toEqual([...WEBAPP_ULID_TABLES]);
    for (const table of tables) {
      const name = getTableName(table);
      const column = (getTableColumns(table) as Record<string, PgColumn>).ulid;
      expect(column, name).toBeDefined();
      const first = column?.defaultFn?.();
      expect(first, name).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(column?.defaultFn?.(), name).not.toBe(first);
      const { rows } = await getPool().query<{ nullable: string; unique: boolean }>(
        `select c.is_nullable as nullable,
                exists (
                  select 1 from pg_index i
                  join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
                  where i.indrelid = $1::regclass and i.indisunique and i.indnatts = 1
                    and a.attname = 'ulid'
                ) as unique
           from information_schema.columns c
          where c.table_schema = current_schema() and c.table_name = $2 and c.column_name = 'ulid'`,
        [name, name],
      );
      expect(rows, name).toEqual([{ nullable: 'NO', unique: true }]);
    }
  });

  it('o id interno é gerado pelo banco e o ulid é preenchido na criação', async () => {
    const client = await createClient();
    expect(client.id).toBeGreaterThan(0);
    expect(client.ulid).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    await expectPgError(
      getDb().execute(sql`insert into clients (id, ulid, name) values (999, 'x', 'Manual')`),
      '428C9',
    );
  });
});
