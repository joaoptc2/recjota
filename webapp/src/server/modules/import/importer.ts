import 'server-only';
import { open, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { MIGRATIONS_FOLDER, MIGRATIONS_SCHEMA, MIGRATIONS_TABLE } from '@/server/db/migrate';
import * as schema from '@/server/db/schema';
import { safeDatabaseErrorMessage } from '@/server/lib/db-errors';
import { getEnv } from '@/server/lib/env';
import { newUlid } from '@/server/lib/ulid';
import {
  CLI_RUN,
  restoreInvalidMessage,
  restoreListArg,
  restoreListState,
  type StoredRestoreList,
  shellArg,
} from '@/server/modules/publishing/restore-list';
import {
  agencySettingsCacheKey,
  invalidateAgencySettingsCache,
} from '@/server/modules/settings/agency';
import { FIRST_OWNER_LOCK } from '@/server/modules/users/actions/create-first-owner';
import { IMPORT_MARK_NAME } from '@/shared/rules/restore-guard';
import { HEARTBEAT_NAME, WORKER_STALE_MINUTES } from '@/shared/rules/system-health';
import {
  checkLaravelFile,
  copyImportedFiles,
  type FileRef,
  recordFileOutcome,
  resolveLaravelFilesRoot,
} from './files';
import {
  decryptLaravelString,
  LaravelDecryptError,
  LaravelKeyError,
  parseLaravelKeys,
} from './laravel-crypto';
import {
  keysetBatches,
  type LaravelSource,
  LaravelSourceError,
  openLaravelSource,
  type SourceRow,
} from './mysql-source';
import {
  APPROVAL_OTHER_VERSION_WARNING,
  type ImportMode,
  ImportReport,
  type LaravelQueueSummary,
} from './report';
import { checkLaravelPath, compareMigrations } from './rules';
import {
  convertRow,
  type ForeignKeyInfo,
  foreignKeysOf,
  type ImportState,
  NOT_IMPORTED_TABLES,
  TABLE_SPECS,
  type TableSpec,
  tableNameOf,
} from './tables';

/**
 * Orquestra a importação do Laravel (ARQUITETURA §31). O script (`scripts/import-laravel.ts`)
 * só valida os argumentos e chama `runImport`; tudo o que decide está aqui e nos módulos irmãos,
 * testável sem processo filho.
 *
 * 1. **Pré-checagem:** os dois bancos respondem; o Postgres está com todas as migrations; o
 *    worker não está ligado (batimento recente); o Postgres está **vazio** (nenhuma linha em
 *    nenhuma tabela importada — a tela de primeiro acesso cria um proprietário; o guia manda
 *    importar antes dela, e não há opção para substituir dados: recomeçar é recriar o banco); o
 *    MySQL tem exatamente as migrations conhecidas; a `LARAVEL_APP_KEY` decifra os tokens. Uma
 *    importação de cada vez (trava de sessão no Postgres).
 * 2. **Leitura e conversão** tabela por tabela, na ordem das chaves estrangeiras, em lotes pela
 *    chave (nunca a tabela inteira na memória), com as referências conferidas contra o que já
 *    entrou (`--simular` para aqui e imprime o relatório).
 * 3. **Gravação numa transação só**, com os ids e ULIDs do Laravel (`OVERRIDING SYSTEM VALUE`);
 *    qualquer erro (enum desconhecido, MAC errado, referência quebrada) desfaz tudo.
 * 4. **`setval`** de todas as sequências (para o maior id ou o `AUTO_INCREMENT` do Laravel, o que
 *    for maior), dentro da mesma transação: antes de qualquer arquivo e antes do worker.
 * 5. Depois do commit, a **cópia dos arquivos** (`files.ts`), retomável com `--so-arquivos`.
 */

/** Identificador conhecido (do código) entre aspas duplas, para o Postgres. */
function pgIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
    throw new Error(`Identificador inválido: ${name}`);
  }
  return `"${name}"`;
}

/** Trava de sessão da importação: uma por vez neste banco. */
export const IMPORT_LOCK = 7_401_010;

/** Linhas por lote (leitura no MySQL e INSERT no Postgres). */
export const IMPORT_BATCH_SIZE = 500;

export interface LaravelConnection {
  /** `mysql://usuario:senha@host:porta/banco` da cópia do MySQL do Laravel. */
  url: string;
  /** `APP_KEY` do `.env` do Laravel (`base64:…`). */
  appKey: string;
  /** `APP_PREVIOUS_KEYS` do Laravel, se ele as usa (separadas por vírgula). */
  previousKeys?: string;
  /** Fuso das sessões do MySQL do Laravel (os `TIMESTAMP` voltam como foram gravados). */
  timeZone?: string;
}

export interface ImportOptions {
  mode: ImportMode;
  /** Postgres do webapp (`DATABASE_URL`). */
  databaseUrl: string;
  /** Obrigatório em `import` e `simulate`. */
  laravel?: LaravelConnection;
  /** A pasta `storage/app` do Laravel (`--arquivos`). Sem ela, nenhum arquivo é copiado. */
  filesDir?: string | null;
  batchSize?: number;
  now?: () => Date;
  /** Linhas de andamento (stderr no script). */
  progress?: (line: string) => void;
  /** Testes: abre a origem (permite injetar uma falha no meio da leitura). */
  openSource?: (url: string, timeZone: string) => Promise<LaravelSource>;
  /** Testes: limpa o cache da marca da agência no Redis (padrão: `invalidateAgencySettingsCache`). */
  invalidateBrandingCache?: () => Promise<void>;
  /**
   * Testes: roda antes de cada cópia de arquivo, depois da leitura do lote (o worker agindo no
   * meio da cópia, nos testes de corrida).
   */
  beforeFileCopy?: (ref: FileRef) => Promise<void>;
}

