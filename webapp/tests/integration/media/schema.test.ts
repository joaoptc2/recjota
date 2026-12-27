import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { activityLog, mediaAssets } from '@/server/db/schema';
import { deleteMediaAsset } from '@/server/modules/media/actions/delete-media';
import { createMediaFolder } from '@/server/modules/media/actions/folders';
import { RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import { createClient, createMediaAsset, createUser } from '../../helpers/factories';
import { setupTemporaryStorage } from '../../helpers/media';

setupTemporaryStorage('rj-midia-schema-');

/**
 * Tabelas da biblioteca conferidas no banco de verdade contra as migrations
 * do Laravel (`2026_09_14_190300_create_media_tables.php` e a de posts):
 * colunas, nulos, padrões, índices (não únicos) e o que acontece na
 * exclusão (cascade / set null).
 */

type Column = {
  column_name: string;
  data_type: string;
  is_nullable: 'YES' | 'NO';
  column_default: string | null;
};

async function columns(table: string): Promise<Map<string, Column>> {
  const result = await getDb().execute<Column>(
    sql`select column_name, data_type, is_nullable, column_default
        from information_schema.columns where table_schema = 'public' and table_name = ${table}`,
  );
  return new Map(result.rows.map((row) => [row.column_name, row]));
}

async function indexes(table: string): Promise<string[]> {
  const result = await getDb().execute<{ indexdef: string }>(
    sql`select indexdef from pg_indexes where schemaname = 'public' and tablename = ${table}`,
  );
  return result.rows.map((row) => row.indexdef);
}

async function foreignKeys(table: string): Promise<string[]> {
  const result = await getDb().execute<{ def: string }>(
    sql`select pg_get_constraintdef(oid) as def from pg_constraint
        where conrelid = ${table}::regclass and contype = 'f'`,
  );
  return result.rows.map((row) => row.def).sort();
}

function shape(map: Map<string, Column>, name: string) {
  const column = map.get(name);
  if (column === undefined) {
    throw new Error(`coluna ${name} não existe`);
  }
  return { type: column.data_type, nullable: column.is_nullable === 'YES' };
}

describe('schema da biblioteca', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('media_assets: colunas do Laravel, soft delete, índices não únicos e exclusão (MIDIA-001)', async () => {
    const cols = await columns('media_assets');
    expect(shape(cols, 'ulid')).toEqual({ type: 'text', nullable: false });
    expect(shape(cols, 'client_id')).toEqual({ type: 'bigint', nullable: false });
    for (const name of ['uploaded_by', 'folder_id', 'external_account_id']) {
      expect(shape(cols, name)).toEqual({ type: 'bigint', nullable: true });
    }
    expect(shape(cols, 'source')).toEqual({ type: 'text', nullable: false });
    expect(cols.get('source')?.column_default).toBe("'upload'::text");
    expect(shape(cols, 'filename')).toEqual({ type: 'text', nullable: false });
    for (const name of [
      'external_file_id',
      'mime_type',
      'checksum',
      'local_path',
      'local_thumb_path',
      'local_preview_path',
      'public_temp_path',
    ]) {
      expect(shape(cols, name), name).toEqual({ type: 'text', nullable: true });
    }
    expect(shape(cols, 'size_bytes')).toEqual({ type: 'bigint', nullable: true });
    for (const name of ['width', 'height', 'duration_ms']) {
      expect(shape(cols, name), name).toEqual({ type: 'integer', nullable: true });
    }
    expect(shape(cols, 'tags')).toEqual({ type: 'jsonb', nullable: true });
    for (const name of ['public_temp_expires_at', 'deleted_at']) {
      expect(shape(cols, name), name).toEqual({
        type: 'timestamp with time zone',
        nullable: true,
      });
    }

    const defs = await indexes('media_assets');
    const find = (fragment: string) => defs.find((def) => def.includes(fragment));
    expect(find('(client_id, created_at)')).toMatch(/^CREATE INDEX/);
    // Duplicata por checksum não é índice único (a produção pode ter duplicatas, MIDIA-399).
    expect(find('(client_id, checksum)')).toMatch(/^CREATE INDEX/);
    expect(find('(public_temp_expires_at)')).toMatch(/^CREATE INDEX/);
    expect(find('(ulid)')).toMatch(/^CREATE UNIQUE INDEX/);

    expect(await foreignKeys('media_assets')).toEqual([
      'FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE',
      'FOREIGN KEY (external_account_id) REFERENCES cloud_connections(id) ON DELETE SET NULL',
      'FOREIGN KEY (folder_id) REFERENCES media_folders(id) ON DELETE SET NULL',
      // Só do webapp (ESPEC-FASE-5): item do pedido de material (0018) e quem marcou a presença de
      // paciente (0020).
      'FOREIGN KEY (material_request_item_id) REFERENCES material_request_items(id) ON DELETE SET NULL',
      'FOREIGN KEY (patient_presence_set_by) REFERENCES users(id) ON DELETE SET NULL',
      'FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL',
    ]);
  });

  it('media_folders (hierárquica, cascade) e post_media (posição única por post) (MIDIA-003, MIDIA-005)', async () => {
    const folders = await columns('media_folders');
    expect(shape(folders, 'parent_id')).toEqual({ type: 'bigint', nullable: true });
    expect(shape(folders, 'name')).toEqual({ type: 'text', nullable: false });
    expect(shape(folders, 'path')).toEqual({ type: 'text', nullable: false });
    expect(
      (await indexes('media_folders')).some((def) => def.includes('(client_id, parent_id)')),
    ).toBe(true);
    expect(await foreignKeys('media_folders')).toEqual([
      'FOREIGN KEY (client_id) REFERENCES clients(id) ON DELETE CASCADE',
      'FOREIGN KEY (parent_id) REFERENCES media_folders(id) ON DELETE CASCADE',
    ]);

    const pivot = await columns('post_media');
    expect(shape(pivot, 'position')).toEqual({ type: 'smallint', nullable: false });
    expect(pivot.get('position')?.column_default).toBe('0');
    for (const name of ['alt_text', 'cover_path']) {
      expect(shape(pivot, name)).toEqual({ type: 'text', nullable: true });
    }
    expect(shape(pivot, 'thumbnail_offset_ms')).toEqual({ type: 'integer', nullable: true });
    expect(
      (await indexes('post_media')).find((def) => def.includes('(post_id, "position")')),
    ).toMatch(/^CREATE UNIQUE INDEX/);
    expect(await foreignKeys('post_media')).toEqual([
      'FOREIGN KEY (media_asset_id) REFERENCES media_assets(id) ON DELETE CASCADE',
      'FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE',
    ]);
  });

  it('cloud_connections: cliente anulável (conexão da agência), tokens em texto cifrado, sem índice único por conta (MIDIA-004)', async () => {
    const cols = await columns('cloud_connections');
    expect(shape(cols, 'client_id')).toEqual({ type: 'bigint', nullable: true });
    expect(shape(cols, 'user_id')).toEqual({ type: 'bigint', nullable: false });
    for (const name of ['access_token', 'refresh_token', 'last_error', 'root_folder_id']) {
      expect(shape(cols, name), name).toEqual({ type: 'text', nullable: true });
    }
    expect(cols.get('status')?.column_default).toBe("'connected'::text");
    expect(shape(cols, 'scopes')).toEqual({ type: 'jsonb', nullable: true });
    const defs = await indexes('cloud_connections');
    expect(defs.find((def) => def.includes('(client_id, provider)'))).toMatch(/^CREATE INDEX/);
    expect(defs.find((def) => def.includes('(provider, account_id)'))).toMatch(/^CREATE INDEX/);
  });

  it('leitura tipada: tamanho, dimensões e duração como número; tags como lista (MIDIA-002)', async () => {
    const asset = await createMediaAsset({ tags: ['verão', 'promo'], kind: 'video' });
    const [row] = await getDb().select().from(mediaAssets).where(eq(mediaAssets.id, asset.id));
    expect(row?.sizeBytes).toBe(20_000_000);
    expect(row?.width).toBe(1080);
    expect(row?.durationMs).toBe(30_000);
    expect(row?.tags).toEqual(['verão', 'promo']);
    expect(row?.source).toBe('upload');
    expect(row?.publicTempExpiresAt).toBeNull();
  });

  it('mídia e pasta não são auditadas: criar pasta e excluir mídia não gravam activity_log (MIDIA-344)', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const ctx = await contextFor(gestor);
    const asset = await createMediaAsset({ clientId: client.id });
    await createMediaFolder(ctx, { clientUlid: client.ulid, parentUlid: null, name: 'Pasta' });
    await deleteMediaAsset(ctx, asset.ulid);
    expect(await getDb().select().from(activityLog)).toEqual([]);
  });
});
