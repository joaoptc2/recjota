import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gunzipSync } from 'node:zlib';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getEnv } from '@/server/lib/env';
import { parseBackupFilename } from '@/shared/rules/system-health';
import { resetDb } from '../../helpers/db';
import { createClient } from '../../helpers/factories';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const SCRIPT = path.join(root, 'docker', 'backup.sh');
const COMPOSE = readFileSync(path.join(root, 'docker-compose.yml'), 'utf8');

/**
 * O `docker/backup.sh` de verdade (o serviço `backup` do compose; `BackupDatabase` e
 * `test_backup_gera_dump_gzip_restauravel_e_aplica_a_retencao` do Laravel; ARQUITETURA §29),
 * rodado com `pg_dump` contra o banco do teste: nome que a tela aceita, dump restaurável,
 * retenção de 14 dias e falha sem arquivo parcial. E o que o compose promete do backup e do
 * healthcheck.
 */

let dir: string;

function pgEnv(database?: string): NodeJS.ProcessEnv {
  const url = new URL(getEnv().DATABASE_URL);
  return {
    NODE_ENV: 'test',
    PATH: process.env.PATH,
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: database ?? url.pathname.slice(1),
    BACKUP_DIR: dir,
    BACKUP_RETENTION_DAYS: '14',
  };
}