/** Falha com mensagem segura (o que aconteceu e o que fazer), sem URL, chave nem valor. */
class ImportAbort extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportAbort';
  }
}

function safeMessage(error: unknown): string {
  if (
    error instanceof ImportAbort ||
    error instanceof LaravelSourceError ||
    error instanceof LaravelKeyError
  ) {
    return error.message;
  }
  return `Erro inesperado (${safeDatabaseErrorMessage(error)}).`;
}

const NOTHING_WRITTEN = 'Nada foi gravado no banco do webapp.';

/**
 * O passo que não pode ser pulado entre os dados e os arquivos: o worker ligado antes de os
 * originais chegarem marca a mídia como falha (sem miniatura) e tenta publicar post sem arquivo.
 */
/**
 * O passo seguinte a uma importação completa, na ordem do DEPLOY.md (a conferência das datas, o
 * DNS, a trava e só então o worker, junto com o Caddy e o backup) e com os comandos completos,
 * que rodam no shell da VPS: quem segue a saída do programa não pula a trava.
 */
export const NEXT_STEP_AFTER_IMPORT =
  'Próximo passo: siga o DEPLOY.md, do fim do passo 6.9 (conferir as datas) ao 6.11 (virar o DNS, a trava, depois docker compose up -d caddy worker backup e docker compose exec worker node /app/worker/dist/cli.js media:derivatives). Não ligue o worker antes da trava do 6.11.';

/**
 * O passo seguinte quando há uma lista do `posts:before-restore` ainda não aplicada no volume
 * `storage` (a reimportação do "Recomeçar do zero", DEPLOY.md 6.9): a reimportação trouxe cada
 * post como estava no Laravel, e o que o sistema novo já publicou voltou "Aguardando cliente" ou
 * "Agendado". Antes do 6.11, o `posts:after-restore` com o ponto da lista e o `posts:due` — a trava
 * do recomeçar. O texto não cita a subida do worker: quem segue a saída não pula o after-restore.
 */
export function nextStepAfterReimport(list: StoredRestoreList): string {
  return `Próximo passo: há a lista do posts:before-restore (${list.pointLabel}) ainda não aplicada — a reimportação trouxe de volta, como estavam no Laravel, os posts que o sistema novo já publicou ou mudou. Confira as datas (fim do passo 6.9 do DEPLOY.md) e, com o worker parado, rode ${CLI_RUN} posts:after-restore --desde=${shellArg(restoreListArg(list))} e depois ${CLI_RUN} posts:due: a trava do "Recomeçar do zero" (6.9) exige o "Pronto" do after-restore. Só então siga para o 6.11. Enquanto a lista não for aplicada, o worker não publica nada.`;
}

export const WORKER_AFTER_FILES =
  'Não ligue o worker antes de os arquivos chegarem: ele marcaria as mídias sem original como falhas e tentaria publicar posts sem o arquivo.';

/**
 * Recomeçar do zero (DEPLOY.md, 6.9, "Recomeçar do zero"): guardar a lista do que o sistema novo
 * já publicou ou mudou (`cli posts:before-restore --desde=importacao`), apagar e recriar o banco,
 * zerar o Redis (os jobs guardados levam a chave de cada post e mídia com os mesmos ids que a
 * reimportação traz), importar de novo e, antes do worker, aplicar a lista
 * (`cli posts:after-restore`): o publicado volta "Aguardando cliente" ou "Agendado" na
 * reimportação e sairia de novo (ARQUITETURA §32).
 */
export const START_OVER =
  'Para recomeçar, siga o DEPLOY.md, passo 6.9, "Recomeçar do zero": antes de apagar, guarde a lista do que o sistema novo já publicou ou mudou, para nada sair de novo no Instagram depois da reimportação. Os comandos (no Docker): docker compose stop web worker; docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:before-restore --desde=importacao; docker compose exec postgres dropdb -U recjota recjota; docker compose exec postgres createdb -U recjota recjota; docker compose exec redis redis-cli FLUSHALL; docker compose run --rm --no-deps worker node /app/worker/dist/migrate.js — ele cria as tabelas sem subir o site, e o web e o worker continuam parados até a trava do fim. Depois rode a importação de novo e, ainda com os dois parados: docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:after-restore --desde=importacao';

type Db = NodePgDatabase<typeof schema>;

interface RunContext {
  options: ImportOptions;
  report: ImportReport;
  client: pg.Client;
  db: Db;
  progress: (line: string) => void;
  batchSize: number;
  filesRoot: string | null;
  state: ImportState | null;
  /** Ids que entraram, só das tabelas apontadas por alguma chave estrangeira. */
  imported: Map<string, Set<number>>;
}

/** Tabelas apontadas por alguma chave estrangeira (precisam guardar os ids que entraram). */
const PARENT_TABLES = new Set(
  TABLE_SPECS.flatMap((spec) => foreignKeysOf(spec)).map((fk) => fk.parent),
);

