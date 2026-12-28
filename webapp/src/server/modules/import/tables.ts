import 'server-only';
import { getTableColumns, getTableName } from 'drizzle-orm';
import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import { ulid } from 'ulid';
import {
  isLegacyHash,
  isWellFormedLegacyHash,
  LEGACY_BCRYPT_COST,
  legacyHashCost,
} from '@/server/auth/password';
import {
  activityLog,
  approvalLinks,
  approvals,
  briefs,
  calendarEvents,
  campaigns,
  clientSettings,
  clients,
  clientUser,
  cloudConnections,
  comments,
  hashtagSets,
  invitations,
  mediaAssets,
  mediaFolders,
  metricsAccountDaily,
  metricsPost,
  notifications,
  postMedia,
  posts,
  postVersions,
  publishingQuotas,
  publishLogs,
  reports,
  settings,
  socialAccounts,
  tasks,
  users,
} from '@/server/db/schema';
import { LARAVEL_COMMENTABLE_TYPES } from '@/server/db/schema/morph';
import { encryptSecret } from '@/server/lib/crypto';
import { maskPayloadSecrets } from '@/server/lib/secret-mask';
import { isUlid } from '@/server/lib/ulid';
import { MediaProcessingStatus } from '@/shared/enums';
import { PUBLISH_UNCONFIRMED_META_KEY } from '@/shared/rules/publishing';
import {
  type CellContext,
  INT_RANGES,
  parseMysqlDate,
  parseMysqlDateTime,
  stripImportedControls,
  toBoolean,
  toDecimal,
  toInteger,
  toJson,
  toText,
} from './convert';
import { decryptLaravelString, LaravelDecryptError, looksPhpSerialized } from './laravel-crypto';
import type { LaravelSource, SourceRow } from './mysql-source';
import type { ImportReport } from './report';
import {
  checkLaravelPath,
  mapAuditProperties,
  mapMorphClass,
  mapNotificationType,
  type PublishLogView,
  pickPrimaryRole,
  scrubTokenParams,
  shouldMarkPublishUnconfirmed,
  supersededAgencySettings,
  supersededPendingApprovals,
} from './rules';

/**
 * As tabelas do Laravel que entram no webapp, na ordem das chaves estrangeiras, e como cada
 * coluna é convertida (ARQUITETURA §31). A conversão padrão sai do schema do Drizzle (o tipo da
 * coluna, se aceita nulo, os valores do enum): as colunas têm os nomes do Laravel. As exceções —
 * segredos cifrados, caminhos de arquivo, referências a pessoas que não entram, classes
 * polimórficas, a marca `publish_unconfirmed` — ficam nas `overrides` e nos ganchos de cada
 * tabela.
 */

export interface ImportState {
  report: ImportReport;
  source: LaravelSource;
  laravelKeys: Buffer[];
  importStart: Date;
  /**
   * Linhas que não entraram, por tabela (pessoa do portal removida por uma exclusão LGPD,
   * pedido de aprovação repetido…): quem aponta para elas fica com a referência vazia (coluna
   * anulável) ou também não entra (obrigatória), como o `set null`/`cascade` das chaves.
   */
  skipped: Map<string, Set<number>>;
  /** Tokens decifrados por conta social, só para mascarar o `raw` das métricas (nunca gravados). */
  accountTokens: Map<number, string[]>;
}

type Override =
  /** Coluna do webapp que o Laravel não tem, ou valor descartado: fica o padrão / nulo. */
  | { kind: 'null' }
  /** Cast `encrypted` do Laravel → `encryptSecret` do webapp. */
  | { kind: 'encrypted' }
  /** Caminho de arquivo dentro de `clients/{id}/` (o id vem da coluna `clientColumn` da linha). */
  | { kind: 'path'; clientColumn: string }
  /** Classe PHP polimórfica → apelido do webapp (`allowed`: só esses; outro valor recusa). */
  | { kind: 'morph'; allowed?: readonly string[] }
  | { kind: 'custom'; convert: (value: unknown, row: SourceRow, ctx: CellContext) => unknown };

export interface TableSpec {
  table: PgTable;
  /** Tem `id` identity (insere com `OVERRIDING SYSTEM VALUE` e acerta a sequência). */
  identity: boolean;
  /** Coluna da chave dos lotes no MySQL (padrão `id`). */
  key?: string;
  /** SELECT com colunas a mais (JOIN), com a tabela principal como `t`. */
  select?: string;
  from?: string;
  overrides?: Record<string, Override>;
  /** Dados de apoio de um lote (papéis, logs, pedidos irmãos), lidos por chave. */
  prepare?: (rows: SourceRow[], state: ImportState) => Promise<unknown>;
  /** Motivo para pular a linha inteira (`null` = entra). */
  skip?: (row: SourceRow, extra: unknown, state: ImportState) => string | null;
  /** Ajustes finais na linha convertida (chaves do Drizzle, camelCase). */
  finalize?: (
    out: Record<string, unknown>,
    row: SourceRow,
    extra: unknown,
    state: ImportState,
    ctx: (column: string) => CellContext,
  ) => void;
}

