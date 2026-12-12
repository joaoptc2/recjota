import { readFileSync } from 'node:fs';
import { parseEnv as parseDotEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { parseEnv } from '@/server/lib/env';
import {
  IMPORT_ENV_VARIABLES,
  IMPORT_HELP,
  importCommand,
  parseImportArgs,
} from '@/server/modules/import/command';
import type { ImportOptions } from '@/server/modules/import/importer';
import { ImportReport } from '@/server/modules/import/report';

/** A linha de comando do importador: argumentos e ambiente validados antes de qualquer conexão. */

const ENV = {
  LARAVEL_DATABASE_URL: 'mysql://laravel:SenhaSecreta@127.0.0.1:3306/laravel',
  LARAVEL_APP_KEY: 'base64:bGFyYXZlbC1maXh0dXJlLWtleS1vbmx5LXRlc3RzISE=',
};
const databaseUrl = () => 'postgres://postgres@127.0.0.1:54329/recjota';

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) }, out, err };
}

describe('argumentos do importador', () => {
  it('modos: importação, --simular e --so-arquivos (que não precisa do MySQL nem da chave)', () => {
    const plain = parseImportArgs(['--arquivos=/import/app'], ENV, databaseUrl);
    expect(plain).toMatchObject({
      ok: true,
      help: false,
      options: { mode: 'import', filesDir: '/import/app' },
    });
    expect(parseImportArgs(['--simular'], ENV, databaseUrl)).toMatchObject({
      ok: true,
      options: { mode: 'simulate', filesDir: null, laravel: { timeZone: '+00:00' } },
    });
    const files = parseImportArgs(['--so-arquivos', '--arquivos=/import/app'], {}, databaseUrl);
    expect(files).toMatchObject({ ok: true, options: { mode: 'files-only' } });
    expect(files.ok && !files.help && files.options.laravel).toBeFalsy();
  });

  it('recusa combinação inválida, opção desconhecida, valor faltando e fuso inválido, dizendo o que fazer', () => {
    const cases: Array<[string[], Record<string, string>, RegExp]> = [
      [['--simular', '--so-arquivos', '--arquivos=/x'], ENV, /não os dois juntos/],
      [['--so-arquivos'], ENV, /precisa de --arquivos/],
      [['--substituir'], ENV, /Opção desconhecida/],
      [['--arquivos'], ENV, /Opção desconhecida ou sem valor/],
      [[], {}, /Defina LARAVEL_DATABASE_URL/],
      [[], { ...ENV, LARAVEL_DB_TIME_ZONE: 'Lua/Crateras; DROP' }, /LARAVEL_DB_TIME_ZONE inválido/],
    ];
    for (const [argv, env, message] of cases) {
      const parsed = parseImportArgs(argv, env, databaseUrl);
      expect(parsed.ok, argv.join(' ')).toBe(false);
      if (!parsed.ok) expect(parsed.message).toMatch(message);
    }
    expect(
      parseImportArgs([], { ...ENV, LARAVEL_DB_TIME_ZONE: '-03:00' }, databaseUrl),
    ).toMatchObject({
      ok: true,
      options: { laravel: { timeZone: '-03:00' } },
    });
  });

  it('código de saída: 0 com a importação certa, 1 na falha ou no uso errado; a ajuda sai com 0; nada de URL ou chave na saída', async () => {
    for (const flag of ['--ajuda', '--help', '-h']) {
      const help = capture();
      expect(await importCommand([flag], help.io, { env: ENV, databaseUrl }), flag).toBe(0);
      expect(help.out.join('\n')).toBe(IMPORT_HELP);
    }

    const seen: ImportOptions[] = [];
    const ok = capture();
    const run = async (options: ImportOptions) => {
      seen.push(options);
      return new ImportReport(options.mode);
    };
    expect(await importCommand(['--simular'], ok.io, { env: ENV, databaseUrl, run })).toBe(0);
    expect(seen[0]?.laravel?.url).toBe(ENV.LARAVEL_DATABASE_URL);

    const failed = capture();
    const failing = async (options: ImportOptions) => {
      const report = new ImportReport(options.mode);
      report.fail('A LARAVEL_APP_KEY não decifra os tokens do Laravel (o MAC não confere).');
      return report;
    };
    expect(await importCommand([], failed.io, { env: ENV, databaseUrl, run: failing })).toBe(1);
    const bad = capture();
    expect(await importCommand(['--nada'], bad.io, { env: ENV, databaseUrl, run })).toBe(1);
    const everything = [...ok.out, ...ok.err, ...failed.out, ...failed.err, ...bad.err].join('\n');
    expect(everything).not.toContain('SenhaSecreta');
    expect(everything).not.toContain(ENV.LARAVEL_APP_KEY.slice(7));
  });
});

describe('ambiente do webapp inválido', () => {
  it('sem o .env do webapp: sai com 1 e a lista das variáveis que faltam (sem valor) e diz para rodar pelo container do worker', async () => {
    const io = capture();
    const code = await importCommand(['--simular'], io.io, {
      env: ENV,
      databaseUrl: () =>
        parseEnv({
          NODE_ENV: 'production',
          APP_KEY: 'curta',
          DATABASE_URL: 'postgres://u:SenhaPg@h/db',
        }).DATABASE_URL,
    });
    expect(code).toBe(1);
    const text = io.err.join('\n');
    expect(text).toContain('Configuração de ambiente inválida');
    expect(text).toContain('APP_KEY');
    expect(text).toContain('docker compose run --rm --no-deps worker');
    expect(text).not.toContain('SenhaPg');
    expect(text).not.toContain('SenhaSecreta');
  });
});

describe('.env.example e o importador', () => {
  const example = parseDotEnv(
    readFileSync(new URL('../../../.env.example', import.meta.url).pathname, 'utf8'),
  ) as Record<string, string>;

  it('documenta as quatro variáveis do importador, vazias (nenhum segredo versionado), e a ajuda cita cada uma', () => {
    expect(IMPORT_ENV_VARIABLES).toEqual([
      'LARAVEL_DATABASE_URL',
      'LARAVEL_APP_KEY',
      'LARAVEL_PREVIOUS_KEYS',
      'LARAVEL_DB_TIME_ZONE',
    ]);
    for (const variable of IMPORT_ENV_VARIABLES) {
      expect(example[variable], variable).toBe('');
      expect(IMPORT_HELP).toContain(variable);
    }
  });

  it('com o .env.example como está, o importador recusa com o que fazer (sem MySQL nem chave) e o fuso vazio vale +00:00', () => {
    const parsed = parseImportArgs(['--simular'], example, databaseUrl);
    expect(parsed).toEqual({
      ok: false,
      message: expect.stringContaining('Defina LARAVEL_DATABASE_URL'),
    });
    const filled = parseImportArgs(['--simular'], { ...example, ...ENV }, databaseUrl);
    expect(filled.ok && !filled.help && filled.options.laravel?.timeZone).toBe('+00:00');
  });
});