/** Colunas de arquivo conferidas no `--simular` (as mesmas que a cópia percorre). */
const FILE_PROPERTIES: Readonly<Record<string, ReadonlyArray<readonly [string, string, string]>>> =
  {
    // [propriedade, coluna, propriedade do cliente dono]
    clients: [['logoPath', 'logo_path', 'id']],
    media_assets: [
      ['localPath', 'local_path', 'clientId'],
      ['localThumbPath', 'local_thumb_path', 'clientId'],
      ['localPreviewPath', 'local_preview_path', 'clientId'],
    ],
    post_media: [['coverPath', 'cover_path', '__client_id']],
    reports: [['path', 'path', 'clientId']],
  };

export async function runImport(options: ImportOptions): Promise<ImportReport> {
  const report = new ImportReport(options.mode);
  const progress = options.progress ?? (() => undefined);
  const client = new pg.Client({
    connectionString: options.databaseUrl,
    connectionTimeoutMillis: 10_000,
  });
  // Sem ouvinte, um erro da conexão ociosa derrubaria o processo com a mensagem crua.
  client.on('error', () => undefined);
  let source: LaravelSource | null = null;
  let locked = false;
  try {
    try {
      await client.connect();
    } catch (error) {
      throw new ImportAbort(
        `Não foi possível conectar ao Postgres do webapp (${safeDatabaseErrorMessage(error)}). Confira DATABASE_URL e se o Postgres está no ar.`,
      );
    }
    await client.query("set application_name = 'recjota-import-laravel'");
    const lock = await client.query<{ locked: boolean }>(
      'select pg_try_advisory_lock($1) as locked',
      [IMPORT_LOCK],
    );
    locked = lock.rows[0]?.locked === true;
    if (!locked) {
      throw new ImportAbort(
        'Outra importação está em andamento neste banco. Espere ela terminar (ou confira se ficou um processo parado: docker compose ps) e rode de novo.',
      );
    }
    const ctx: RunContext = {
      options,
      report,
      client,
      db: drizzle({ client, schema }),
      progress,
      batchSize: options.batchSize ?? IMPORT_BATCH_SIZE,
      filesRoot: null,
      state: null,
      imported: new Map([...PARENT_TABLES].map((table) => [table, new Set<number>()])),
    };
    await assertMigrated(client);
    // Worker parado em todos os modos, também no --so-arquivos: ligado, ele gera miniaturas (e
    // marca `failed` a mídia cujo original ainda não chegou) e publica com os arquivos pela metade.
    await assertWorkerStopped(client, options.now?.() ?? new Date());
    // A pasta de destino existe e aceita gravação antes de qualquer leitura ou transação: um
    // volume esquecido ou só leitura apareceria só depois do commit, com os dados já gravados.
    await assertStorageWritable(getEnv().STORAGE_PATH);
    if (options.filesDir) {
      const resolved = await resolveLaravelFilesRoot(options.filesDir);
      if (!resolved.ok) {
        throw new ImportAbort(resolved.message);
      }
      ctx.filesRoot = resolved.root;
    }

    if (options.mode === 'files-only') {
      await runFilesOnly(ctx);
      return report;
    }

    await assertEmpty(client);
    const laravel = options.laravel;
    if (laravel === undefined || laravel.url === '' || laravel.appKey === '') {
      throw new ImportAbort(
        'Defina LARAVEL_DATABASE_URL (a cópia do MySQL do Laravel) e LARAVEL_APP_KEY (a APP_KEY do .env do Laravel) antes de importar.',
      );
    }
    const keys = parseLaravelKeys(laravel.appKey, laravel.previousKeys ?? '');
    const open = options.openSource ?? openLaravelSource;
    const timeZone = laravel.timeZone ?? '+00:00';
    report.sourceTimeZone = timeZone;
    source = await open(laravel.url, timeZone);
    await assertLaravelMigrations(source);
    await assertKeyDecrypts(source, keys);
    await countNotImported(source, report);
    await warnApprovalOfOtherVersion(source, report);

    ctx.state = {
      report,
      source,
      laravelKeys: keys,
      importStart: options.now?.() ?? new Date(),
      skipped: new Map(),
      accountTokens: new Map(),
    };

    if (options.mode === 'simulate') {
      await readAll(ctx);
      if (report.hasErrors()) {
        report.fail(
          'A simulação encontrou erros (lista acima): a importação de verdade recusaria. Corrija os dados no Laravel, exporte de novo e simule outra vez.',
        );
      }
      return report;
    }

    await client.query('begin');
    try {
      // A tela de primeiro acesso (e o create-owner) espera esta transação e, depois do commit,
      // encontra `users` com gente e recusa.
      await client.query("set local lock_timeout = '30s'");
      await client.query('select pg_advisory_xact_lock($1)', [FIRST_OWNER_LOCK]);
      await assertEmpty(client);
      await readAll(ctx);
      if (report.hasErrors()) {
        throw new ImportAbort(
          `A importação encontrou erros (lista acima) e foi desfeita. ${NOTHING_WRITTEN} Corrija os dados no Laravel (ou a chave), exporte de novo e rode outra vez (use --simular para conferir antes).`,
        );
      }
      await resetSequences(ctx, source);
      await markImport(client, ctx.state.importStart);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      if (error instanceof ImportAbort) {
        throw error;
      }
      throw new ImportAbort(`${safeMessage(error)} A importação foi desfeita. ${NOTHING_WRITTEN}`);
    }
    report.notes.push(
      'Dados gravados numa transação só, com os ids e ULIDs do Laravel; sequências acertadas (setval) antes de copiar qualquer arquivo.',
    );
    await clearBrandingCache(report, options.invalidateBrandingCache);
    progress('Dados gravados. Copiando os arquivos…');
    await copyFilesPhase(ctx);
    return report;
  } catch (error) {
    report.fail(safeMessage(error));
    return report;
  } finally {
    if (source !== null) {
      await source.close();
    }
    if (locked) {
      await client.query('select pg_advisory_unlock($1)', [IMPORT_LOCK]).catch(() => undefined);
    }
    await client.end().catch(() => undefined);
  }
}

