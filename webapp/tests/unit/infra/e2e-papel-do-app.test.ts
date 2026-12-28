import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * AUD-05: o e2e roda o servidor e o worker com o papel do app (só leitura e escrita), como o
 * `app_recjota` de produção, e não como o superusuário dos serviços locais. Foi o superusuário do
 * e2e que escondeu o VER-01 (a exclusão LGPD com UPDATE em `finance_events`, que o papel do app não
 * tem). As peças que garantem isso, conferidas aqui sem subir nada:
 *
 * - `tests/e2e/run-env.ts`: duas URLs, a do dono e a do papel do app, no mesmo banco e com usuários
 *   diferentes; a `E2E_DATABASE_URL` antiga (que misturava as duas) é recusada;
 * - `playwright.config.ts`: o webServer passa a do app como `DATABASE_URL` e a do dono como
 *   `MIGRATION_DATABASE_URL` (só o `scripts/e2e-db.ts` a usa, como o serviço `migrate`);
 * - `scripts/e2e-server.mjs`: o servidor e o worker sobem com a `MIGRATION_DATABASE_URL` vazia,
 *   como o compose dá ao `web` e ao `worker`;
 * - os passos de e2e do CI (`.github/workflows/webapp.yml`) passam as duas URLs, com o papel do app
 *   num usuário que não é o do Postgres.
 *
 * O e2e inteiro com o papel restrito e a prova de que ele reprova a versão do VER-01 ficam fora do
 * Vitest (exigem o build); estas checagens impedem que a ligação volte ao superusuário em silêncio.
 */

const root = fileURLToPath(new URL('../../../', import.meta.url));
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

async function loadRunEnv(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [name, value] of Object.entries(env)) {
    vi.stubEnv(name, value);
  }
  return import('../../e2e/run-env');
}

function userOf(url: string): string {
  return decodeURIComponent(new URL(url).username);
}

function sameDatabase(a: string, b: string): boolean {
  const left = new URL(a);
  const right = new URL(b);
  return left.host === right.host && left.pathname === right.pathname;
}

describe('e2e com o papel do app (AUD-05)', () => {
  afterEach(() => {
    vi.resetModules();
  });

  it('run-env: a URL do app tem usuário próprio no mesmo banco da do dono, inclusive em outra porta', async () => {
    for (const port of [undefined, '4450']) {
      const env = await loadRunEnv({
        E2E_PORT: port,
        E2E_DATABASE_URL: undefined,
        E2E_OWNER_DATABASE_URL: undefined,
        E2E_APP_DATABASE_URL: undefined,
      });
      expect(userOf(env.E2E_OWNER_DATABASE_URL)).toBe('postgres');
      expect(userOf(env.E2E_APP_DATABASE_URL)).toBe(env.E2E_APP_ROLE);
      expect(env.E2E_APP_ROLE).not.toBe('postgres');
      expect(sameDatabase(env.E2E_APP_DATABASE_URL, env.E2E_OWNER_DATABASE_URL)).toBe(true);
      expect(new URL(env.E2E_APP_DATABASE_URL).password).not.toBe('');
    }
    // A do dono vinda do CI (com senha) leva o papel do app para o mesmo servidor e banco.
    const ci = await loadRunEnv({
      E2E_DATABASE_URL: undefined,
      E2E_OWNER_DATABASE_URL: 'postgres://postgres:postgres@localhost:5432/recjota_e2e',
      E2E_APP_DATABASE_URL: undefined,
    });
    expect(ci.E2E_APP_DATABASE_URL).toBe(
      'postgres://recjota_e2e_app:e2e-papel-do-app@localhost:5432/recjota_e2e',
    );
  });

  it('run-env: a E2E_DATABASE_URL antiga é recusada com o que trocar, em vez de ignorada', async () => {
    await expect(
      loadRunEnv({ E2E_DATABASE_URL: 'postgres://postgres@127.0.0.1:54329/recjota_e2e' }),
    ).rejects.toThrow(/E2E_DATABASE_URL não é mais usada: defina E2E_OWNER_DATABASE_URL/);
  });

  it('playwright.config.ts: o servidor recebe a URL do app como DATABASE_URL e a do dono só como MIGRATION_DATABASE_URL', () => {
    const config = read('playwright.config.ts');
    expect(config).toMatch(/^const DATABASE_URL = E2E_APP_DATABASE_URL;$/m);
    expect(config).toMatch(/^const MIGRATION_DATABASE_URL = E2E_OWNER_DATABASE_URL;$/m);
    const env = config.slice(config.indexOf('scripts/e2e-db.ts && node scripts/e2e-server.mjs'));
    expect(env).toMatch(/^ {8}DATABASE_URL,$/m);
    expect(env).toMatch(/^ {8}MIGRATION_DATABASE_URL,$/m);
    expect(config).not.toMatch(/DATABASE_URL: E2E_OWNER_DATABASE_URL/);
  });

  it('e2e-server.mjs: o servidor e o worker sobem sem a conexão do dono, como o web e o worker do compose', () => {
    const server = read('scripts/e2e-server.mjs');
    expect(server).toMatch(/const appEnv = \{ \.\.\.process\.env, MIGRATION_DATABASE_URL: '' \};/);
    // Cada chamada spawn(...) inteira, pelos parênteses (o servidor e o worker).
    const spawns: string[] = [];
    for (const match of server.matchAll(/\bspawn\(/g)) {
      let depth = 0;
      let end = match.index;
      for (; end < server.length; end += 1) {
        if (server[end] === '(') {
          depth += 1;
        } else if (server[end] === ')') {
          depth -= 1;
          if (depth === 0) {
            break;
          }
        }
      }
      spawns.push(server.slice(match.index, end + 1));
    }
    expect(spawns).toHaveLength(2);
    for (const call of spawns) {
      expect(call).toMatch(/\.\.\.appEnv\b/);
      expect(call).not.toMatch(/\.\.\.process\.env\b/);
    }
  });

  it('CI: os dois passos de e2e passam a URL do dono e a do papel do app, com usuários diferentes e o mesmo banco', () => {
    const workflow = path.join(root, '..', '.github', 'workflows', 'webapp.yml');
    if (!existsSync(workflow)) {
      return;
    }
    const lines = readFileSync(workflow, 'utf8').split('\n');
    const steps: string[][] = [];
    for (const line of lines) {
      if (/^ {6}- name: /.test(line)) {
        steps.push([line]);
      } else if (/^ {2}\S/.test(line)) {
        steps.push([]);
      } else {
        steps.at(-1)?.push(line);
      }
    }
    const e2eSteps = steps.filter((step) =>
      step.some((line) => /^ {8}run: npm run e2e(:organizador)?$/.test(line)),
    );
    expect(e2eSteps).toHaveLength(2);
    for (const step of e2eSteps) {
      const value = (name: string) =>
        step
          .map((line) => new RegExp(`^ {10}${name}: (\\S+)$`).exec(line)?.[1])
          .find((found) => found !== undefined);
      const owner = value('E2E_OWNER_DATABASE_URL');
      const app = value('E2E_APP_DATABASE_URL');
      expect(owner, step[0]).toBeDefined();
      expect(app, step[0]).toBeDefined();
      expect(value('E2E_DATABASE_URL'), step[0]).toBeUndefined();
      expect(userOf(app ?? ''), step[0]).not.toBe(userOf(owner ?? ''));
      expect(userOf(app ?? ''), step[0]).not.toBe('postgres');
      expect(sameDatabase(app ?? '', owner ?? ''), step[0]).toBe(true);
    }
  });
});
