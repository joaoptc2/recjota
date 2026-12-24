import { describe, expect, it } from 'vitest';
import {
  appAccessMessage,
  DATABASE_ACCESS_TEXT,
  databaseAccessProblem,
  MIGRATE_COMMAND,
  migrateFailureMessage,
} from '@/server/db/access-errors';

/**
 * O que o migrate.js, a CLI e o posts:before-restore dizem quando o banco recusa o papel ou a
 * permissão (achados UPG-02, UPG-03 e AUD-06 da revisão do papel de runtime): sempre o que fazer
 * no Docker, nunca "erro inesperado" nem "confira a DATABASE_URL" (que no Docker não está no .env).
 */

function pgError(code: string): Error {
  return Object.assign(new Error('falha do Postgres'), { code, severity: 'FATAL' });
}

describe('falhas de acesso do papel ao banco', () => {
  it('28000 e 28P01 são o papel recusado; 42501 é a falta de permissão; o código vem também da causa (Drizzle)', () => {
    expect(databaseAccessProblem(pgError('28000'))).toBe('role');
    expect(databaseAccessProblem(pgError('28P01'))).toBe('role');
    expect(databaseAccessProblem(pgError('42501'))).toBe('permission');
    expect(databaseAccessProblem(new Error('outra', { cause: pgError('42501') }))).toBe(
      'permission',
    );
    expect(databaseAccessProblem(pgError('23505'))).toBeNull();
    expect(databaseAccessProblem(new Error('sem código'))).toBeNull();
    expect(appAccessMessage(pgError('28P01'))).toBe(DATABASE_ACCESS_TEXT.appRole);
    expect(appAccessMessage(pgError('42501'))).toBe(DATABASE_ACCESS_TEXT.appPermission);
    expect(appAccessMessage(pgError('ECONNREFUSED'))).toBeNull();
  });

  it('as mensagens do app mandam rodar o serviço migrate; a do dono, conferir a POSTGRES_PASSWORD', () => {
    expect(MIGRATE_COMMAND).toBe('docker compose run --rm --no-deps migrate');
    expect(DATABASE_ACCESS_TEXT.appRole).toContain(MIGRATE_COMMAND);
    expect(DATABASE_ACCESS_TEXT.appRole).toContain('APP_DB_PASSWORD');
    expect(DATABASE_ACCESS_TEXT.appPermission).toContain(MIGRATE_COMMAND);
    expect(DATABASE_ACCESS_TEXT.appPermission).toContain('restaurar um backup');
    expect(DATABASE_ACCESS_TEXT.ownerRole).toContain('POSTGRES_PASSWORD');
    expect(DATABASE_ACCESS_TEXT.migrateWithoutOwner).toContain(MIGRATE_COMMAND);
  });

  it('migrate.js: a mensagem depende do passo e de quem conectava', () => {
    // Web e worker (--wait-only): papel do app recusado, sem permissão ou sem as tabelas.
    expect(migrateFailureMessage('wait-app', pgError('28P01'), false)).toBe(
      DATABASE_ACCESS_TEXT.appRole,
    );
    expect(migrateFailureMessage('wait-app', pgError('42501'), false)).toBe(
      DATABASE_ACCESS_TEXT.appPermission,
    );
    expect(migrateFailureMessage('wait-app', pgError('42P01'), false)).toBe(
      DATABASE_ACCESS_TEXT.appTablesMissing,
    );
    // Serviço migrate (com MIGRATION_DATABASE_URL): o dono recusado.
    expect(migrateFailureMessage('wait-owner', pgError('28P01'), true)).toBe(
      DATABASE_ACCESS_TEXT.ownerRole,
    );
    expect(migrateFailureMessage('migrations', pgError('28000'), true)).toBe(
      DATABASE_ACCESS_TEXT.ownerRole,
    );
    // migrate.js rodado dentro do worker (sem a conexão do dono): manda usar o serviço migrate.
    expect(migrateFailureMessage('migrations', pgError('42501'), false)).toBe(
      DATABASE_ACCESS_TEXT.migrateWithoutOwner,
    );
    const generic = migrateFailureMessage('migrations', pgError('XX000'), true);
    expect(generic).toContain('docker compose ps postgres');
    expect(generic).not.toContain('DATABASE_URL');
  });
});