/**
 * Depois do commit: apaga o cache da marca da agência no Redis (`settings:agency`, 1 h). O web
 * fica no ar durante a importação (a tela de login lê a marca); sem isto, o nome e a cor padrão
 * lidos antes do commit continuariam valendo por até 1 h. A versão do cache sobe junto, então uma
 * leitura que começou antes do commit não grava o valor velho depois. Redis fora do ar não desfaz
 * nada (os dados já estão gravados): o relatório diz como limpar à mão.
 */
async function clearBrandingCache(
  report: ImportReport,
  invalidate: (() => Promise<void>) | undefined,
): Promise<void> {
  try {
    await (invalidate ?? invalidateAgencySettingsCache)();
    report.notes.push(
      'Cache da marca da agência no Redis limpo: o nome e a cor importados valem na hora.',
    );
  } catch {
    report.notes.push(
      `O cache da marca da agência no Redis não pôde ser limpo (o Redis não respondeu): o nome e a cor importados podem levar até 1 h para aparecer. Para valer já, com o Redis no ar: docker compose exec redis redis-cli DEL ${agencySettingsCacheKey()}`,
    );
  }
}

async function runFilesOnly(ctx: RunContext): Promise<void> {
  const users = await ctx.client.query<{ has: boolean }>(
    'select exists(select 1 from users) as has',
  );
  if (users.rows[0]?.has !== true) {
    throw new ImportAbort(
      'Nada importado ainda neste banco: rode a importação completa (sem --so-arquivos) primeiro.',
    );
  }
  if (ctx.filesRoot === null) {
    throw new ImportAbort(
      'Informe a pasta dos arquivos com --arquivos=<pasta> (a cópia da pasta storage/app do Laravel).',
    );
  }
  await copyFilesPhase(ctx);
}

async function copyFilesPhase(ctx: RunContext): Promise<void> {
  if (ctx.filesRoot === null) {
    ctx.report.notes.push(
      `Nenhum arquivo copiado (--arquivos não informado). Copie depois com --so-arquivos --arquivos=<pasta storage/app do Laravel>. ${WORKER_AFTER_FILES}`,
    );
    return;
  }
  await copyImportedFiles(
    ctx.client,
    ctx.filesRoot,
    ctx.report,
    ctx.progress,
    ctx.options.beforeFileCopy,
  );
  const files = ctx.report.files;
  if (files.failed > 0) {
    ctx.report.fail(
      `${files.failed} arquivo(s) não foram copiados (disco, permissão ou leitura). Os dados já estão gravados: corrija e rode de novo com --so-arquivos --arquivos=<pasta> (a cópia pula o que já veio). ${WORKER_AFTER_FILES}`,
    );
    return;
  }
  ctx.report.notes.push(await nextStep());
}

/**
 * O próximo passo do relatório: com uma lista do `posts:before-restore` pendente (recomeçar do
 * zero), o after-restore; com a lista ilegível, o que fazer com ela (o worker não publica enquanto
 * ela estiver lá); senão, o fim do 6.9 e o 6.11.
 */
async function nextStep(): Promise<string> {
  const state = await restoreListState();
  if (state.kind === 'pending') {
    return nextStepAfterReimport(state.list);
  }
  return state.kind === 'invalid'
    ? `Próximo passo: antes do 6.11, resolva a lista do posts:before-restore. ${restoreInvalidMessage()}`
    : NEXT_STEP_AFTER_IMPORT;
}

/**
 * A hora da importação, na mesma transação dos dados (`IMPORT_MARK_NAME` em `system_heartbeats`,
 * que não vem do Laravel): o ponto `importacao` dos acessos retirados pelo sistema novo
 * (ARQUITETURA §32). O relógio é o do webapp — o mesmo das revogações que vierem depois.
 */
async function markImport(client: pg.Client, at: Date): Promise<void> {
  await client.query(
    `insert into system_heartbeats (name, last_run_at, last_status, last_message)
     values ($1, $2, 'ok', 'Importação do Laravel')
     on conflict (name) do update set last_run_at = excluded.last_run_at, updated_at = now()`,
    [IMPORT_MARK_NAME, at],
  );
}

// ---------------------------------------------------------------------------
// Pré-checagens