/** Tabelas do Laravel que não entram no webapp, com o motivo (vai para o relatório). */
export const NOT_IMPORTED_TABLES: ReadonlyArray<{ table: string; reason: string }> = [
  {
    table: 'password_reset_tokens',
    reason:
      'pedidos de redefinição do Laravel (token em bcrypt, valem 60 min): a pessoa pede de novo em "Esqueci a senha"',
  },
  { table: 'sessions', reason: 'sessões do Laravel: todos entram de novo no webapp' },
  { table: 'cache', reason: 'cache do framework (o webapp usa o Redis)' },
  { table: 'cache_locks', reason: 'travas do cache do framework' },
  { table: 'jobs', reason: 'fila do Laravel (o webapp usa o BullMQ)' },
  { table: 'job_batches', reason: 'lotes da fila do Laravel' },
  { table: 'failed_jobs', reason: 'jobs falhados do Laravel (o BullMQ não tem equivalente)' },
  {
    table: 'system_heartbeats',
    reason:
      'batimento do cron do Laravel: o worker grava o dele ao subir (copiar daria "worker parado" falso)',
  },
  { table: 'permissions', reason: 'matriz de permissões do spatie (vive no código do webapp)' },
  { table: 'role_has_permissions', reason: 'matriz de permissões do spatie' },
  { table: 'model_has_permissions', reason: 'permissões avulsas do spatie (o webapp não tem)' },
  { table: 'roles', reason: 'lidos para o papel de cada pessoa (users.role)' },
  {
    table: 'migrations',
    reason: 'controle de versão do banco do Laravel (conferido na pré-checagem)',
  },
  { table: 'model_has_roles', reason: 'lidos para o papel de cada pessoa (users.role)' },
];

/** O texto como veio do MySQL, sem limpar nada (caminho de arquivo: a checagem decide). */
function rawText(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return Buffer.isBuffer(value) ? value.toString('utf8') : String(value);
}

/** Colunas de `bigint` que são chave (estouro recusa); as outras (contagens) viram nulo. */
function isKeyColumn(name: string): boolean {
  return name === 'id' || name.endsWith('_id') || name === 'created_by' || name.endsWith('_by');
}

function tokenPlain(value: unknown, ctx: CellContext, state: ImportState): string | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  try {
    const plain = decryptLaravelString(String(value), state.laravelKeys);
    if (looksPhpSerialized(plain)) {
      ctx.sink.warn(
        ctx.table,
        `serialized:${ctx.column}`,
        `${ctx.column}: o valor decifrado é uma serialização do PHP (gravado com Crypt::encrypt, não com o cast encrypted); entra como está, igual ao que o Laravel usava — se a integração der erro, reconecte a conta`,
        ctx.id,
      );
    }
    return plain;
  } catch (error) {
    const reason = error instanceof LaravelDecryptError ? error.reason : 'decrypt';
    ctx.sink.error(
      ctx.table,
      `decrypt:${ctx.column}:${reason}`,
      reason === 'mac'
        ? `${ctx.column}: o MAC do valor cifrado não confere com a LARAVEL_APP_KEY (nem com LARAVEL_PREVIOUS_KEYS) — chave errada ou dado adulterado`
        : `${ctx.column}: valor cifrado fora do formato do Laravel ou impossível de decifrar`,
      ctx.id,
    );
    return null;
  }
}

/**
 * Converte uma linha do MySQL na linha do Drizzle (chaves camelCase). Problemas vão para o
 * relatório; a linha com erro continua sendo lida (para o relatório listar todos), mas nada
 * mais é gravado.
 */
