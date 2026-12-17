import { randomBytes } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HEAD as backupHead,
  GET as backupRoute,
} from '@/app/painel/configuracoes/backups/[arquivo]/route';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { resetEnvCache } from '@/server/lib/env';
import { ForbiddenError } from '@/server/lib/errors';
import {
  BackupNotFoundError,
  listBackups,
  openBackupDownload,
} from '@/server/modules/system/backups';
import { RoleName } from '@/shared/enums';
import { loginUrl } from '@/shared/routes';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Backups do banco em Configurações (`AgencySettings::backups()` e `BackupController` do Laravel;
 * ARQUITETURA §29): lista, allowlist, path traversal, link simbólico, 404, cabeçalhos, streaming e
 * policy, com `BACKUP_PATH` numa pasta temporária do teste.
 */

let root: string;
let backupDir: string;

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  root = await mkdtemp(path.join(tmpdir(), 'recjota-backups-'));
  backupDir = path.join(root, 'backups');
  await mkdir(backupDir);
  vi.stubEnv('BACKUP_PATH', backupDir);
  resetEnvCache();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  resetEnvCache();
  await rm(root, { recursive: true, force: true });
});

async function writeBackup(name: string, content: Buffer | string, modifiedAt: Date) {
  const file = path.join(backupDir, name);
  await writeFile(file, content);
  await utimes(file, modifiedAt, modifiedAt);
  return file;
}

async function owner() {
  return contextFor(await createUser({ role: RoleName.Owner }));
}

