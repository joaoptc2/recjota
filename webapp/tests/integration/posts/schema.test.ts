import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';

/**
 * Tabelas `posts`, `post_media`, `post_versions` e `hashtag_sets` no Postgres
 * (POSTS-001 a POSTS-005, POSTS-084): colunas, padrões, nulidade, índices e
 * o que acontece com os filhos quando o pai some — conferido no banco de
 * verdade, como as migrations do Laravel definem.
 */

interface ColumnInfo extends Record<string, unknown> {
  column_name: string;
  data_type: string;
  is_nullable: 'YES' | 'NO';
  column_default: string | null;
}

async function columns(table: string): Promise<Map<string, ColumnInfo>> {
  const result = await getDb().execute<ColumnInfo>(
    sql`select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = 'public' and table_name = ${table}`,
  );
  return new Map(result.rows.map((row) => [row.column_name, row]));
}

async function indexes(table: string): Promise<Map<string, string>> {
  const result = await getDb().execute<{ indexname: string; indexdef: string }>(
    sql`select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = ${table}`,
  );
  return new Map(result.rows.map((row) => [row.indexname, row.indexdef]));
}

async function deleteRules(table: string): Promise<Record<string, string>> {
  const result = await getDb().execute<{ column_name: string; delete_rule: string }>(sql`
    select kcu.column_name, rc.delete_rule
    from information_schema.referential_constraints rc
    join information_schema.key_column_usage kcu on kcu.constraint_name = rc.constraint_name
    where kcu.table_name = ${table}`);
  return Object.fromEntries(result.rows.map((row) => [row.column_name, row.delete_rule]));
}

