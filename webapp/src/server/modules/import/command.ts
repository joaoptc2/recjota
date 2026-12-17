import 'server-only';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { EnvValidationError, getEnv } from '@/server/lib/env';
import { type ImportOptions, runImport } from './importer';
import { formatImportReport, type ImportMode, type ImportReport } from './report';

/**
 * A linha de comando do importador (`scripts/import-laravel.ts`, `dist/import-laravel.js`): só
 * lê e valida os argumentos e o ambiente (Zod) e chama `runImport`. Testável como função: recebe
 * o argv e o ambiente e devolve o código de saída. Nenhuma saída leva a URL do MySQL, a chave do
 * Laravel, token ou hash.
 */

export const IMPORT_HELP = `Importação dos dados do Laravel para o webapp

Uso:
  node /app/worker/dist/import-laravel.js [--simular] [--arquivos=<pasta>]
  node /app/worker/dist/import-laravel.js --so-arquivos --arquivos=<pasta>
  (fora do Docker: npm run import:laravel -- …)

Opções:
  --simular           Lê e confere tudo (tipos, valores, chaves estrangeiras, decifragem e, com
                      --arquivos, a presença dos arquivos) e imprime o relatório sem gravar nada.
  --arquivos=<pasta>  A cópia da pasta storage/app do Laravel (os arquivos ficam em
                      <pasta>/private). Sem ela, só os dados são importados.
  --so-arquivos       Só copia os arquivos de uma importação já gravada (retomada; pula o que
                      já veio igual). Não precisa do MySQL nem da chave do Laravel. Como nos
                      outros modos, o worker tem de estar parado: não ligue o worker antes de
                      os arquivos chegarem.
  --ajuda, --help, -h Mostra esta ajuda.

Ambiente:
  DATABASE_URL           Postgres do webapp (no Docker, já definido pelo compose). Precisa estar
                         migrado e vazio.
  LARAVEL_DATABASE_URL   mysql://usuario:senha@host:porta/banco da cópia do MySQL do Laravel.
  LARAVEL_APP_KEY        A APP_KEY do .env do Laravel (base64:…), para decifrar os tokens.
  LARAVEL_PREVIOUS_KEYS  As APP_PREVIOUS_KEYS do Laravel, se ele as usa (separadas por vírgula).
  LARAVEL_DB_TIME_ZONE   Fuso das sessões do MySQL de produção do Laravel (padrão +00:00). O
                         Laravel não fixa esse fuso: vale o do servidor MySQL. Descubra no
                         phpMyAdmin do Laravel com SELECT @@global.time_zone,
                         @@system_time_zone, TIMEDIFF(NOW(), UTC_TIMESTAMP()) e use o
                         deslocamento do TIMEDIFF sem os segundos e com o sinal (-03:00:00
                         vira -03:00; 00:00:00 vira +00:00) ou, se o servidor tem horário de
                         verão, o nome do fuso (ex.: America/Sao_Paulo); SYSTEM não vale (no
                         MariaDB temporário seria o fuso do container).

O código de saída é 0 quando tudo deu certo e 1 em qualquer falha (a mensagem diz o que fazer).`;

const TIME_ZONE = /^(?:[+-](?:0\d|1[0-4]):[0-5]\d|UTC|[A-Za-z]+(?:\/[A-Za-z_+-]+)+)$/;

/**
 * `SYSTEM` (o `@@global.time_zone` mais comum) quer dizer "o fuso do servidor MySQL". No MariaDB
 * temporário da troca, o servidor é o container (UTC), não a hospedagem: as datas entrariam
 * deslocadas sem nenhum erro. Recusado, com o que usar no lugar.
 */
export const SYSTEM_TIME_ZONE_MESSAGE =
  'LARAVEL_DB_TIME_ZONE=SYSTEM não serve: no MariaDB temporário o SYSTEM é o fuso do container, não o da produção, e as datas entrariam deslocadas sem nenhum erro. Use o fuso da produção que o phpMyAdmin do Laravel mostra em SELECT @@global.time_zone, @@system_time_zone, TIMEDIFF(NOW(), UTC_TIMESTAMP()): o nome do @@system_time_zone (ex.: America/Sao_Paulo, se o servidor tem horário de verão) ou o deslocamento do TIMEDIFF sem os segundos e com o sinal (-03:00:00 vira -03:00; 00:00:00 vira +00:00).';

const argsSchema = z
  .object({
    simular: z.boolean().default(false),
    'so-arquivos': z.boolean().default(false),
    arquivos: z
      .string()
      .trim()
      .min(1, '--arquivos precisa de uma pasta: --arquivos=/caminho/storage/app.')
      .max(4096)
      .optional(),
    ajuda: z.boolean().default(false),
    help: z.boolean().default(false),
  })
  .refine((args) => !(args.simular && args['so-arquivos']), {
    message: 'Use --simular ou --so-arquivos, não os dois juntos.',
  })
  .refine((args) => !args['so-arquivos'] || args.arquivos !== undefined, {
    message:
      '--so-arquivos precisa de --arquivos=<pasta> (a cópia da pasta storage/app do Laravel).',
  });