export function convertRow(
  spec: TableSpec,
  row: SourceRow,
  extra: unknown,
  state: ImportState,
): Record<string, unknown> {
  const tableName = getTableName(spec.table);
  const id = (row[spec.key ?? 'id'] as number | string | undefined) ?? null;
  const cell = (column: string): CellContext => ({
    table: tableName,
    column,
    id: typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id,
    sink: state.report,
  });
  const out: Record<string, unknown> = {};
  const columns = getTableColumns(spec.table) as Record<string, PgColumn>;
  const createdAt = parseMysqlDateTime(row.created_at).date;

  for (const [property, column] of Object.entries(columns)) {
    const name = column.name;
    const ctx = cell(name);
    const override = spec.overrides?.[name];
    if (!(name in row) && override?.kind !== 'custom') {
      continue; // coluna só do webapp (lock_version, processing_status, role…): fica o padrão
    }
    const value = row[name];
    if (override !== undefined) {
      switch (override.kind) {
        case 'null':
          out[property] = null;
          continue;
        case 'encrypted': {
          const plain = tokenPlain(value, ctx, state);
          out[property] = plain === null ? null : encryptSecret(plain);
          continue;
        }
        case 'path': {
          // Sem tirar nada: a checagem recusa o caminho inteiro, com o valor cru — o NUL
          // também (o `toText` o tiraria, e "clients/1/a\u0000b.jpg" viraria outro nome de
          // arquivo, que existiria por acaso; "consertar" o texto apontaria para outro arquivo).
          const raw = rawText(value);
          const ownerValue = row[override.clientColumn];
          if (raw === null || raw === '' || ownerValue === null || ownerValue === undefined) {
            // Sem dono (linha órfã do LEFT JOIN): a chave estrangeira obrigatória já recusa.
            out[property] = null;
            continue;
          }
          const owner = Number(ownerValue);
          const check = checkLaravelPath(raw, owner);
          if (check.ok) {
            out[property] = check.path;
          } else {
            state.report.warn(
              tableName,
              `path:${name}:${check.reason}`,
              `${name}: caminho de arquivo recusado (${check.reason}); o arquivo não é copiado e a tela mostra indisponível`,
              ctx.id,
            );
            out[property] = null;
          }
          continue;
        }
        case 'morph': {
          const text = toText(value, ctx);
          if (text === null) {
            out[property] = null;
            continue;
          }
          const mapped = mapMorphClass(text);
          if (override.allowed !== undefined && !override.allowed.includes(mapped.type)) {
            state.report.error(
              tableName,
              `morph:${name}`,
              `${name}: tipo polimórfico desconhecido (o webapp aceita ${override.allowed.join(', ')})`,
              ctx.id,
            );
          } else if (!mapped.known) {
            state.report.warn(
              tableName,
              `morph:${name}`,
              `${name}: classe que o webapp não conhece, gravada pelo nome curto`,
              ctx.id,
            );
          }
          out[property] = mapped.type;
          continue;
        }
        case 'custom':
          out[property] = override.convert(value, row, ctx);
          continue;
      }
    }
    out[property] = convertByType(column, value, ctx, createdAt, state);
  }
  spec.finalize?.(out, row, extra, state, cell);
  return out;
}