async function signIn(userId: number) {
  resetFakeRequest();
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

const download = (arquivo: string, method = 'GET') =>
  (method === 'HEAD' ? backupHead : backupRoute)(
    new Request(`http://localhost/painel/configuracoes/backups/${encodeURIComponent(arquivo)}`, {
      method,
    }),
    { params: Promise.resolve({ arquivo }) },
  );

describe('lista de backups', () => {
  it('do mais novo ao mais velho pela data do arquivo, no máximo 14, com o total; ignora nomes fora do formato, pastas e links simbólicos (CLIENTES-065, CLIENTES-205)', async () => {
    const base = Date.UTC(2026, 11, 1, 2, 30);
    for (let day = 0; day < 16; day += 1) {
      const stamp = `202612${String(day + 1).padStart(2, '0')}-023000`;
      await writeBackup(
        `recjota-${stamp}.sql.gz`,
        `dump ${day}`,
        new Date(base + day * 86_400_000),
      );
    }
    await writeBackup('banco-2026-12-01-023000.sql.gz', 'formato do Laravel', new Date(base));
    await writeBackup('recjota-20261299-023000.sql.gz', 'data inválida', new Date(base));
    await writeBackup('.env', 'APP_KEY=segredo', new Date(base));
    await mkdir(path.join(backupDir, 'recjota-20261231-000000.sql.gz'));
    const outside = path.join(root, 'fora.sql.gz');
    await writeFile(outside, 'arquivo fora da pasta');
    await symlink(outside, path.join(backupDir, 'recjota-20261230-000000.sql.gz'));

    const read = await listBackups(await owner());
    if (read.status !== 'ok') throw new Error(`lista: ${read.status}`);
    expect(read.total).toBe(16);
    expect(read.files).toHaveLength(14);
    expect(read.files[0]).toMatchObject({ name: 'recjota-20261216-023000.sql.gz', bytes: 7 });
    expect(read.files[0]?.modifiedAt.toISOString()).toBe('2026-12-16T02:30:00.000Z');
    expect(read.files.at(-1)?.name).toBe('recjota-20261203-023000.sql.gz');
    expect(read.files.map((file) => file.name)).not.toContain('recjota-20261230-000000.sql.gz');
  });

  it('pasta ainda não criada → "missing"; caminho ilegível (arquivo no lugar da pasta) → "unreadable" com o código, nunca exceção', async () => {
    const ctx = await owner();
    vi.stubEnv('BACKUP_PATH', path.join(root, 'nao-existe'));
    resetEnvCache();
    expect(await listBackups(ctx)).toEqual({ status: 'missing' });

    const file = path.join(root, 'arquivo');
    await writeFile(file, 'x');
    vi.stubEnv('BACKUP_PATH', file);
    resetEnvCache();
    expect(await listBackups(ctx)).toEqual({ status: 'unreadable', reason: 'ENOTDIR' });
  });

  it('só quem administra as configurações (viewAny em Setting): gestor e criador → 403', async () => {
    const client = await createClient();
    for (const role of [RoleName.Gestor, RoleName.Criador]) {
      const ctx = await contextFor(await createUser({ role, clients: [client] }));
      await expect(listBackups(ctx)).rejects.toBeInstanceOf(ForbiddenError);
    }
    const admin = await contextFor(await createUser({ role: RoleName.Admin }));
    expect(await listBackups(admin)).toMatchObject({ status: 'ok', total: 0, files: [] });
  });
});

describe('download do backup (GET /painel/configuracoes/backups/<arquivo>)', () => {
  it('owner baixa em stream: application/gzip, anexo com o nome do arquivo, private no-store; HEAD só os cabeçalhos (CLIENTES-067, CLIENTES-242)', async () => {
    const content = randomBytes(300 * 1024);
    const name = 'recjota-20261210-023000.sql.gz';
    await writeBackup(name, content, new Date('2026-12-10T02:30:00Z'));
    const user = await createUser({ role: RoleName.Owner });
    await signIn(user.id);

    const response = await download(name);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/gzip');
    expect(response.headers.get('content-length')).toBe(String(content.length));
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="${name}"; filename*=UTF-8''${name}`,
    );
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('last-modified')).toBe('Thu, 10 Dec 2026 02:30:00 GMT');
    // Corpo em stream: chega em pedaços e bate byte a byte com o arquivo.
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error('sem corpo');
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    expect(chunks.length).toBeGreaterThan(1);
    expect(Buffer.concat(chunks).equals(content)).toBe(true);

    const head = await download(name, 'HEAD');
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();
    expect(head.headers.get('content-length')).toBe(String(content.length));
  });

  it('backup vazio (0 byte): 200 sem corpo e o arquivo fechado na hora — nenhum descritor fica aberto a cada download (sem esperar o coletor de lixo)', async () => {
    const name = 'recjota-20261210-023000.sql.gz';
    const file = await writeBackup(name, Buffer.alloc(0), new Date('2026-12-10T02:30:00Z'));
    const user = await createUser({ role: RoleName.Owner });
    await signIn(user.id);
    const openDescriptors = async () => {
      let count = 0;
      for (const fd of await readdir('/proc/self/fd')) {
        const target = await readlink(`/proc/self/fd/${fd}`).catch(() => '');
        if (target === file) count += 1;
      }
      return count;
    };
    for (let i = 0; i < 3; i += 1) {
      const response = await download(name);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-length')).toBe('0');
      expect(await response.arrayBuffer()).toHaveProperty('byteLength', 0);
    }
    expect(await openDescriptors()).toBe(0);
  });

  it('nome fora da allowlist, path traversal, data inválida, NUL ou inexistente → 404 com a mensagem do Laravel (CLIENTES-106, CLIENTES-206)', async () => {
    await writeFile(path.join(root, '.env'), 'APP_KEY=segredo');
    await writeBackup('banco-2026-12-10-023000.sql.gz', 'formato Laravel', new Date());
    const user = await createUser({ role: RoleName.Owner });
    await signIn(user.id);
    for (const name of [
      '..%2F.env',
      '../.env',
      '..\\.env',
      '/etc/passwd',
      'banco-2026-12-10-023000.sql.gz',
      'recjota-20261301-000000.sql.gz',
      'recjota-20261210-023000.sql.gz\u0000.txt',
      'recjota-20261210-023000.sql.gz/',
      'recjota-20261210-023000.sql.gz',
    ]) {
      const response = await download(name);
      expect(response.status, name).toBe(404);
      const html = await response.text();
      expect(html).toContain('Este backup não existe mais no servidor.');
      expect(html).not.toContain('APP_KEY');
    }
  });

  it('link simbólico com nome válido (para fora ou para dentro da pasta) e pasta com nome de backup → 404; BACKUP_PATH que é ele próprio um link funciona', async () => {
    const outside = path.join(root, 'segredo.sql.gz');
    await writeFile(outside, 'conteúdo de fora');
    await symlink(outside, path.join(backupDir, 'recjota-20261210-023000.sql.gz'));
    const real = await writeBackup('recjota-20261209-023000.sql.gz', 'dump', new Date());
    await symlink(real, path.join(backupDir, 'recjota-20261208-023000.sql.gz'));
    await mkdir(path.join(backupDir, 'recjota-20261207-023000.sql.gz'));
    const ctx = await owner();
    for (const name of [
      'recjota-20261210-023000.sql.gz',
      'recjota-20261208-023000.sql.gz',
      'recjota-20261207-023000.sql.gz',
    ]) {
      await expect(openBackupDownload(ctx, name)).rejects.toBeInstanceOf(BackupNotFoundError);
    }
    const linkedRoot = path.join(root, 'atalho');
    await symlink(backupDir, linkedRoot);
    vi.stubEnv('BACKUP_PATH', linkedRoot);
    resetEnvCache();
    const opened = await openBackupDownload(ctx, 'recjota-20261209-023000.sql.gz');
    expect(opened.size).toBe(4);
    await opened.close();
  });

  it('gestor e criador → 403 antes de olhar o nome; usuário do cliente vai para o portal; sem sessão vai ao login voltando para cá (CLIENTES-206, AUTH-090, AUTH-281)', async () => {
    const name = 'recjota-20261210-023000.sql.gz';
    await writeBackup(name, 'dump', new Date());
    const client = await createClient();
    for (const role of [RoleName.Gestor, RoleName.Criador]) {
      const user = await createUser({ role, clients: [client] });
      await signIn(user.id);
      for (const target of [name, '../.env', 'nao-existe']) {
        const response = await download(target);
        expect(response.status, `${role} ${target}`).toBe(403);
        expect(await response.text()).not.toContain('Este backup não existe');
      }
    }
    const clientAdmin = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await signIn(clientAdmin.id);
    const portal = await download(name);
    expect(portal.status).toBe(302);
    expect(portal.headers.get('location')).toBe('/portal');

    resetFakeRequest();
    const anonymous = await download(name);
    expect(anonymous.status).toBe(302);
    expect(anonymous.headers.get('location')).toBe(
      loginUrl(`/painel/configuracoes/backups/${name}`),
    );
  });

  it('pasta dos backups ilegível → 503 com o que conferir, nunca 500', async () => {
    const file = path.join(root, 'arquivo');
    await writeFile(file, 'x');
    vi.stubEnv('BACKUP_PATH', file);
    resetEnvCache();
    const user = await createUser({ role: RoleName.Admin });
    await signIn(user.id);
    const response = await download('recjota-20261210-023000.sql.gz');
    expect(response.status).toBe(503);
    const html = await response.text();
    expect(html).toContain('Backups indisponíveis agora');
    expect(html).toContain('docker compose ps backup');
  });
});