const envSchema = z.object({
  LARAVEL_DATABASE_URL: z.string().trim().default(''),
  LARAVEL_APP_KEY: z.string().trim().default(''),
  LARAVEL_PREVIOUS_KEYS: z.string().trim().default(''),
  LARAVEL_DB_TIME_ZONE: z
    .string()
    .trim()
    .default('+00:00')
    .transform((value) => (value === '' ? '+00:00' : value))
    .refine((value) => value.toUpperCase() !== 'SYSTEM', { message: SYSTEM_TIME_ZONE_MESSAGE })
    .refine((value) => value.toUpperCase() === 'SYSTEM' || TIME_ZONE.test(value), {
      message:
        'LARAVEL_DB_TIME_ZONE inválido: use um deslocamento como +00:00 ou -03:00 (o fuso das sessões do MySQL do Laravel): o TIMEDIFF do phpMyAdmin sem os segundos e com o sinal (-03:00:00 vira -03:00; 00:00:00 vira +00:00), ou o nome do fuso (ex.: America/Sao_Paulo).',
    }),
});

/** As variáveis do importador (documentadas no .env.example, fora do env do web e do worker). */
export const IMPORT_ENV_VARIABLES = Object.keys(envSchema.shape) as Array<
  keyof typeof envSchema.shape
>;

/**
 * As opções da linha de comando do importador (as mesmas que o `parseArgs` aceita; o teste da
 * documentação confere que o DEPLOY.md só cita estas).
 */
export const IMPORT_CLI_OPTIONS = Object.freeze({
  simular: { type: 'boolean' },
  'so-arquivos': { type: 'boolean' },
  arquivos: { type: 'string' },
  ajuda: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const);

export type ParsedImportArgs =
  | { ok: true; help: true }
  | { ok: true; help: false; options: ImportOptions }
  | { ok: false; message: string };

export function parseImportArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  databaseUrl: () => string,
): ParsedImportArgs {
  let values: Record<string, unknown>;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: IMPORT_CLI_OPTIONS,
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    return { ok: false, message: 'Opção desconhecida ou sem valor. Veja a ajuda: --ajuda.' };
  }
  const args = argsSchema.safeParse(values);
  if (!args.success) {
    return { ok: false, message: args.error.issues.map((issue) => issue.message).join(' ') };
  }
  if (args.data.ajuda || args.data.help) {
    return { ok: true, help: true };
  }
  const parsedEnv = envSchema.safeParse(env);
  if (!parsedEnv.success) {
    return { ok: false, message: parsedEnv.error.issues.map((issue) => issue.message).join(' ') };
  }
  const mode: ImportMode = args.data['so-arquivos']
    ? 'files-only'
    : args.data.simular
      ? 'simulate'
      : 'import';
  const laravelEnv = parsedEnv.data;
  if (
    mode !== 'files-only' &&
    (laravelEnv.LARAVEL_DATABASE_URL === '' || laravelEnv.LARAVEL_APP_KEY === '')
  ) {
    return {
      ok: false,
      message:
        'Defina LARAVEL_DATABASE_URL (mysql://usuario:senha@host:porta/banco da cópia do MySQL do Laravel) e LARAVEL_APP_KEY (a APP_KEY do .env do Laravel) antes de importar.',
    };
  }
  return {
    ok: true,
    help: false,
    options: {
      mode,
      databaseUrl: databaseUrl(),
      ...(mode === 'files-only'
        ? {}
        : {
            laravel: {
              url: laravelEnv.LARAVEL_DATABASE_URL,
              appKey: laravelEnv.LARAVEL_APP_KEY,
              previousKeys: laravelEnv.LARAVEL_PREVIOUS_KEYS,
              timeZone: laravelEnv.LARAVEL_DB_TIME_ZONE,
            },
          }),
      filesDir: args.data.arquivos ?? null,
    },
  };
}

export interface CommandIo {
  out: (text: string) => void;
  err: (text: string) => void;
}

/** O importador como função: argv → código de saída. */
export async function importCommand(
  argv: readonly string[],
  io: CommandIo,
  deps: {
    env?: Readonly<Record<string, string | undefined>>;
    run?: (options: ImportOptions) => Promise<ImportReport>;
    databaseUrl?: () => string;
  } = {},
): Promise<number> {
  let parsed: ParsedImportArgs;
  try {
    parsed = parseImportArgs(
      argv,
      deps.env ?? process.env,
      deps.databaseUrl ?? (() => getEnv().DATABASE_URL),
    );
  } catch (error) {
    if (error instanceof EnvValidationError) {
      // A mensagem lista as variáveis e o que corrigir (nunca os valores).
      io.err(
        `${error.message}\nO importador usa o ambiente do webapp (DATABASE_URL, APP_KEY, STORAGE_PATH…): rode-o pelo container do worker (docker compose run --rm --no-deps worker node /app/worker/dist/import-laravel.js …), que já tem o .env.`,
      );
      return 1;
    }
    throw error;
  }
  if (!parsed.ok) {
    io.err(parsed.message);
    return 1;
  }
  if (parsed.help) {
    io.out(IMPORT_HELP);
    return 0;
  }
  const report = await (deps.run ?? runImport)({ ...parsed.options, progress: io.err });
  io.out(formatImportReport(report));
  return report.outcome === 'ok' ? 0 : 1;
}