beforeEach(async () => {
  await resetDb();
  dir = await mkdtemp(path.join(tmpdir(), 'recjota-backup-sh-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const DAY = 86_400_000;

async function oldFile(name: string, ageDays: number) {
  const file = path.join(dir, name);
  await writeFile(file, 'antigo');
  const when = new Date(Date.now() - ageDays * DAY);
  await utimes(file, when, when);
}

describe('docker/backup.sh', () => {
  it('"once" grava recjota-AAAAMMDD-HHMMSS.sql.gz que a tela aceita, com um dump que restaura em banco vazio, e apaga só os backups com mais de 14 dias (CLIENTES-061, CLIENTES-063, CLIENTES-241)', async () => {
    await createClient({ name: 'Padaria O\'Brien "Central"' });
    await oldFile('recjota-20200101-023000.sql.gz', 15);
    await oldFile('recjota-20200102-023000.sql.gz', 13);
    await oldFile('outro-arquivo.sql.gz', 30);

    const { stdout } = await run('sh', [SCRIPT, 'once'], { env: pgEnv(), timeout: 60_000 });
    expect(stdout).toContain('Backup concluído');
    expect(stdout).toContain('Removido por retenção');

    const files = (await readdir(dir)).sort();
    expect(files).not.toContain('recjota-20200101-023000.sql.gz');
    expect(files).toContain('recjota-20200102-023000.sql.gz');
    expect(files).toContain('outro-arquivo.sql.gz');
    const created = files.filter(
      (name) => parseBackupFilename(name) !== null && !name.startsWith('recjota-2020'),
    );
    expect(created).toHaveLength(1);
    expect(files.some((name) => name.endsWith('.partial'))).toBe(false);
    const dump = gunzipSync(readFileSync(path.join(dir, created[0] ?? ''))).toString('utf8');
    expect(dump).toContain('CREATE TABLE public.clients');
    expect(dump).toContain('Padaria O\'Brien "Central"');

    // Restaura num banco vazio e o cliente volta.
    const admin = new pg.Client({ connectionString: getEnv().DATABASE_URL });
    await admin.connect();
    const restored = `${new URL(getEnv().DATABASE_URL).pathname.slice(1)}_restore`;
    try {
      await admin.query(`drop database if exists "${restored}"`);
      await admin.query(`create database "${restored}"`);
      const restore = execFile('psql', ['-v', 'ON_ERROR_STOP=1', '-q'], { env: pgEnv(restored) });
      restore.stdin?.end(dump);
      await new Promise<void>((resolve, reject) => {
        restore.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`psql ${code}`))));
      });
      const check = new pg.Client({
        connectionString: getEnv().DATABASE_URL.replace(/\/[^/?]+(\?|$)/, `/${restored}$1`),
      });
      await check.connect();
      try {
        const { rows } = await check.query<{ name: string }>('select name from clients');
        expect(rows.map((row) => row.name)).toEqual(['Padaria O\'Brien "Central"']);
      } finally {
        await check.end();
      }
    } finally {
      await admin.query(`drop database if exists "${restored}" with (force)`);
      await admin.end();
    }
  });

  it('restaurar um backup de antes de uma migration nova (DEPLOY.md 8.4, também na volta de versão do 10.3): por cima do banco atual o psql para no meio (a tabela nova referencia uma antiga e o DROP do dump não a conhece); no banco apagado e recriado ele volta inteiro e a tabela nova some', async () => {
    await createClient({ name: 'Padaria de antes da atualização' });
    await run('sh', [SCRIPT, 'once'], { env: pgEnv(), timeout: 60_000 });
    const [file] = (await readdir(dir)).filter((name) => parseBackupFilename(name) !== null);
    const dump = gunzipSync(readFileSync(path.join(dir, file ?? '')));
    const restored = `${new URL(getEnv().DATABASE_URL).pathname.slice(1)}_volta`;
    const admin = new pg.Client({ connectionString: getEnv().DATABASE_URL });
    await admin.connect();
    const recreate = async () => {
      await admin.query(`drop database if exists "${restored}" with (force)`);
      await admin.query(`create database "${restored}"`);
    };
    const psql = async (database: string) => {
      const child = execFile('psql', ['-q', '-v', 'ON_ERROR_STOP=1'], { env: pgEnv(database) });
      let stderr = '';
      child.stderr?.on('data', (chunk) => {
        stderr += String(chunk);
      });
      // Quando o psql para no meio (ON_ERROR_STOP), o resto do dump não tem mais quem leia e a
      // escrita termina em EPIPE: é o esperado no caso "por cima" (com as tabelas das galerias o
      // dump passou do buffer do pipe). Outro erro de escrita falha o teste.
      let stdinError: NodeJS.ErrnoException | null = null;
      child.stdin?.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE') {
          stdinError = error;
        }
      });
      child.stdin?.end(dump);
      const code = await new Promise<number | null>((resolve) => child.on('exit', resolve));
      if (stdinError !== null) {
        throw stdinError;
      }
      return { code, stderr };
    };
    const query = async (sql: string) => {
      const client = new pg.Client({
        connectionString: getEnv().DATABASE_URL.replace(/\/[^/?]+(\?|$)/, `/${restored}$1`),
      });
      await client.connect();
      try {
        return (await client.query(sql)).rows;
      } finally {
        await client.end();
      }
    };
    try {
      // O banco na versão de antes, e depois a atualização com uma migration nova que referencia
      // tabelas antigas (como a 0007_report_requests, que aponta para clients e users).
      await recreate();
      expect((await psql(restored)).code).toBe(0);
      await query(
        'create table zz_tabela_nova (id bigserial primary key, client_id bigint references clients(id), user_id bigint references users(id))',
      );
      // Por cima: o psql para no meio (o DEPLOY.md não faz assim).
      const over = await psql(restored);
      expect(over.code).not.toBe(0);
      expect(over.stderr).toMatch(/cannot drop constraint \w+_pkey/);
      // Recriado, como o DEPLOY.md manda: volta inteiro, e a tabela da versão nova some.
      await recreate();
      const fresh = await psql(restored);
      expect(fresh.code, fresh.stderr).toBe(0);
      expect(await query("select to_regclass('public.zz_tabela_nova') as nova")).toEqual([
        { nova: null },
      ]);
      expect((await query('select name from clients')).map((row) => row.name)).toEqual([
        'Padaria de antes da atualização',
      ]);
    } finally {
      await admin.query(`drop database if exists "${restored}" with (force)`);
      await admin.end();
    }
  });

  it('falha do pg_dump: sai com erro, não deixa arquivo parcial, não roda a retenção e diz o que conferir (CLIENTES-062, CLIENTES-107, CLIENTES-291)', async () => {
    await oldFile('recjota-20200101-023000.sql.gz', 30);
    const env = { ...pgEnv(), PGPORT: '1' };
    const failure = await run('sh', [SCRIPT, 'once'], { env, timeout: 30_000 }).then(
      () => null,
      (error: { code?: number; stdout?: string }) => error,
    );
    expect(failure?.code).not.toBe(0);
    expect(failure?.stdout).toContain('ERRO: pg_dump falhou. Confira se o Postgres está no ar');
    // O backup velho continua: a retenção só roda depois de um dump bem-sucedido.
    expect(await readdir(dir)).toEqual(['recjota-20200101-023000.sql.gz']);
  });

  it('o compose agenda o backup às 02:30 UTC com 14 dias, monta a pasta só leitura no web e o healthcheck do Docker usa a verificação de vida (CLIENTES-168)', () => {
    // A interpolação do compose ("${VAR:-padrão}"), não um template do JavaScript.
    expect(COMPOSE).toContain(['BACKUP_TIME: $', '{BACKUP_TIME:-02:30}'].join(''));
    expect(COMPOSE).toContain(['BACKUP_RETENTION_DAYS: $', '{BACKUP_RETENTION_DAYS:-14}'].join(''));
    expect(COMPOSE).toContain('- backups:/data/backups:ro');
    expect(COMPOSE).toContain('BACKUP_PATH: /data/backups');
    expect(COMPOSE).toContain("fetch('http://127.0.0.1:3000/api/health/live')");
    expect(COMPOSE).not.toContain("fetch('http://127.0.0.1:3000/api/health')");
  });
});