describe('schema dos posts (POSTS-001 a POSTS-005, POSTS-084)', () => {
  it('posts: colunas, tipos, padrões e nulidade (POSTS-001, POSTS-002, POSTS-008)', async () => {
    const cols = await columns('posts');
    const expectations: Array<[string, string, 'YES' | 'NO', RegExp | null]> = [
      ['id', 'bigint', 'NO', null],
      ['ulid', 'text', 'NO', null],
      ['client_id', 'bigint', 'NO', null],
      ['social_account_id', 'bigint', 'YES', null],
      ['campaign_id', 'bigint', 'YES', null],
      ['created_by', 'bigint', 'YES', null],
      ['sibling_group_id', 'bigint', 'YES', null],
      ['type', 'text', 'NO', null],
      ['caption', 'text', 'YES', null],
      ['first_comment', 'text', 'YES', null],
      ['scheduled_at', 'timestamp with time zone', 'YES', null],
      ['published_at', 'timestamp with time zone', 'YES', null],
      ['status', 'text', 'NO', /'draft'/],
      ['approval_status', 'text', 'NO', /'pending'/],
      ['external_post_id', 'text', 'YES', null],
      ['external_permalink', 'text', 'YES', null],
      ['external_container_id', 'text', 'YES', null],
      ['container_created_at', 'timestamp with time zone', 'YES', null],
      ['container_next_check_at', 'timestamp with time zone', 'YES', null],
      ['publish_meta', 'jsonb', 'YES', null],
      ['publish_attempts', 'smallint', 'NO', /^0$/],
      ['next_attempt_at', 'timestamp with time zone', 'YES', null],
      ['last_error', 'text', 'YES', null],
      ['last_error_is_permanent', 'boolean', 'NO', /false/],
      ['locked_at', 'timestamp with time zone', 'YES', null],
      ['locked_by', 'bigint', 'YES', null],
      ['current_version', 'integer', 'NO', /^1$/],
      ['approved_version', 'integer', 'YES', null],
      // Token de concorrência (não existe no Laravel; o trigger o soma a cada UPDATE, B-06).
      ['lock_version', 'integer', 'NO', /^0$/],
      // Tema da pauta que originou o post (ESPEC-FASE-5, frente A; migration 0018; só do webapp).
      ['content_idea_id', 'bigint', 'YES', null],
      ['created_at', 'timestamp with time zone', 'NO', null],
      ['updated_at', 'timestamp with time zone', 'NO', null],
      ['deleted_at', 'timestamp with time zone', 'YES', null],
    ];
    for (const [name, type, nullable, defaultValue] of expectations) {
      const column = cols.get(name);
      expect(column, name).toBeDefined();
      expect(column?.data_type, name).toBe(type);
      expect(column?.is_nullable, name).toBe(nullable);
      if (defaultValue !== null) {
        expect(column?.column_default ?? '', name).toMatch(defaultValue);
      }
    }
    expect(cols.size).toBe(expectations.length);
  });

  it('posts: o trigger posts_bump_lock_version roda antes de cada UPDATE, linha a linha (B-06 a B-08)', async () => {
    const result = await getDb().execute<{ tgname: string; definition: string }>(sql`
      select t.tgname, pg_get_triggerdef(t.oid) as definition
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      where c.relname = 'posts' and not t.tgisinternal`);
    expect(result.rows.map((row) => row.tgname)).toEqual(['posts_bump_lock_version']);
    expect(result.rows[0]?.definition).toContain('BEFORE UPDATE ON public.posts FOR EACH ROW');
  });

  it('posts: índices do Laravel, cada par só uma vez, e as chaves estrangeiras (POSTS-003)', async () => {
    const found = await indexes('posts');
    for (const name of [
      'posts_ulid_unique',
      'posts_client_id_scheduled_at_index',
      'posts_status_scheduled_at_index',
      'posts_social_account_id_published_at_index',
      'posts_client_id_approval_status_index',
      'posts_retry_due_idx',
      'posts_container_check_idx',
      'posts_client_published_idx',
      'posts_status_published_idx',
    ]) {
      expect(found.has(name), name).toBe(true);
    }
    expect(found.get('posts_retry_due_idx')).toContain('(status, next_attempt_at)');
    const retryLike = [...found.values()].filter((def) =>
      def.includes('(status, next_attempt_at)'),
    );
    expect(retryLike).toHaveLength(1);
    expect(await deleteRules('posts')).toMatchObject({
      client_id: 'CASCADE',
      social_account_id: 'SET NULL',
      campaign_id: 'SET NULL',
      created_by: 'SET NULL',
      sibling_group_id: 'SET NULL',
      locked_by: 'SET NULL',
    });
  });

  it('post_media: posição, texto alternativo, capa e único (post_id, position) (POSTS-004)', async () => {
    const cols = await columns('post_media');
    expect([...cols.keys()].sort()).toEqual(
      [
        'id',
        'post_id',
        'media_asset_id',
        'position',
        'alt_text',
        'thumbnail_offset_ms',
        'cover_path',
        'created_at',
        'updated_at',
      ].sort(),
    );
    expect(cols.get('position')?.column_default).toBe('0');
    expect(await indexes('post_media')).toSatisfy((found: Map<string, string>) =>
      (found.get('post_media_post_id_position_unique') ?? '').includes('(post_id, "position")'),
    );
    expect(await deleteRules('post_media')).toMatchObject({
      post_id: 'CASCADE',
      media_asset_id: 'CASCADE',
    });
  });

  it('post_versions: só created_at, snapshot jsonb e único (post_id, version) (POSTS-005)', async () => {
    const cols = await columns('post_versions');
    expect([...cols.keys()].sort()).toEqual(
      ['id', 'post_id', 'version', 'snapshot', 'change_summary', 'created_by', 'created_at'].sort(),
    );
    expect(cols.get('snapshot')?.data_type).toBe('jsonb');
    expect((await indexes('post_versions')).has('post_versions_post_id_version_unique')).toBe(true);
    expect(await deleteRules('post_versions')).toMatchObject({
      post_id: 'CASCADE',
      created_by: 'SET NULL',
    });
  });

  it('hashtag_sets: ulid, hashtags jsonb e índice (client_id, name) (POSTS-084)', async () => {
    const cols = await columns('hashtag_sets');
    expect([...cols.keys()].sort()).toEqual(
      [
        'id',
        'ulid',
        'client_id',
        'name',
        'hashtags',
        'created_by',
        'created_at',
        'updated_at',
      ].sort(),
    );
    expect(cols.get('hashtags')?.data_type).toBe('jsonb');
    expect((await indexes('hashtag_sets')).get('hashtag_sets_client_id_name_index')).toContain(
      '(client_id, name)',
    );
    expect(await deleteRules('hashtag_sets')).toMatchObject({ client_id: 'CASCADE' });
  });
});