function convertByType(
  column: PgColumn,
  value: unknown,
  ctx: CellContext,
  createdAt: Date | null,
  state: ImportState,
): unknown {
  const name = column.name;
  const required = column.notNull && !column.hasDefault;
  const missing = value === null || value === undefined;
  switch (column.columnType) {
    case 'PgBigInt53': {
      const number = toInteger(value, 0, INT_RANGES.bigint[1]);
      if (number === undefined) {
        if (isKeyColumn(name)) {
          ctx.sink.error(
            ctx.table,
            `range:${name}`,
            `${name}: número fora da faixa do webapp`,
            ctx.id,
          );
        } else {
          ctx.sink.warn(
            ctx.table,
            `range:${name}`,
            `${name}: número fora da faixa, gravado como indisponível (nulo)`,
            ctx.id,
          );
        }
        return null;
      }
      return requiredOrValue(number, required, ctx);
    }
    case 'PgInteger':
    case 'PgSmallInt': {
      const range = column.columnType === 'PgSmallInt' ? INT_RANGES.smallint : INT_RANGES.integer;
      const number = toInteger(value, range[0], range[1]);
      if (number === undefined) {
        ctx.sink.error(
          ctx.table,
          `range:${name}`,
          `${name}: número fora da faixa do webapp`,
          ctx.id,
        );
        return null;
      }
      return number === null && column.hasDefault
        ? undefined
        : requiredOrValue(number, required, ctx);
    }
    case 'PgNumericNumber':
    case 'PgNumeric': {
      const number = toDecimal(value);
      if (number === undefined) {
        ctx.sink.warn(
          ctx.table,
          `decimal:${name}`,
          `${name}: decimal inválido, gravado como indisponível (nulo)`,
          ctx.id,
        );
        return null;
      }
      return number;
    }
    case 'PgBoolean': {
      const bool = toBoolean(value);
      return bool === null && column.hasDefault ? undefined : bool;
    }
    case 'PgTimestamp': {
      const { date, invalid } = parseMysqlDateTime(value);
      if (name === 'created_at') {
        if (invalid) {
          ctx.sink.warn(
            ctx.table,
            'date:created_at',
            'created_at: data inválida, gravada como a data da importação',
            ctx.id,
          );
        }
        return date ?? state.importStart;
      }
      if (name === 'updated_at') {
        if (invalid) {
          ctx.sink.warn(
            ctx.table,
            'date:updated_at',
            'updated_at: data inválida, gravada como a de criação',
            ctx.id,
          );
        }
        return date ?? createdAt ?? state.importStart;
      }
      if (invalid && !required) {
        ctx.sink.warn(
          ctx.table,
          `date:${name}`,
          `${name}: data zerada ou inválida, gravada como vazia (nulo)`,
          ctx.id,
        );
        return null;
      }
      if (date === null && required) {
        // Obrigatória e zerada: a data de criação da linha (ou a da importação), com aviso.
        const fallback = createdAt ?? state.importStart;
        ctx.sink.warn(
          ctx.table,
          `date:${name}`,
          `${name}: data obrigatória zerada ou inválida, corrigida para a data de criação da linha`,
          ctx.id,
        );
        if (name === 'collected_at') {
          return new Date(
            Date.UTC(fallback.getUTCFullYear(), fallback.getUTCMonth(), fallback.getUTCDate()),
          );
        }
        return fallback;
      }
      return date;
    }
    case 'PgDateString': {
      const { day, invalid } = parseMysqlDate(value);
      if (invalid || (day === null && required)) {
        if (required) {
          ctx.sink.error(
            ctx.table,
            `date:${name}`,
            `${name}: data obrigatória zerada ou inválida`,
            ctx.id,
          );
        } else {
          ctx.sink.warn(
            ctx.table,
            `date:${name}`,
            `${name}: data zerada ou inválida, gravada como vazia (nulo)`,
            ctx.id,
          );
        }
        return null;
      }
      return day;
    }
    case 'PgJsonb': {
      const parsed = toJson(value, ctx, { required: column.notNull });
      return parsed === null && column.notNull && column.hasDefault ? undefined : parsed;
    }
    case 'PgUUID':
      return toText(value, ctx);
    case 'PgText': {
      const text = toText(value, ctx);
      const values = (column as PgColumn & { enumValues?: readonly string[] }).enumValues;
      if (text === null) {
        if (missing && column.hasDefault) {
          return undefined;
        }
        return requiredOrValue(null, required, ctx);
      }
      if (values !== undefined && values.length > 0 && !values.includes(text)) {
        ctx.sink.error(
          ctx.table,
          `enum:${name}`,
          `${name}: valor desconhecido (o webapp aceita ${values.join(', ')}) — corrija no Laravel e exporte de novo`,
          ctx.id,
        );
        return null;
      }
      if (name === 'ulid' && !isUlid(text)) {
        ctx.sink.error(ctx.table, 'ulid', 'ulid: valor que não é um ULID válido', ctx.id);
        return null;
      }
      return text;
    }
    default:
      return value;
  }
}

function requiredOrValue<T>(value: T | null, required: boolean, ctx: CellContext): T | null {
  if (value === null && required) {
    ctx.sink.error(
      ctx.table,
      `required:${ctx.column}`,
      `${ctx.column}: valor obrigatório vazio`,
      ctx.id,
    );
  }
  return value;
}

/** Linha de log do motor lida do MySQL (para a marca `publish_unconfirmed`). */
function logView(row: SourceRow | undefined, state: ImportState): PublishLogView | null {
  if (row === undefined) {
    return null;
  }
  let response: unknown = null;
  try {
    response =
      row.response === null || row.response === undefined ? null : JSON.parse(String(row.response));
  } catch {
    state.report.warn(
      'publish_logs',
      'json:response',
      'response: JSON inválido (lido como vazio para a marca do post)',
      Number(row.id),
    );
  }
  return { stage: String(row.stage), succeeded: toBoolean(row.succeeded) === true, response };
}

function ids(rows: SourceRow[], column = 'id'): number[] {
  return rows.map((row) => Number(row[column])).filter((value) => Number.isSafeInteger(value));
}

function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(', ');
}

const MYSQL_USER_CLASS = 'App\\Models\\User';

function skippedUser(state: ImportState, id: unknown): boolean {
  return state.skipped.get('users')?.has(Number(id)) === true;
}

function decryptQuietly(value: unknown, state: ImportState): string | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  try {
    return decryptLaravelString(String(value), state.laravelKeys);
  } catch {
    return null; // o erro já foi para o relatório na conversão da coluna
  }
}

