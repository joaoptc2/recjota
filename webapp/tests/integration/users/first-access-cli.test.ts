import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { beforeEach, describe, expect, it } from 'vitest';
import { getEnv } from '@/server/lib/env';
import { firstAccessKey } from '@/server/modules/users/first-access-key';
import { RoleName } from '@/shared/enums';
import { resetDb } from '../../helpers/db';
import { createUser } from '../../helpers/factories';

const run = promisify(execFile);

/** Roda um script de CLI como no `npm run`, apontando para o banco deste processo de teste. */
async function runScript(script: string, args: string[] = []): Promise<string> {
  const env = getEnv();
  const { stdout } = await run(
    'node_modules/.bin/tsx',
    ['--import', './scripts/server-only-hook.mjs', script, ...args],
    {
      env: {
        PATH: process.env.PATH ?? '',
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        APP_URL: 'https://app.agencia.test',
        APP_KEY: env.APP_KEY,
        DATABASE_URL: env.DATABASE_URL,
        REDIS_URL: env.REDIS_URL,
        REDIS_PREFIX: env.REDIS_PREFIX,
      },
      timeout: 30_000,
    },
  );
  return stdout;
}

const LINK = () =>
  `Primeiro acesso: https://app.agencia.test/primeiro-acesso?chave=${firstAccessKey()}`;

describe('link do primeiro acesso no start (migrate) e no create-owner --link', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('com a tabela de usuários vazia, o migrate imprime o link com a chave', async () => {
    const stdout = await runScript('scripts/migrate.ts');
    expect(stdout).toContain(LINK());
    expect(await runScript('scripts/create-owner.ts', ['--link'])).toContain(LINK());
  });

  it('existindo usuário, nenhum dos dois imprime o link', async () => {
    await createUser({ role: RoleName.Owner });
    expect(await runScript('scripts/migrate.ts')).not.toContain('Primeiro acesso:');
    const failure = await runScript('scripts/create-owner.ts', ['--link']).catch(
      (error: { code?: number; stdout?: string; stderr?: string }) => error,
    );
    expect(failure).toMatchObject({ code: 1 });
    expect((failure as { stdout?: string }).stdout ?? '').not.toContain('Primeiro acesso:');
    expect((failure as { stderr?: string }).stderr).toContain(
      'O primeiro acesso não está disponível',
    );
  });
});
