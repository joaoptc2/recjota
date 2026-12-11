import { describe, expect, it } from 'vitest';
import { getPool } from '@/server/db/client';

// Tabelas da conexão e do registro de chamadas com os nomes do Laravel, para a importação ser
// coluna a coluna (INSTAGRAM-001 a INSTAGRAM-004): 2026_09_14_190200_create_social_accounts_table,
// 2026_09_21_100000_add_token_lifecycle_to_social_accounts_table,
// 2026_09_21_130000_create_publish_logs_and_container_tracking e o índice da Fase 7.

async function columns(table: string): Promise<Record<string, string>> {
  const { rows } = await getPool().query<{ column_name: string; data_type: string }>(
    `select column_name, data_type from information_schema.columns
      where table_schema = 'public' and table_name = $1 order by ordinal_position`,
    [table],
  );
  return Object.fromEntries(rows.map((row) => [row.column_name, row.data_type]));
}

async function indexes(table: string): Promise<string[]> {
  const { rows } = await getPool().query<{ indexdef: string }>(
    `select indexdef from pg_indexes where schemaname = 'public' and tablename = $1`,
    [table],
  );
  return rows.map((row) => row.indexdef.replace(/ USING btree/, '').replace(/public\./g, ''));
}

async function foreignKeys(table: string): Promise<string[]> {
  const { rows } = await getPool().query<{ fk: string }>(
    `select a.attname || ' -> ' || c.confrelid::regclass::text || ' ' ||
            case c.confdeltype when 'c' then 'cascade' when 'n' then 'set null' else c.confdeltype::text end as fk
       from pg_constraint c
       join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f' and c.conrelid = $1::regclass
      order by 1`,
    [table],
  );
  return rows.map((row) => row.fk);
}

const TS = 'timestamp with time zone';

describe('schema das contas sociais e do registro de chamadas (nomes do Laravel)', () => {
  it('social_accounts: colunas, únicos (platform, external_id) e ulid, índices e chaves', async () => {
    expect(await columns('social_accounts')).toEqual({
      id: 'bigint',
      ulid: 'text',
      client_id: 'bigint',
      platform: 'text',
      external_id: 'text',
      username: 'text',
      display_name: 'text',
      avatar_url: 'text',
      account_type: 'text',
      access_token: 'text',
      refresh_token: 'text',
      token_expires_at: TS,
      token_refreshed_at: TS,
      scopes: 'jsonb',
      connection_status: 'text',
      last_error: 'text',
      last_synced_at: TS,
      consent_given_at: TS,
      consent_given_by: 'bigint',
      created_at: TS,
      updated_at: TS,
      deleted_at: TS,
    });
    const defs = await indexes('social_accounts');
    for (const expected of [
      'CREATE UNIQUE INDEX social_accounts_platform_external_id_unique ON social_accounts (platform, external_id)',
      'CREATE INDEX social_accounts_client_id_platform_index ON social_accounts (client_id, platform)',
      'CREATE INDEX social_accounts_token_expires_at_index ON social_accounts (token_expires_at)',
      'CREATE INDEX social_accounts_connection_status_index ON social_accounts (connection_status)',
    ]) {
      expect(defs).toContain(expected);
    }
    expect(defs.some((def) => /UNIQUE INDEX .* \(ulid\)/.test(def))).toBe(true);
    expect(await foreignKeys('social_accounts')).toEqual([
      'client_id -> clients cascade',
      'consent_given_by -> users set null',
    ]);
    const { rows } = await getPool().query<{ column_default: string | null; column_name: string }>(
      `select column_name, column_default from information_schema.columns
        where table_name = 'social_accounts' and column_name in ('account_type', 'connection_status')
        order by column_name`,
    );
    expect(rows.map((row) => row.column_default)).toEqual([
      "'business'::text",
      "'connected'::text",
    ]);
  });

  it('publishing_quotas: espelho da cota com único (social_account_id, window_start)', async () => {
    expect(await columns('publishing_quotas')).toEqual({
      id: 'bigint',
      social_account_id: 'bigint',
      window_start: TS,
      used_count: 'integer',
      quota_total: 'integer',
      checked_at: TS,
      created_at: TS,
      updated_at: TS,
    });
    expect(await indexes('publishing_quotas')).toContain(
      'CREATE UNIQUE INDEX publishing_quotas_social_account_id_window_start_unique ON publishing_quotas (social_account_id, window_start)',
    );
    expect(await foreignKeys('publishing_quotas')).toEqual([
      'social_account_id -> social_accounts cascade',
    ]);
  });

  it('publish_logs: só created_at, índices (post_id, created_at) e publish_logs_created_idx', async () => {
    expect(await columns('publish_logs')).toEqual({
      id: 'bigint',
      post_id: 'bigint',
      attempt: 'smallint',
      stage: 'text',
      request: 'jsonb',
      response: 'jsonb',
      succeeded: 'boolean',
      error: 'text',
      created_at: TS,
    });
    const defs = await indexes('publish_logs');
    expect(defs).toContain(
      'CREATE INDEX publish_logs_post_id_created_at_index ON publish_logs (post_id, created_at)',
    );
    expect(defs).toContain('CREATE INDEX publish_logs_created_idx ON publish_logs (created_at)');
    expect(await foreignKeys('publish_logs')).toEqual(['post_id -> posts cascade']);
  });
});