/**
 * Ordem das chaves estrangeiras: quem é apontado vem antes de quem aponta. As referências da
 * tabela a ela mesma (pasta-mãe, post do grupo de irmãos, resposta de comentário) são resolvidas
 * na importação (`importer.ts`): a linha que aponta para uma que ainda não entrou espera por ela.
 */
export const TABLE_SPECS: readonly TableSpec[] = [
  {
    table: users,
    identity: true,
    overrides: {
      // 2FA e "lembrar-me" do Laravel: o webapp não tem 2FA nem o cookie de lembrar (decisão,
      // ARQUITETURA §31). Os segredos não são copiados (nem decifrados).
      two_factor_secret: { kind: 'null' },
      two_factor_recovery_codes: { kind: 'null' },
      two_factor_confirmed_at: { kind: 'null' },
      remember_token: { kind: 'null' },
    },
    async prepare(rows, state) {
      const userIds = ids(rows);
      if (userIds.length === 0) {
        return { roles: new Map(), links: new Map() };
      }
      const roleRows = await state.source.query<{ model_id: number | string; name: string }>(
        `SELECT mhr.model_id, r.name FROM model_has_roles mhr JOIN roles r ON r.id = mhr.role_id WHERE mhr.model_type = ? AND mhr.model_id IN (${placeholders(userIds)}) ORDER BY mhr.model_id, r.id`,
        [MYSQL_USER_CLASS, ...userIds],
      );
      const roles = new Map<number, string[]>();
      for (const row of roleRows) {
        const list = roles.get(Number(row.model_id)) ?? [];
        list.push(String(row.name));
        roles.set(Number(row.model_id), list);
      }
      const linkRows = await state.source.query<{ user_id: number | string; n: number | string }>(
        `SELECT user_id, COUNT(*) AS n FROM client_user WHERE user_id IN (${placeholders(userIds)}) GROUP BY user_id`,
        userIds,
      );
      const links = new Map(linkRows.map((row) => [Number(row.user_id), Number(row.n)]));
      return { roles, links };
    },
    skip(row, extra) {
      const { links } = extra as { links: Map<number, number> };
      if (
        row.type === 'client' &&
        row.deleted_at !== null &&
        row.deleted_at !== undefined &&
        (links.get(Number(row.id)) ?? 0) === 0
      ) {
        // Usuário do portal deixado em soft delete por uma exclusão LGPD do Laravel: aqui ele
        // teria saído de vez (§30), e o e-mail fica livre.
        return 'pessoa(s) do portal removida(s) por exclusão LGPD no Laravel';
      }
      return null;
    },
    finalize(out, row, extra, state) {
      const { roles } = extra as { roles: Map<number, string[]> };
      const id = Number(row.id);
      const picked = pickPrimaryRole(roles.get(id) ?? []);
      out.role = picked.role;
      if (picked.multiple) {
        state.report.warn(
          'users',
          'role:multiple',
          'tinha mais de um papel no Laravel; ficou com o primeiro (como o primaryRole())',
          id,
        );
      }
      if (picked.ignored.length > 0) {
        state.report.warn(
          'users',
          'role:unknown',
          'papel do spatie que não existe no webapp, ignorado',
          id,
        );
      }
      if (picked.role === null) {
        state.report.warn(
          'users',
          'role:none',
          'sem papel no Laravel: entra sem permissão nenhuma',
          id,
        );
      }
      if (row.two_factor_secret !== null && row.two_factor_secret !== undefined) {
        state.report.warn(
          'users',
          '2fa',
          'tinha 2FA no Laravel; o webapp não tem 2FA e o segredo foi descartado',
          id,
        );
      }
      const password = typeof out.password === 'string' ? out.password : '';
      if (isLegacyHash(password) && !isWellFormedLegacyHash(password)) {
        state.report.warn(
          'users',
          'bcrypt:malformed',
          'senha bcrypt malformada (tamanho ou caracteres fora do formato $2y$NN$ + 53): o login sempre recusa; a pessoa usa "Esqueci a senha"',
          id,
        );
      } else if (isLegacyHash(password) && legacyHashCost(password) !== LEGACY_BCRYPT_COST) {
        state.report.warn(
          'users',
          'bcrypt:cost',
          `senha bcrypt com custo diferente de ${LEGACY_BCRYPT_COST}: o login funciona, mas leva outro tempo até a regravação em argon2id`,
          id,
        );
      } else if (!isLegacyHash(password) && !password.startsWith('$argon2')) {
        state.report.warn(
          'users',
          'password:format',
          'senha num formato que o webapp não verifica: a pessoa usa "Esqueci a senha"',
          id,
        );
      }
    },
  },
  {
    table: clients,
    identity: true,
    overrides: { logo_path: { kind: 'path', clientColumn: 'id' } },
  },
  { table: clientUser, identity: true },
  { table: clientSettings, identity: true },
  { table: campaigns, identity: true },
  {
    table: socialAccounts,
    identity: true,
    overrides: {
      access_token: { kind: 'encrypted' },
      refresh_token: { kind: 'encrypted' },
    },
    finalize(_out, row, _extra, state) {
      // Os tokens em claro ficam só na memória, para mascarar o `raw` das métricas da conta.
      const plain = [row.access_token, row.refresh_token]
        .map((value) => decryptQuietly(value, state))
        .filter((value): value is string => value !== null && value !== '');
      if (plain.length > 0) {
        state.accountTokens.set(Number(row.id), plain);
      }
    },
  },
  { table: publishingQuotas, identity: true },
  {
    table: cloudConnections,
    identity: true,
    overrides: {
      access_token: { kind: 'encrypted' },
      refresh_token: { kind: 'encrypted' },
    },
  },
  { table: mediaFolders, identity: true },
  {
    table: mediaAssets,
    identity: true,
    overrides: {
      local_path: { kind: 'path', clientColumn: 'client_id' },
      local_thumb_path: { kind: 'path', clientColumn: 'client_id' },
      local_preview_path: { kind: 'path', clientColumn: 'client_id' },
      // A ponte por cópia do Laravel (public_html/media-tmp) não existe aqui (a Meta baixa por /m/).
      public_temp_path: { kind: 'null' },
      public_temp_expires_at: { kind: 'null' },
    },
    finalize(out, row, _extra, state) {
      // Derivados (decisão, §31): os do Laravel têm o mesmo formato e nome do webapp (WebP de 320
      // e 1080 px em `clients/{id}/derivados/{ulid}-thumb|preview.webp`) e são copiados. Sem eles
      // (vídeo: o GD do Laravel não lia vídeo; imagem que o GD não abriu) a mídia fica `pending`
      // e o worker gera a miniatura (o quadro de capa do vídeo, com o ffmpeg) — pela limpeza de
      // hora em hora ou na hora com `cli media:derivatives`.
      if (
        out.localPath !== null &&
        out.localPath !== undefined &&
        (out.localThumbPath === null || out.localPreviewPath === null) &&
        (row.deleted_at === null || row.deleted_at === undefined)
      ) {
        out.processingStatus = MediaProcessingStatus.Pending;
        out.localThumbPath = null;
        out.localPreviewPath = null;
        state.report.warn(
          'media_assets',
          'derivatives:pending',
          'mídia sem miniatura no Laravel (vídeo ou imagem que o Laravel não processou): o worker gera a miniatura depois (cli media:derivatives)',
          Number(row.id),
        );
      }
    },
  },
  {
    table: posts,
    identity: true,
    async prepare(rows, state) {
      const candidates = rows
        .filter(
          (row) =>
            (row.status === 'failed' || row.status === 'publishing') &&
            row.external_container_id !== null &&
            row.external_container_id !== '' &&
            (row.external_post_id === null || row.external_post_id === ''),
        )
        .map((row) => Number(row.id));
      const lastPublishFailure = new Map<number, SourceRow>();
      const lastLog = new Map<number, SourceRow>();
      if (candidates.length > 0) {
        const failures = await state.source.query(
          `SELECT id, post_id, stage, succeeded, response FROM publish_logs WHERE id IN (SELECT MAX(id) FROM publish_logs WHERE post_id IN (${placeholders(candidates)}) AND stage = 'publish' AND succeeded = 0 GROUP BY post_id)`,
          candidates,
        );
        for (const row of failures) lastPublishFailure.set(Number(row.post_id), row);
        const last = await state.source.query(
          `SELECT id, post_id, stage, succeeded, response FROM publish_logs WHERE id IN (SELECT MAX(id) FROM publish_logs WHERE post_id IN (${placeholders(candidates)}) GROUP BY post_id)`,
          candidates,
        );
        for (const row of last) lastLog.set(Number(row.post_id), row);
      }
      return { lastPublishFailure, lastLog };
    },
    finalize(out, row, extra, state) {
      const { lastPublishFailure, lastLog } = extra as {
        lastPublishFailure: Map<number, SourceRow>;
        lastLog: Map<number, SourceRow>;
      };
      const id = Number(row.id);
      const mark = shouldMarkPublishUnconfirmed(
        {
          status: String(row.status),
          externalContainerId: (out.externalContainerId as string | null) ?? null,
          externalPostId: (out.externalPostId as string | null) ?? null,
        },
        {
          lastPublishFailure: logView(lastPublishFailure.get(id), state),
          lastLog: logView(lastLog.get(id), state),
        },
      );
      if (mark) {
        const meta = (out.publishMeta as Record<string, unknown> | null) ?? {};
        out.publishMeta = { ...meta, [PUBLISH_UNCONFIRMED_META_KEY]: true };
        state.report.warn(
          'posts',
          'publish_unconfirmed',
          'container com publicação sem resposta no Laravel: marcado para o motor reconsultar antes de publicar de novo (publish_unconfirmed)',
          id,
        );
      }
    },
  },
  {
    table: postMedia,
    identity: true,
    // LEFT JOIN: a linha órfã (post apagado com as chaves do MySQL desligadas) é lida e contada,
    // e a chave estrangeira obrigatória a recusa no relatório — um JOIN a esconderia.
    select: 't.*, p.client_id AS __client_id',
    from: 'post_media t LEFT JOIN posts p ON p.id = t.post_id',
    overrides: { cover_path: { kind: 'path', clientColumn: '__client_id' } },
  },
  { table: postVersions, identity: true },
  {
    table: approvals,
    identity: true,
    async prepare(rows, state) {
      const postIds = [
        ...new Set(
          rows.filter((row) => row.status === 'pending').map((row) => Number(row.post_id)),
        ),
      ];
      if (postIds.length === 0) {
        return new Set<number>();
      }
      const pending = await state.source.query(
        `SELECT id, post_id, post_version, status, requested_at FROM approvals WHERE status = 'pending' AND post_id IN (${placeholders(postIds)})`,
        postIds,
      );
      return supersededPendingApprovals(
        pending.map((row) => ({
          id: Number(row.id),
          postId: Number(row.post_id),
          postVersion: Number(row.post_version),
          status: String(row.status),
          requestedAt: parseMysqlDateTime(row.requested_at).date,
        })),
      );
    },
    skip(row, extra) {
      return (extra as Set<number>).has(Number(row.id))
        ? 'pedido(s) pendente(s) repetido(s) da mesma versão (fica só o mais recente)'
        : null;
    },
  },
  {
    table: approvalLinks,
    identity: true,
    overrides: {
      token: {
        kind: 'custom',
        convert(value, _row, ctx) {
          // O Laravel e o webapp guardam o mesmo SHA-256 em hex (§21): o link pendente abre.
          const text = toText(value, ctx);
          if (text !== null && !/^[0-9a-f]{64}$/.test(text)) {
            ctx.sink.warn(
              ctx.table,
              'token',
              'token fora do formato SHA-256: o link não abre mais',
              ctx.id,
            );
          }
          return text;
        },
      },
    },
  },
  {
    table: comments,
    identity: true,
    // Só os tipos do Laravel (post, brief): `content_idea` é do webapp e não vem do MySQL.
    overrides: { commentable_type: { kind: 'morph', allowed: LARAVEL_COMMENTABLE_TYPES } },
    finalize(out, _row, _extra, state) {
      // Chave pública do comentário (ESPEC-FASE-5, V-D14; só do webapp): derivada do `created_at`
      // da linha (o ULID guarda a hora), com o gerador não monotônico — o monotônico trocaria a
      // hora de uma linha antiga pela da última gerada.
      const createdAt = out.createdAt instanceof Date ? out.createdAt : state.importStart;
      out.ulid = ulid(createdAt.getTime());
    },
  },
  { table: tasks, identity: true },
  { table: calendarEvents, identity: true },
  { table: briefs, identity: true },
  { table: hashtagSets, identity: true },
  {
    table: metricsAccountDaily,
    identity: true,
    finalize(out, row, _extra, state) {
      out.raw = maskRaw(out.raw, state.accountTokens.get(Number(row.social_account_id)) ?? []);
    },
  },
  {
    table: metricsPost,
    identity: true,
    select: 't.*, p.social_account_id AS __account_id',
    from: 'metrics_post t LEFT JOIN posts p ON p.id = t.post_id',
    finalize(out, row, _extra, state) {
      out.raw = maskRaw(out.raw, state.accountTokens.get(Number(row.__account_id)) ?? []);
    },
  },
  {
    table: publishLogs,
    identity: true,
    finalize(out) {
      out.request = maskRaw(out.request, []);
      out.response = maskRaw(out.response, []);
    },
  },
  {
    table: reports,
    identity: true,
    overrides: { path: { kind: 'path', clientColumn: 'client_id' } },
    skip(row) {
      const check = checkLaravelPath(String(row.path ?? ''), Number(row.client_id));
      return check.ok ? null : 'relatório(s) com caminho de arquivo recusado';
    },
  },
  {
    table: settings,
    identity: true,
    async prepare(rows, state) {
      // Ajuste da agência repetido (mesma chave, sem cliente): fica o de maior id (§31).
      const keys = [
        ...new Set(
          rows
            .filter((row) => row.client_id === null || row.client_id === undefined)
            .map((row) => String(row.key)),
        ),
      ];
      if (keys.length === 0) {
        return new Set<number>();
      }
      const same = await state.source.query(
        `SELECT id, \`key\` FROM settings WHERE client_id IS NULL AND \`key\` IN (${placeholders(keys)})`,
        keys,
      );
      return supersededAgencySettings(
        same.map((row) => ({
          id: Number(row.id),
          // A chave como vai ficar no Postgres (sem controles): duas que só diferem nisso colidem.
          key: stripImportedControls(String(row.key)),
          clientId: null,
        })),
      );
    },
    skip(row, extra, state) {
      if (!(extra as Set<number>).has(Number(row.id))) {
        return null;
      }
      state.report.warn(
        'settings',
        'duplicate',
        'ajuste da agência repetido no Laravel (mesma chave, sem cliente, gravado por dois salvamentos ao mesmo tempo): fica o de maior id, o valor que o Laravel mostrava; este não entra',
        Number(row.id),
      );
      return 'ajuste(s) da agência repetido(s) (fica o de maior id, o que o Laravel mostrava)';
    },
  },
  // Convites: o Laravel e o webapp guardam o mesmo SHA-256 (§21): o convite pendente abre.
  { table: invitations, identity: true },
  {
    table: notifications,
    identity: false,
    overrides: {
      notifiable_type: { kind: 'morph' },
      type: {
        kind: 'custom',
        convert(value, _row, ctx) {
          const text = toText(value, ctx) ?? '';
          const mapped = mapNotificationType(text);
          if (!mapped.known) {
            ctx.sink.warn(
              ctx.table,
              'type',
              'type: notificação que o webapp não conhece, gravada pelo nome curto',
              ctx.id,
            );
          }
          return mapped.type;
        },
      },
    },
    skip(row, _extra, state) {
      return row.notifiable_type === MYSQL_USER_CLASS && skippedUser(state, row.notifiable_id)
        ? 'notificação(ões) de pessoa que não entrou'
        : null;
    },
  },
  {
    table: activityLog,
    identity: true,
    overrides: { subject_type: { kind: 'morph' }, causer_type: { kind: 'morph' } },
    skip(row, _extra, state) {
      // Como a exclusão do webapp (§30): sai a auditoria cujo alvo é a pessoa removida.
      return row.subject_type === MYSQL_USER_CLASS && skippedUser(state, row.subject_id)
        ? 'registro(s) de auditoria de pessoa que não entrou'
        : null;
    },
    finalize(out) {
      out.properties = out.properties === null ? null : mapAuditProperties(out.properties);
    },
  },
];

