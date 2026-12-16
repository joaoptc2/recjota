import { execFile, execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getQueue, JobName, QUEUE_NAMES, QueueName } from '@/server/jobs/queues';
import { CLI_TEXT } from '@/server/modules/cli/commands';
import { resetDb, resetRedis } from '../../helpers/db';
import { obliterateQueues } from '../../helpers/failed-jobs';
import {
  createLaravelFixtureDb,
  hasLaravelMysql,
  laravelManifest,
} from '../../helpers/laravel-mysql';

/**
 * Fumaça do bundle do worker (`scripts/build-worker.mjs`): o `dist/cli.js` e o
 * `dist/import-laravel.js` construídos de verdade sobem fora do tsx, resolvem os pacotes externos
 * (pg, bullmq/ioredis, mysql2, argon2/bcrypt) e respondem com os códigos de saída da CLI.
 */

const root = fileURLToPath(new URL('../../../', import.meta.url));
const outDir = path.join(root, '.tmp', `worker-smoke-${process.pid}`);
const run = promisify(execFile);

async function node(script: string, args: string[], env: Record<string, string> = {}) {
  try {
    const result = await run(process.execPath, [path.join(outDir, script), ...args], {
      cwd: root,
      env: { ...process.env, LOG_LEVEL: 'silent', ...env },
      timeout: 60_000,
    });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? -1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' };
  }
}

describe('bundle do worker: CLI e importador', () => {
  beforeAll(() => {
    execFileSync(process.execPath, ['scripts/build-worker.mjs'], {
      cwd: root,
      env: { ...process.env, WORKER_OUT_DIR: outDir },
      stdio: 'pipe',
    });
  }, 120_000);

  afterAll(() => {
    rmSync(outDir, { recursive: true, force: true });
  });

  it('cli.js: ajuda (0), sem equivalente (3), argumento inválido (2) e o batimento enfileirado no Redis (0)', async () => {
    await resetRedis();
    await obliterateQueues(QUEUE_NAMES);
    const help = await node('cli.js', ['ajuda']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('CLI de manutenção do Recjota');
    const drain = await node('cli.js', ['queue-drain']);
    expect(drain.code).toBe(3);
    expect(drain.stdout).toContain('worker é permanente');
    const refresh = await node('cli.js', ['tokens:refresh', '--dias=10']);
    expect(refresh.code, refresh.stderr).toBe(3);
    expect(refresh.stdout).toContain('rodam sozinhas no worker');
    const month = await node('cli.js', ['reports:monthly', '--mes=2026-13']);
    expect(month.code).toBe(2);
    expect(month.stderr).toContain('--mes precisa estar no formato AAAA-MM');
    const beat = await node('cli.js', ['system:healthcheck']);
    expect(beat.code, beat.stderr).toBe(0);
    const queued = await getQueue(QueueName.System).getJobs(['waiting']);
    expect(queued.map((job) => job.name)).toEqual([JobName.Heartbeat]);
  }, 60_000);

  it('cli.js posts:before-restore com o Postgres parado (conexão recusada): manda subir o Postgres e rodar de novo, nunca "não há como guardar a lista" (o banco pode estar inteiro), e não mostra a senha', async () => {
    const down = await node('cli.js', ['posts:before-restore', '--desde=importacao'], {
      DATABASE_URL: 'postgres://recjota:senha-que-nao-aparece@127.0.0.1:1/recjota',
    });
    expect(down.code, down.stdout + down.stderr).toBe(1);
    expect(down.stderr).toContain(CLI_TEXT.databaseDown);
    expect(down.stderr).not.toContain(CLI_TEXT.noList);
    expect(down.stdout + down.stderr).not.toContain('senha-que-nao-aparece');
  }, 60_000);

  it('import-laravel.js: ajuda (0, também --help e -h), uso errado (1) e, com o MariaDB no ar, a simulação de verdade (0)', async () => {
    for (const flag of ['--ajuda', '--help', '-h']) {
      const help = await node('import-laravel.js', [flag]);
      expect(help.code, flag).toBe(0);
      expect(help.stdout).toContain('Importação dos dados do Laravel');
    }
    const wrong = await node('import-laravel.js', ['--simular', '--so-arquivos']);
    expect(wrong.code).toBe(1);
    if (!(await hasLaravelMysql())) {
      return; // os testes do importador (tests/integration/import) avisam e falham no CI
    }
    await resetDb();
    const laravel = await createLaravelFixtureDb();
    try {
      const simulated = await node('import-laravel.js', ['--simular'], {
        LARAVEL_DATABASE_URL: laravel.url,
        LARAVEL_APP_KEY: laravelManifest.app_key,
      });
      expect(simulated.code, simulated.stdout + simulated.stderr).toBe(0);
      expect(simulated.stdout).toContain('Resultado: simulação sem erros. Nada foi gravado.');
      expect(simulated.stdout).not.toContain(laravelManifest.app_key.slice(7));
    } finally {
      await laravel.drop();
    }
  }, 90_000);
});
