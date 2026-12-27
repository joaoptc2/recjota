import { readFileSync } from 'node:fs';
import { getTableColumns, getTableName, is, SQL } from 'drizzle-orm';
import { getTableConfig, type PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from '@/server/db/schema';
import type { LaravelSource } from '@/server/modules/import/mysql-source';
import { ImportReport } from '@/server/modules/import/report';
import {
  convertRow,
  foreignKeysOf,
  type ImportState,
  NOT_IMPORTED_TABLES,
  TABLE_SPECS,
  tableNameOf,
} from '@/server/modules/import/tables';

/**
 * O mapeamento tabela a tabela do importador contra o DDL real do Laravel
 * (`tests/fixtures/laravel/schema.sql`, tirado do `php artisan migrate`) e o schema do webapp.
 */

const ddl = readFileSync(new URL('../../fixtures/laravel/schema.sql', import.meta.url), 'utf8');

/** Tabelas e colunas do Laravel, lidas do CREATE TABLE do mariadb-dump. */
function laravelTables(): Map<string, Set<string>> {
  const tables = new Map<string, Set<string>>();
  for (const match of ddl.matchAll(/CREATE TABLE `([a-z_]+)` \(([\s\S]*?)\n\) ENGINE/g)) {
    const columns = new Set(
      [...(match[2] as string).matchAll(/^\s+`([a-z_0-9]+)` /gm)].map((c) => c[1] as string),
    );
    tables.set(match[1] as string, columns);
  }
  return tables;
}

const laravel = laravelTables();

/** Colunas que só o webapp tem (ficam no padrão), com o motivo. */
const WEBAPP_ONLY_COLUMNS: Record<string, readonly string[]> = {
  // papel global (no Laravel, no spatie: lido de model_has_roles); `modules` (ESPEC-FASE-5, P-D7,
  // migration 0017): nulo = todos os módulos que o papel permite — importado fica nulo.
  users: ['role', 'modules'],
  media_assets: ['processing_status'], // situação dos derivados (decidida na importação)
  posts: ['lock_version'], // token de concorrência do composer: começa em 0 (§3.1)
  // Fase 5 (migration 0017): módulos do convite e papel na aprovação do vínculo; importados nulos
  // (o comportamento de hoje).
  invitations: ['modules'],
  client_user: ['approval_role', 'approval_emails'],
};

/**
 * CHECKs que não são de enum nas tabelas importadas (`<tabela>_<regra>_check`), com o motivo: os
 * dos módulos (ESPEC-FASE-5, P.3) valem só para colunas só do webapp, que a importação deixa nulas.
 */
const NON_ENUM_CHECKS: Record<string, readonly string[]> = {
  users: ['users_modules_valid_check', 'users_modules_audience_check', 'users_modules_owner_check'],
  invitations: [
    'invitations_modules_valid_check',
    'invitations_modules_audience_check',
    'invitations_modules_owner_check',
  ],
};

/** Tabelas que só o webapp tem (nada a importar). */
const WEBAPP_ONLY_TABLES = [
  'push_subscriptions',
  'report_requests',
  // Galerias (ESPEC-FASES-2-4, A.16): não existem no Laravel; o importador não as olha.
  'galleries',
  'gallery_items',
  'gallery_reviewers',
  'gallery_selection_items',
  'gallery_suggestions',
  'gallery_comments',
  'gallery_submissions',
  'gallery_events',
  'gallery_downloads',
  // Comercial (ESPEC-FASES-2-4, G.9 e A.16): as 15 tabelas da Fase 3, inclusive a numeração
  // compartilhada; o importador não as olha (o `assertEmpty` só vê `TABLE_SPECS`).
  'commercial_settings',
  'document_sequences',
  'service_catalog_items',
  'commercial_leads',
  'quotes',
  'quote_versions',
  'quote_items',
  'quote_installments',
  'commercial_links',
  'commercial_otp_challenges',
  'quote_acceptances',
  'contracts',
  'contract_versions',
  'contract_signers',
  'commercial_events',
  // Financeiro (ESPEC-FASES-2-4, H.10 e A.16): as 12 tabelas da Fase 4; o importador não as olha.
  'finance_accounts',
  'finance_categories',
  'finance_client_profiles',
  'finance_recurrences',
  'finance_recurrence_amounts',
  'finance_entries',
  'finance_payments',
  'finance_invoices',
  'finance_files',
  'finance_charge_links',
  'finance_collection_events',
  'finance_events',
];

const webappTables = (Object.values(schema) as unknown[]).filter((value): value is PgTable =>
  is(value, PgTable),
);

describe('mapeamento das tabelas do Laravel', () => {
  it('o DDL do Laravel foi lido (as tabelas de negócio e as do framework)', () => {
    expect(laravel.size).toBeGreaterThan(35);
    expect(laravel.get('posts')?.has('external_container_id')).toBe(true);
  });

  it('toda tabela do Laravel entra no webapp ou tem o motivo de não entrar', () => {
    const imported = new Set(TABLE_SPECS.map(tableNameOf));
    const notImported = new Set(NOT_IMPORTED_TABLES.map((entry) => entry.table));
    const orphan = [...laravel.keys()].filter(
      (table) => !imported.has(table) && !notImported.has(table),
    );
    expect(orphan).toEqual([]);
  });

  it('toda tabela do webapp que existe no Laravel é importada; as outras são só do webapp', () => {
    const imported = new Set(TABLE_SPECS.map(tableNameOf));
    for (const table of webappTables) {
      const name = getTableName(table);
      if (
        laravel.has(name) &&
        !['sessions', 'password_reset_tokens', 'system_heartbeats'].includes(name)
      ) {
        expect(imported.has(name), name).toBe(true);
      } else if (!laravel.has(name)) {
        expect(WEBAPP_ONLY_TABLES, name).toContain(name);
      }
    }
  });

  it('coluna a coluna: toda coluna do webapp existe no Laravel com o mesmo nome (salvo as só do webapp)', () => {
    const missing: string[] = [];
    for (const spec of TABLE_SPECS) {
      const name = tableNameOf(spec);
      const source = laravel.get(name);
      expect(source, name).toBeDefined();
      for (const column of Object.values(getTableColumns(spec.table)) as PgColumn[]) {
        if (!source?.has(column.name) && !(WEBAPP_ONLY_COLUMNS[name] ?? []).includes(column.name)) {
          missing.push(`${name}.${column.name}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('coluna a coluna, ao contrário: toda coluna do Laravel nas tabelas importadas existe no webapp (nada fica para trás em silêncio)', () => {
    const dropped: string[] = [];
    for (const spec of TABLE_SPECS) {
      const name = tableNameOf(spec);
      const columns = new Set(
        (Object.values(getTableColumns(spec.table)) as PgColumn[]).map((column) => column.name),
      );
      for (const column of laravel.get(name) ?? []) {
        if (!columns.has(column)) dropped.push(`${name}.${column}`);
      }
    }
    expect(dropped).toEqual([]);
  });

  it('padrões e chaves iguais ao DDL do Laravel: todo DEFAULT literal do MySQL é o mesmo no webapp, e toda UNIQUE KEY e KEY tem a sua (users.email: único em lower(email), §3.1)', () => {
    const problems: string[] = [];
    for (const match of ddl.matchAll(/CREATE TABLE `([a-z_]+)` \(([\s\S]*?)\n\) ENGINE/g)) {
      const name = match[1] as string;
      const body = match[2] as string;
      const spec = TABLE_SPECS.find((candidate) => tableNameOf(candidate) === name);
      if (spec === undefined) continue;
      const columns = Object.values(getTableColumns(spec.table)) as PgColumn[];
      for (const found of body.matchAll(/^\s+`([a-z_0-9]+)` [^\n]*? DEFAULT ('[^']*'|[0-9.]+)/gm)) {
        const column = columns.find((candidate) => candidate.name === found[1]);
        const raw = found[2] as string;
        const expected = raw.startsWith("'")
          ? raw.slice(1, -1)
          : column?.dataType === 'boolean'
            ? raw === '1'
            : Number(raw);
        if (column?.default !== expected) {
          problems.push(`${name}.${found[1]}: ${raw} x ${String(column?.default)}`);
        }
      }
      const config = getTableConfig(spec.table);
      const keys = [
        ...columns.filter((column) => column.isUnique).map((column) => `U:${column.name}`),
        ...config.uniqueConstraints.map(
          (unique) => `U:${unique.columns.map((column) => column.name).join(',')}`,
        ),
        ...config.indexes.map(
          (index) =>
            `${index.config.unique ? 'U' : 'I'}:${index.config.columns
              .map((column) => (is(column, SQL) ? 'sql' : (column as { name?: string }).name))
              .join(',')}`,
        ),
      ];
      for (const key of body.matchAll(/^\s+(UNIQUE KEY|KEY) `([^`]+)` \(([^)]+)\)/gm)) {
        const list = (key[3] as string).replaceAll('`', '');
        const wanted = list.split(',');
        const unique = key[1] === 'UNIQUE KEY';
        // A KEY do MySQL é coberta por um índice do webapp cujas primeiras colunas são exatamente
        // as dela (prefixo por coluna, não por texto: `post_id` não é coberto por `post_ids`).
        const covered = unique
          ? keys.includes(`U:${list}`)
          : keys.some((have) => {
              const columnsOfIndex = have.slice(2).split(',');
              return wanted.every((column, at) => columnsOfIndex[at] === column);
            });
        if (!covered && !(name === 'users' && list === 'email')) {
          problems.push(`${name}: ${key[1]} (${list})`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('anulabilidade igual ao DDL do Laravel: toda coluna NOT NULL lá é NOT NULL aqui e vice-versa (created_at/updated_at são NOT NULL aqui, §3.1)', () => {
    const problems: string[] = [];
    for (const match of ddl.matchAll(/CREATE TABLE `([a-z_]+)` \(([\s\S]*?)\n\) ENGINE/g)) {
      const name = match[1] as string;
      const spec = TABLE_SPECS.find((candidate) => tableNameOf(candidate) === name);
      if (spec === undefined) continue;
      const columns = Object.values(getTableColumns(spec.table)) as PgColumn[];
      for (const line of (match[2] as string).matchAll(/^\s+`([a-z_0-9]+)` ([^\n]*)$/gm)) {
        const column = columns.find((candidate) => candidate.name === line[1]);
        if (column === undefined) continue; // coberto pelo teste das colunas nos dois sentidos
        const laravelNotNull = /\bNOT NULL\b/.test(line[2] as string);
        if (laravelNotNull === column.notNull) continue;
        // Decisão (§3.1): os timestamps do Laravel são anuláveis lá e obrigatórios aqui (o
        // importador grava o início da importação quando vêm nulos).
        if (!laravelNotNull && ['created_at', 'updated_at'].includes(column.name)) continue;
        problems.push(
          `${name}.${column.name}: ${laravelNotNull ? 'NOT NULL' : 'NULL'} no Laravel x ${column.notNull ? 'NOT NULL' : 'NULL'} no webapp`,
        );
      }
    }
    expect(problems).toEqual([]);
  });

  it('a exceção dos timestamps é a única: o DDL do Laravel tem created_at/updated_at anuláveis nas tabelas importadas', () => {
    const nullableTimestamps = [...ddl.matchAll(/^\s+`(created_at|updated_at)` timestamp NULL/gm)];
    expect(nullableTimestamps.length).toBeGreaterThan(20);
  });

  it('as chaves estrangeiras apontam para tabelas que vêm antes (ou para a própria tabela)', () => {
    const order = TABLE_SPECS.map(tableNameOf);
    for (const [index, spec] of TABLE_SPECS.entries()) {
      for (const fk of foreignKeysOf(spec)) {
        const parentIndex = order.indexOf(fk.parent);
        expect(parentIndex, `${order[index]}.${fk.column} → ${fk.parent}`).toBeGreaterThanOrEqual(
          0,
        );
        expect(parentIndex, `${order[index]}.${fk.column} → ${fk.parent}`).toBeLessThanOrEqual(
          index,
        );
      }
    }
  });

  it('toda coluna com check de enum é conferida antes de gravar (valor desconhecido recusa no relatório)', () => {
    for (const spec of TABLE_SPECS) {
      const columns = Object.values(getTableColumns(spec.table)) as Array<
        PgColumn & { enumValues?: readonly string[] }
      >;
      for (const check of getTableConfig(spec.table).checks) {
        if ((NON_ENUM_CHECKS[tableNameOf(spec)] ?? []).includes(check.name)) {
          continue;
        }
        const column = columns.find(
          (candidate) => check.name === `${tableNameOf(spec)}_${candidate.name}_check`,
        );
        expect(column, check.name).toBeDefined();
        const morph = spec.overrides?.[column?.name ?? '']?.kind === 'morph';
        expect((column?.enumValues?.length ?? 0) > 0 || morph, check.name).toBe(true);
      }
    }
  });

  it('segredos: tokens das contas e da nuvem são recifrados; 2FA e lembrar-me não são copiados', () => {
    const overrides = (table: string) =>
      TABLE_SPECS.find((spec) => tableNameOf(spec) === table)?.overrides ?? {};
    for (const table of ['social_accounts', 'cloud_connections']) {
      expect(overrides(table).access_token?.kind).toBe('encrypted');
      expect(overrides(table).refresh_token?.kind).toBe('encrypted');
    }
    for (const column of [
      'two_factor_secret',
      'two_factor_recovery_codes',
      'two_factor_confirmed_at',
      'remember_token',
    ]) {
      expect(overrides('users')[column]?.kind).toBe('null');
    }
  });
});

describe('caminho de arquivo com NUL (o valor cru decide)', () => {
  const spec = TABLE_SPECS.find((entry) => tableNameOf(entry) === 'clients');
  function state(): ImportState {
    return {
      report: new ImportReport('simulate'),
      source: {} as LaravelSource,
      laravelKeys: [],
      importStart: new Date('2026-11-15T12:00:00Z'),
      skipped: new Map(),
      accountTokens: new Map(),
    };
  }
  const row = (logoPath: string) => ({
    id: 7,
    ulid: '01K00000000000000000000007',
    name: 'Padaria',
    slug: 'padaria',
    timezone: 'America/Sao_Paulo',
    status: 'active',
    logo_path: logoPath,
    created_at: '2026-01-01 00:00:00',
    updated_at: '2026-01-01 00:00:00',
  });

  it('NUL no meio do caminho: recusado inteiro (nulo, com o aviso de caminho recusado), nunca "consertado" para outro nome', () => {
    expect(spec).toBeDefined();
    const current = state();
    // Sem NUL: o caminho entra como está.
    const clean = convertRow(spec as never, row('clients/7/logo/logo.webp'), undefined, current);
    expect(clean.logoPath).toBe('clients/7/logo/logo.webp');
    // Com NUL: "clients/7/logo/lo\u0000go.webp" limpo viraria "clients/7/logo/logo.webp", outro
    // arquivo (que existe). Fica nulo, com o aviso do caminho recusado, e sem o aviso de NUL removido.
    const withNul = state();
    const out = convertRow(
      spec as never,
      row('clients/7/logo/lo\u0000go.webp'),
      undefined,
      withNul,
    );
    expect(out.logoPath).toBeNull();
    const warnings = [...withNul.report.warnings.values()].map((issue) => issue.message);
    expect(warnings).toEqual([
      'logo_path: caminho de arquivo recusado (caminho com caractere de controle ou barra invertida); o arquivo não é copiado e a tela mostra indisponível',
    ]);
    expect(withNul.report.errors.size).toBe(0);
  });
});