async function assertMigrated(client: pg.Client): Promise<void> {
  let lastWhen = 0;
  try {
    const journal = JSON.parse(
      await readFile(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: Array<{ when: number }> };
    lastWhen = Math.max(0, ...journal.entries.map((entry) => entry.when));
  } catch {
    throw new ImportAbort(
      'As migrations do webapp não foram encontradas (MIGRATIONS_PATH). Rode o importador de dentro da imagem do webapp (docker compose run --rm worker …).',
    );
  }
  const applied = await client
    .query<{ last: string | null }>(
      `select max(created_at)::text as last from ${pgIdent(MIGRATIONS_SCHEMA)}.${pgIdent(MIGRATIONS_TABLE)}`,
    )
    .catch(() => null);
  const last = Number(applied?.rows[0]?.last ?? 0);
  if (last < lastWhen) {
    throw new ImportAbort(
      'O banco do webapp não está com todas as migrations aplicadas. Aplique-as sem subir o site (docker compose run --rm --no-deps worker node /app/worker/dist/migrate.js) e tente de novo.',
    );
  }
}

/** `AAAA-MM-DD HH:MM UTC`, arredondado para o minuto seguinte (o horário a partir do qual vale). */
export function utcMinuteLabel(date: Date): string {
  const ceiled = new Date(Math.ceil(date.getTime() / 60_000) * 60_000);
  return `${ceiled.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

async function assertWorkerStopped(client: pg.Client, now: Date): Promise<void> {
  const result = await client.query<{ last: Date | null }>(
    'select last_run_at as last from system_heartbeats where name = $1',
    [HEARTBEAT_NAME],
  );
  const last = result.rows[0]?.last ?? null;
  const staleMs = WORKER_STALE_MINUTES * 60_000;
  if (last !== null && now.getTime() - last.getTime() < staleMs) {
    // O batimento não diz se o worker já foi desligado: só que bateu há pouco. Recém-desligado,
    // a importação passa a ser aceita 20 min depois do último batimento — a mensagem diz quando,
    // em vez de repetir "desligue-o" até lá.
    throw new ImportAbort(
      `O worker do webapp está ligado ou foi desligado há pouco (último batimento em ${last.toISOString().slice(0, 16).replace('T', ' ')} UTC, há menos de ${WORKER_STALE_MINUTES} min): ligado, ele começaria a publicar e a gerar arquivos no meio da importação. Desligue-o (docker compose stop worker) e rode de novo a partir de ${utcMinuteLabel(new Date(last.getTime() + staleMs))} (${WORKER_STALE_MINUTES} min depois do último batimento; se o worker continuar ligado, ele bate de novo a cada 5 min e esse horário avança).`,
    );
  }
}

/**
 * `STORAGE_PATH` existe, é pasta e aceita gravação (um arquivo de teste criado e apagado). Sem
 * isso a cópia dos arquivos falharia só depois do commit, com os dados já gravados.
 */
async function assertStorageWritable(storagePath: string): Promise<void> {
  const where = `A pasta de arquivos do webapp (STORAGE_PATH, ${storagePath})`;
  const volume =
    'No Docker é o volume storage, montado em /data/storage no serviço worker: rode o importador com docker compose run --rm --no-deps … worker, que monta o mesmo volume.';
  try {
    const info = await stat(storagePath);
    if (!info.isDirectory()) {
      throw new ImportAbort(`${where} não é uma pasta. ${volume} ${NOTHING_WRITTEN}`);
    }
  } catch (error) {
    if (error instanceof ImportAbort) throw error;
    throw new ImportAbort(`${where} não existe ou não pode ser lida. ${volume} ${NOTHING_WRITTEN}`);
  }
  const probe = path.join(storagePath, `.importacao-teste-${newUlid()}`);
  try {
    const handle = await open(probe, 'wx', 0o600);
    await handle.close();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const reason =
      code === 'ENOSPC'
        ? 'está sem espaço em disco (libere espaço: df -h na VPS)'
        : code === 'EROFS'
          ? 'está montada só para leitura'
          : 'não aceita gravação (permissão: o container roda como o usuário node)';
    throw new ImportAbort(`${where} ${reason}. ${volume} ${NOTHING_WRITTEN}`);
  } finally {
    await rm(probe, { force: true }).catch(() => undefined);
  }
}

async function assertEmpty(client: pg.Client): Promise<void> {
  const filled: string[] = [];
  for (const spec of TABLE_SPECS) {
    const table = tableNameOf(spec);
    const result = await client.query<{ has: boolean }>(
      `select exists(select 1 from ${pgIdent(table)}) as has`,
    );
    if (result.rows[0]?.has === true) {
      filled.push(table);
    }
  }
  if (filled.length > 0) {
    throw new ImportAbort(
      `O banco do webapp já tem dados (${filled.join(', ')}): a importação só roda num banco vazio, para nada se misturar (nem um proprietário criado pela tela de primeiro acesso). ${START_OVER}`,
    );
  }
}

async function assertLaravelMigrations(source: LaravelSource): Promise<void> {
  if (!(await source.tableExists('migrations'))) {
    throw new ImportAbort(
      'O banco de LARAVEL_DATABASE_URL não tem a tabela migrations: não parece ser o banco do Laravel. Confira a URL e a cópia importada no MySQL temporário.',
    );
  }
  const rows = await source.query<{ migration: string }>(
    'SELECT migration FROM migrations ORDER BY id',
  );
  const { missing, unknown } = compareMigrations(rows.map((row) => String(row.migration)));
  if (missing.length > 0) {
    throw new ImportAbort(
      `O banco do Laravel não tem todas as migrations que o importador conhece (faltam: ${missing.join(', ')}). Atualize o Laravel (php artisan migrate pelo console /manutencao), exporte o banco de novo e rode outra vez.`,
    );
  }
  if (unknown.length > 0) {
    throw new ImportAbort(
      `O banco do Laravel tem migrations que este importador não conhece (${unknown.join(', ')}): ele é mais novo que o webapp. Atualize o webapp antes de importar.`,
    );
  }
}

/** Confere a chave logo de início com um valor cifrado de verdade (MAC errado → recusa já). */
async function assertKeyDecrypts(source: LaravelSource, keys: Buffer[]): Promise<void> {
  const probes = [
    "SELECT access_token AS v FROM social_accounts WHERE access_token IS NOT NULL AND access_token <> '' LIMIT 1",
    "SELECT access_token AS v FROM cloud_connections WHERE access_token IS NOT NULL AND access_token <> '' LIMIT 1",
    "SELECT two_factor_secret AS v FROM users WHERE two_factor_secret IS NOT NULL AND two_factor_secret <> '' LIMIT 1",
  ];
  for (const sql of probes) {
    const [row] = await source.query<{ v: unknown }>(sql);
    if (row === undefined) {
      continue;
    }
    try {
      decryptLaravelString(String(row.v), keys);
    } catch (error) {
      if (error instanceof LaravelDecryptError && error.reason === 'mac') {
        throw new ImportAbort(
          `A LARAVEL_APP_KEY não decifra os tokens do Laravel (o MAC não confere). Use a APP_KEY do .env do Laravel em produção (e LARAVEL_PREVIOUS_KEYS com as APP_PREVIOUS_KEYS, se houver). ${NOTHING_WRITTEN}`,
        );
      }
      throw new ImportAbort(
        `Um valor cifrado do Laravel não está no formato esperado (${error instanceof LaravelDecryptError ? error.reason : 'desconhecido'}). Confira se o banco é a cópia do Laravel. ${NOTHING_WRITTEN}`,
      );
    }
    return;
  }
}

async function countNotImported(source: LaravelSource, report: ImportReport): Promise<void> {
  for (const { table, reason } of NOT_IMPORTED_TABLES) {
    if (await source.tableExists(table)) {
      report.notImportedTable(table, await source.countRows(table), reason);
    }
  }
  const queued = report.notImported.get('jobs')?.rows ?? 0;
  if (queued > 0) {
    report.laravelQueue = await summarizeLaravelQueue(source, IMPORT_BATCH_SIZE);
  }
}

/** Nome de classe PHP (sem o namespace): só letras, dígitos e sublinhado. */
const PHP_CLASS = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Os jobs que ficaram na fila do Laravel (tabela `jobs`), por tipo: o `displayName` do payload (o
 * nome da notificação ou do job) sem o namespace. Só o nome da classe sai daqui — o resto do
 * payload (destinatário, token do convite, link) nunca é lido para o relatório. Payload que não
 * é JSON ou sem nome de classe conta como "desconhecido".
 */
async function summarizeLaravelQueue(
  source: LaravelSource,
  batch: number,
): Promise<LaravelQueueSummary> {
  const byJob = new Map<string, number>();
  let total = 0;
  for await (const rows of keysetBatches(source, { table: 'jobs', batch, select: 'id, payload' })) {
    for (const row of rows) {
      total += 1;
      let name = 'desconhecido';
      try {
        const payload = JSON.parse(String(row.payload ?? '')) as { displayName?: unknown };
        const last =
          typeof payload.displayName === 'string'
            ? payload.displayName.split('\\').at(-1)
            : undefined;
        if (last !== undefined && PHP_CLASS.test(last)) {
          name = last;
        }
      } catch {
        // payload ilegível: fica "desconhecido"
      }
      byJob.set(name, (byJob.get(name) ?? 0) + 1);
    }
  }
  return { total, byJob };
}

/**
 * Posts aprovados ou agendados, de cliente não arquivado, com a aprovação exigida e de outra
 * versão (no Laravel, o reagendamento pelo calendário criava versão nova sem levar a aprovação,
 * INSTAGRAM-228): o despachante não os publica até o cliente aprovar a versão atual. O relatório
 * lista os ULIDs e o que fazer (os dados entram como estão).
 */
async function warnApprovalOfOtherVersion(
  source: LaravelSource,
  report: ImportReport,
): Promise<void> {
  const rows = await source.query<{ ulid: string }>(
    `SELECT p.ulid AS ulid FROM posts p JOIN clients c ON c.id = p.client_id
     WHERE p.deleted_at IS NULL AND c.deleted_at IS NULL
       AND p.status IN ('approved', 'scheduled')
       AND p.approval_status <> 'not_required'
       AND (p.approved_version IS NULL OR p.approved_version <> p.current_version)
     ORDER BY p.id`,
  );
  for (const row of rows) {
    const ulid = String(row.ulid ?? '');
    report.warn(
      'posts',
      'approval_other_version',
      APPROVAL_OTHER_VERSION_WARNING,
      /^[0-9A-HJKMNP-TV-Z]{26}$/.test(ulid) ? ulid : null,
    );
  }
}

// ---------------------------------------------------------------------------
// Leitura, conversão e gravação

interface Deferred {
  id: number;
  out: Record<string, unknown>;
  /** Ids da própria tabela que ainda não entraram. */
  waitFor: number[];
}

async function readAll(ctx: RunContext): Promise<void> {
  for (const spec of TABLE_SPECS) {
    await processTable(ctx, spec);
  }
}

function idOf(row: SourceRow, key: string): number {
  return Number(row[key]);
}

function markSkipped(ctx: RunContext, table: string, id: number): void {
  const state = ctx.state as ImportState;
  let set = state.skipped.get(table);
  if (set === undefined) {
    set = new Set();
    state.skipped.set(table, set);
  }
  if (Number.isSafeInteger(id)) {
    set.add(id);
  }
}

function markImported(ctx: RunContext, table: string, id: number): void {
  if (Number.isSafeInteger(id)) {
    ctx.imported.get(table)?.add(id);
  }
}

type Resolution = { kind: 'ok'; waitFor: number[] } | { kind: 'skip'; reason: string };

/**
 * Confere as chaves estrangeiras da linha convertida contra o que já entrou: referência a uma
 * linha que não entrou (pessoa removida por exclusão LGPD, pedido repetido) vira nulo na coluna
 * anulável e tira a linha na obrigatória (como `set null`/`cascade`); referência a um registro
 * que não existe no Laravel vira nulo com aviso (anulável) ou recusa (obrigatória); referência à
 * própria tabela que ainda não entrou espera (`waitFor`).
 */
function resolveReferences(
  ctx: RunContext,
  table: string,
  fks: readonly ForeignKeyInfo[],
  out: Record<string, unknown>,
  ownId: number,
  pendingInBatch: ReadonlySet<number>,
): Resolution {
  const state = ctx.state as ImportState;
  const waitFor: number[] = [];
  for (const fk of fks) {
    const value = out[fk.property];
    if (value === null || value === undefined) {
      continue;
    }
    const ref = Number(value);
    const imported = ctx.imported.get(fk.parent);
    if (fk.parent === table && (ref === ownId || pendingInBatch.has(ref))) {
      continue;
    }
    if (imported?.has(ref)) {
      continue;
    }
    if (state.skipped.get(fk.parent)?.has(ref)) {
      if (!fk.nullable) {
        return { kind: 'skip', reason: `linha(s) ligada(s) a ${fk.parent} que não entrou` };
      }
      out[fk.property] = null;
      ctx.report.warn(
        table,
        `ref-skipped:${fk.column}`,
        `${fk.column}: aponta para ${fk.parent} que não entrou (ex.: pessoa removida por exclusão LGPD no Laravel); gravado vazio`,
        ownId,
      );
      continue;
    }
    if (fk.parent === table) {
      waitFor.push(ref);
      continue;
    }
    if (fk.nullable) {
      out[fk.property] = null;
      ctx.report.warn(
        table,
        `ref-missing:${fk.column}`,
        `${fk.column}: aponta para um registro de ${fk.parent} que não existe no Laravel; gravado vazio`,
        ownId,
      );
      continue;
    }
    ctx.report.error(
      table,
      `ref-missing:${fk.column}`,
      `${fk.column}: aponta para um registro de ${fk.parent} que não existe no Laravel (chave estrangeira quebrada)`,
      ownId,
    );
  }
  return { kind: 'ok', waitFor };
}

async function processTable(ctx: RunContext, spec: TableSpec): Promise<void> {
  const state = ctx.state as ImportState;
  const table = tableNameOf(spec);
  const key = spec.key ?? 'id';
  const fks = foreignKeysOf(spec);
  const deferred: Deferred[] = [];
  ctx.progress(`Lendo ${table}…`);
  for await (const batch of keysetBatches(state.source, {
    table,
    key,
    batch: ctx.batchSize,
    ...(spec.select === undefined ? {} : { select: spec.select }),
    ...(spec.from === undefined ? {} : { from: spec.from }),
  })) {
    ctx.report.read(table, batch.length);
    const extra = spec.prepare === undefined ? undefined : await spec.prepare(batch, state);
    const ready: Array<Record<string, unknown>> = [];
    const readyIds = new Set<number>();
    for (const row of batch) {
      const id = idOf(row, key);
      const reason = spec.skip?.(row, extra, state) ?? null;
      if (reason !== null) {
        ctx.report.skipped(table, reason);
        markSkipped(ctx, table, id);
        continue;
      }
      const out = convertRow(spec, row, extra, state);
      const resolution = resolveReferences(ctx, table, fks, out, id, readyIds);
      if (resolution.kind === 'skip') {
        ctx.report.skipped(table, resolution.reason);
        markSkipped(ctx, table, id);
        continue;
      }
      if (resolution.waitFor.length > 0) {
        deferred.push({ id, out, waitFor: resolution.waitFor });
        continue;
      }
      ready.push(out);
      readyIds.add(id);
      await checkFilesOfRow(ctx, table, out, row, id);
    }
    await insertRows(ctx, spec, ready);
    for (const id of readyIds) {
      markImported(ctx, table, id);
    }
  }
  await flushDeferred(ctx, spec, deferred);
}

/**
 * As linhas que apontavam para outra da mesma tabela que ainda não tinha entrado (a pasta-mãe
 * criada depois da filha, o post do grupo de irmãos com id maior): entram assim que o alvo
 * entra, sem UPDATE depois (um UPDATE em `posts` somaria `lock_version`, que fica 0). Ciclo:
 * entram juntas numa instrução só (o Postgres confere as chaves no fim dela).
 */
async function flushDeferred(ctx: RunContext, spec: TableSpec, deferred: Deferred[]) {
  const table = tableNameOf(spec);
  let pending = deferred;
  while (pending.length > 0) {
    const imported = ctx.imported.get(table) ?? new Set<number>();
    const ready = pending.filter((item) => item.waitFor.every((ref) => imported.has(ref)));
    if (ready.length === 0) {
      const pendingIds = new Set(pending.map((item) => item.id));
      const fks = foreignKeysOf(spec).filter((fk) => fk.parent === table);
      for (const item of pending) {
        for (const fk of fks) {
          const ref = item.out[fk.property];
          if (
            ref !== null &&
            ref !== undefined &&
            !pendingIds.has(Number(ref)) &&
            !imported.has(Number(ref))
          ) {
            item.out[fk.property] = null;
            ctx.report.warn(
              table,
              `ref-missing:${fk.column}`,
              `${fk.column}: aponta para um registro de ${table} que não existe no Laravel; gravado vazio`,
              item.id,
            );
          }
        }
      }
      // O que sobrou aponta só para dentro do próprio grupo: entra junto.
      await insertRows(
        ctx,
        spec,
        pending.map((item) => item.out),
        true,
      );
      for (const item of pending) markImported(ctx, table, item.id);
      return;
    }
    await insertRows(
      ctx,
      spec,
      ready.map((item) => item.out),
    );
    for (const item of ready) markImported(ctx, table, item.id);
    const readySet = new Set(ready);
    pending = pending.filter((item) => !readySet.has(item));
  }
}

async function insertRows(
  ctx: RunContext,
  spec: TableSpec,
  rows: Array<Record<string, unknown>>,
  singleStatement = false,
): Promise<void> {
  if (rows.length === 0) {
    return;
  }
  const table = tableNameOf(spec);
  ctx.report.imported(table, rows.length);
  if (ctx.options.mode !== 'import' || ctx.report.hasErrors()) {
    return; // simulação, ou já há erro: só lê o resto para o relatório listar tudo
  }
  const size = singleStatement ? rows.length : ctx.batchSize;
  for (let start = 0; start < rows.length; start += size) {
    const chunk = rows.slice(start, start + size) as never[];
    if (spec.identity) {
      await ctx.db.insert(spec.table).overridingSystemValue().values(chunk);
    } else {
      await ctx.db.insert(spec.table).values(chunk);
    }
  }
}

async function checkFilesOfRow(
  ctx: RunContext,
  table: string,
  out: Record<string, unknown>,
  row: SourceRow,
  id: number,
): Promise<void> {
  if (ctx.options.mode !== 'simulate' || ctx.filesRoot === null) {
    return;
  }
  if (table === 'media_assets' && row.deleted_at !== null && row.deleted_at !== undefined) {
    // O Laravel apaga os arquivos ao excluir a mídia (DeleteMediaAsset): nada a procurar.
    if ((FILE_PROPERTIES.media_assets ?? []).some(([property]) => isFilled(out[property]))) {
      ctx.report.files.deletedMedia += 1;
    }
    return;
  }
  for (const [property, column, ownerProperty] of FILE_PROPERTIES[table] ?? []) {
    const value = out[property];
    if (typeof value !== 'string' || value === '') {
      continue;
    }
    const owner = Number(out[ownerProperty] ?? row[ownerProperty]);
    const check = checkLaravelPath(value, owner);
    const outcome = check.ok ? await checkLaravelFile(ctx.filesRoot, check.path) : 'refused';
    const ref = { table, id, column, clientId: owner, path: value };
    if (outcome === 'present') {
      ctx.report.files.found += 1;
    } else {
      recordFileOutcome(ctx.report, ref, outcome);
    }
  }
}

function isFilled(value: unknown): boolean {
  return typeof value === 'string' && value !== '';
}

/**
 * `setval` de todas as sequências: o maior id importado ou o último que o Laravel já entregou
 * (`AUTO_INCREMENT` − 1), o que for maior — um id que o Laravel já usou (cliente excluído no
 * Laravel) nunca volta, e a varredura de pastas órfãs (§30) o enxerga como entregue.
 */
async function resetSequences(ctx: RunContext, source: LaravelSource): Promise<void> {
  for (const spec of TABLE_SPECS) {
    if (!spec.identity) {
      continue;
    }
    const table = tableNameOf(spec);
    const max = await ctx.client.query<{ max: string | null }>(
      `select max(id)::text as max from ${pgIdent(table)}`,
    );
    const highest = Math.max(
      Number(max.rows[0]?.max ?? 0),
      ((await source.autoIncrement(table)) ?? 1) - 1,
    );
    if (highest >= 1) {
      await ctx.client.query('select setval(pg_get_serial_sequence($1, $2), $3, true)', [
        table,
        'id',
        highest,
      ]);
    } else {
      await ctx.client.query('select setval(pg_get_serial_sequence($1, $2), 1, false)', [
        table,
        'id',
      ]);
    }
  }
}
