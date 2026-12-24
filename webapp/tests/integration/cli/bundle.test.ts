import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getQueue, JobName, QUEUE_NAMES, QueueName } from '@/server/jobs/queues';
import { getEnv } from '@/server/lib/env';
import { CLI_TEXT } from '@/server/modules/cli/commands';
import { resetDb, resetRedis } from '../../helpers/db';
import { obliterateQueues } from '../../helpers/failed-jobs';
import {
  createLaravelFixtureDb,
  hasLaravelMysql,
  laravelManifest,
} from '../../helpers/laravel-mysql';
import { setupTemporaryStorage } from '../../helpers/media';

/**
 * Fumaça do bundle do worker (`scripts/build-worker.mjs`): o `dist/cli.js` e o
 * `dist/import-laravel.js` construídos de verdade sobem fora do tsx, resolvem os pacotes externos
 * (pg, bullmq/ioredis, mysql2, argon2/bcrypt) e respondem com os códigos de saída da CLI.
 */

const root = fileURLToPath(new URL('../../../', import.meta.url));
// A pasta de arquivos do webapp é do próprio teste (achado V11-06): sem ela, o importador cai no
// padrão `webapp/storage`, que é ignorada pelo git e não existe num worktree novo, e a simulação
// falha antes de conferir os dados. O `node()` repassa o process.env, e a simulação a passa de novo.
const storage = setupTemporaryStorage('rj-bundle-');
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

  it('entrypoint.sh de verdade: o comando de manutenção (cli.js) roda sem esperar o banco e diz o próprio erro — o banco que não existe dá "não há como guardar a lista" em segundos —; o comando do serviço (worker.js, server.js) espera o banco com o papel do app, não sobe sem ele e nunca aplica migrations (quem aplica é o serviço migrate, AUD-03), nem com o RUN_MIGRATIONS antigo', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rj-entrypoint-'));
    try {
      // O entrypoint da imagem, com o migrate.js do bundle no lugar do caminho da imagem.
      const entrypoint = path.join(dir, 'entrypoint.sh');
      const original = readFileSync(path.join(root, 'docker', 'entrypoint.sh'), 'utf8');
      expect(original).toContain('node /app/worker/dist/migrate.js');
      writeFileSync(
        entrypoint,
        original.replace('/app/worker/dist/migrate.js', path.join(outDir, 'migrate.js')),
      );
      // Os comandos dos serviços, de mentira: só dizem que subiram.
      for (const name of ['worker.js', 'server.js']) {
        writeFileSync(path.join(dir, name), "console.log('servico iniciado')\n");
      }
      const url = new URL(getEnv().DATABASE_URL);
      url.pathname = `/recjota_nao_existe_${process.pid}`;
      const sh = async (args: string[], env: Record<string, string>) => {
        const started = Date.now();
        try {
          const result = await run('sh', [entrypoint, ...args], {
            cwd: dir,
            env: { ...process.env, LOG_LEVEL: 'silent', ...env },
            timeout: 60_000,
          });
          return { code: 0, out: result.stdout + result.stderr, ms: Date.now() - started };
        } catch (error) {
          const failure = error as { code?: number; stdout?: string; stderr?: string };
          const out = (failure.stdout ?? '') + (failure.stderr ?? '');
          return { code: failure.code ?? -1, out, ms: Date.now() - started };
        }
      };

      const maintenance = await sh(
        ['node', path.join(outDir, 'cli.js'), 'posts:before-restore', '--desde=importacao'],
        { DATABASE_URL: url.toString(), DATABASE_WAIT_TIMEOUT_MS: '8000' },
      );
      expect(maintenance.code, maintenance.out).toBe(1);
      expect(maintenance.out).toContain(CLI_TEXT.noList);
      expect(maintenance.out).not.toContain('Esperando o banco');
      expect(maintenance.ms).toBeLessThan(8_000);

      const serviceWithoutDb = await sh(['node', path.join(dir, 'worker.js')], {
        DATABASE_URL: url.toString(),
        DATABASE_WAIT_TIMEOUT_MS: '1000',
      });
      expect(serviceWithoutDb.code, serviceWithoutDb.out).toBe(1);
      expect(serviceWithoutDb.out).toContain('[entrypoint] Esperando o banco...');
      expect(serviceWithoutDb.out).not.toContain('servico iniciado');

      const worker = await sh(['node', path.join(dir, 'worker.js')], {});
      expect(worker.code, worker.out).toBe(0);
      expect(worker.out).toContain('[entrypoint] Esperando o banco...');
      expect(worker.out).toContain('servico iniciado');
      const web = await sh(['node', 'server.js'], { RUN_MIGRATIONS: '1' });
      expect(web.code, web.out).toBe(0);
      expect(web.out).toContain('[entrypoint] Esperando o banco...');
      expect(web.out).not.toContain('aplicando as migrations');
      expect(web.out).toContain('servico iniciado');

      // O papel do app que ainda não existe (Postgres novo, antes do serviço migrate): espera até o
      // prazo e diz o que fazer, sem "confira a DATABASE_URL" (UPG-03).
      const noRole = new URL(getEnv().DATABASE_URL);
      noRole.username = `rj_sem_papel_${process.pid}`;
      const roleMissing = await sh(['node', path.join(dir, 'worker.js')], {
        DATABASE_URL: noRole.toString(),
        DATABASE_WAIT_TIMEOUT_MS: '1500',
        LOG_LEVEL: 'info',
      });
      expect(roleMissing.code, roleMissing.out).toBe(1);
      expect(roleMissing.out).toContain('ainda recusa o papel do app');
      expect(roleMissing.out).toContain('docker compose run --rm --no-deps migrate');
      expect(roleMissing.out).not.toContain('servico iniciado');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);

  it('migrate.js com a APP_DB_PASSWORD que quebra a URL (/ ou #): sai com 1 antes de aplicar migration, diz o que fazer e não grava a senha no log (SEC-01)', async () => {
    for (const password of ['Segredo/Barra1', 'Segredo#Hash1']) {
      let code = 0;
      let output = '';
      try {
        const result = await run(process.execPath, [path.join(outDir, 'migrate.js'), '--wait'], {
          cwd: root,
          env: {
            PATH: process.env.PATH ?? '',
            NODE_ENV: 'production',
            APP_URL: 'https://exemplo.test',
            APP_KEY: Buffer.alloc(32, 7).toString('base64'),
            DATABASE_URL: `postgres://app_recjota:${password}@127.0.0.1:1/recjota`,
            MIGRATION_DATABASE_URL: 'postgres://recjota:dono123@127.0.0.1:1/recjota',
            REDIS_URL: 'redis://127.0.0.1:1',
            LOG_LEVEL: 'info',
          },
          timeout: 30_000,
        });
        output = result.stdout + result.stderr;
      } catch (error) {
        const failure = error as { code?: number; stdout?: string; stderr?: string };
        code = failure.code ?? -1;
        output = (failure.stdout ?? '') + (failure.stderr ?? '');
      }
      expect(code, output).toBe(1);
      expect(output).toContain('DATABASE_URL');
      expect(output).toContain('APP_DB_PASSWORD');
      expect(output).not.toContain('Migrations aplicadas');
      expect(output).not.toContain(password);
      expect(output).not.toContain(password.slice(0, 7));
    }
  }, 60_000);

  it('migrate.js com o .env inválido (APP_KEY ausente em produção): sai com 1 e a linha fatal diz a variável e como corrigir, sem mandar conferir o banco', async () => {
    // O ambiente do container, sem a APP_KEY (como o `env -i` da verificação): nada do processo de
    // teste vaza para cá.
    let code = 0;
    let output = '';
    try {
      const result = await run(process.execPath, [path.join(outDir, 'migrate.js'), '--wait'], {
        cwd: root,
        env: {
          PATH: process.env.PATH ?? '',
          NODE_ENV: 'production',
          APP_URL: 'https://exemplo.test',
          DATABASE_URL: 'postgres://u@127.0.0.1:1/x',
          REDIS_URL: 'redis://127.0.0.1:1',
          LOG_LEVEL: 'info',
        },
        timeout: 30_000,
      });
      output = result.stdout + result.stderr;
    } catch (error) {
      const failure = error as { code?: number; stdout?: string; stderr?: string };
      code = failure.code ?? -1;
      output = (failure.stdout ?? '') + (failure.stderr ?? '');
    }
    expect(code, output).toBe(1);
    const fatal = output
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as { level?: string; msg?: string; variaveis?: string[] })
      .find((line) => line.level === 'fatal');
    expect(fatal?.variaveis).toEqual(['APP_KEY']);
    expect(fatal?.msg).toMatch(
      /^Configuração de ambiente inválida \(\.env\): APP_KEY: é obrigatória em produção\. Como corrigir: /,
    );
    expect(fatal?.msg).toContain('Corrija o .env e suba de novo (docker compose up -d)');
    expect(output).not.toContain('Confira DATABASE_URL');
    expect(output).not.toContain('Falha ao preparar o banco');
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
        STORAGE_PATH: storage.root(),
      });
      expect(simulated.code, simulated.stdout + simulated.stderr).toBe(0);
      expect(simulated.stdout).toContain('Resultado: simulação sem erros. Nada foi gravado.');
      expect(simulated.stdout).not.toContain(laravelManifest.app_key.slice(7));
    } finally {
      await laravel.drop();
    }
  }, 90_000);
});