/** `raw`/`request`/`response`: tokens da conta e `access_token=` das URLs mascarados. */
function maskRaw(value: unknown, secrets: readonly string[]): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  return scrubTokenParams(maskPayloadSecrets(value, secrets));
}

export interface ForeignKeyInfo {
  /** Coluna no banco (nome do Laravel). */
  column: string;
  /** Propriedade da linha do Drizzle (camelCase). */
  property: string;
  /** Tabela apontada. */
  parent: string;
  /** A coluna aceita nulo (a referência que não entra vira nulo; senão a linha não entra). */
  nullable: boolean;
}

/** As chaves estrangeiras do schema do webapp (para conferir e resolver as referências). */
export function foreignKeysOf(spec: TableSpec): ForeignKeyInfo[] {
  const columns = getTableColumns(spec.table) as Record<string, PgColumn>;
  const propertyOf = new Map(Object.entries(columns).map(([key, column]) => [column.name, key]));
  return getTableConfig(spec.table).foreignKeys.map((foreignKey) => {
    const reference = foreignKey.reference();
    const column = reference.columns[0] as PgColumn;
    return {
      column: column.name,
      property: propertyOf.get(column.name) ?? column.name,
      parent: getTableName(reference.foreignTable),
      nullable: !column.notNull,
    };
  });
}

/** Nome da tabela de uma spec (o mesmo no Laravel e no webapp). */
export function tableNameOf(spec: TableSpec): string {
  return getTableName(spec.table);
}
