import 'server-only';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

/** Pasta das migrations geradas pelo drizzle-kit (`npm run db:generate`). */
export const MIGRATIONS_FOLDER = path.resolve(process.env.MIGRATIONS_PATH ?? 'drizzle');
/** Onde o Drizzle registra as migrations aplicadas (fora do schema public). */
export const MIGRATIONS_SCHEMA = 'drizzle';
export const MIGRATIONS_TABLE = '__drizzle_migrations';

export interface MigrationResult {
  applied: boolean;
  reason?: 'no_migrations';
}

/** `true` se existe ao menos uma migration gerada. */
export function hasMigrations(folder: string = MIGRATIONS_FOLDER): boolean {
  return existsSync(path.join(folder, 'meta', '_journal.json'));
}

/**
 * Aplica as migrations pendentes num banco, com conexão própria (não usa o
 * pool da aplicação). Idempotente.
 */
export async function runMigrations(
  databaseUrl: string,
  folder: string = MIGRATIONS_FOLDER,
): Promise<MigrationResult> {
  if (!hasMigrations(folder)) {
    return { applied: false, reason: 'no_migrations' };
  }
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await migrate(drizzle({ client }), {
      migrationsFolder: folder,
      migrationsSchema: MIGRATIONS_SCHEMA,
      migrationsTable: MIGRATIONS_TABLE,
    });
    return { applied: true };
  } finally {
    await client.end();
  }
}
