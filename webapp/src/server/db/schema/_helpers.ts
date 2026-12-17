import { sql } from 'drizzle-orm';
import { bigint, check, type ExtraConfigColumn, text, timestamp } from 'drizzle-orm/pg-core';
import { monotonicFactory } from 'ulid';

/**
 * Peças comuns dos schemas. Regras da seção 3 de docs/ARQUITETURA.md:
 * `id bigint generated always as identity`, `ulid` único quando a entidade
 * aparece em URL, `timestamptz` (UTC) sempre, colunas de enum como `text` com
 * check derivado de `src/shared/enums`.
 *
 * Só imports relativos e de pacotes: o drizzle-kit carrega estes arquivos
 * fora do Next (sem o alias '@/' e sem 'server-only').
 */

const ulidFactory = monotonicFactory();

/** Chave primária interna. Nunca sai do servidor (a URL usa o `ulid`). */
export const primaryId = () =>
  bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();

/** Coluna bigint de chave estrangeira (ids cabem com folga em `number`). */
export const bigintRef = <N extends string>(name: N) => bigint(name, { mode: 'number' });

/** `timestamptz` lido como `Date` (instante absoluto, UTC no banco). */
export const timestamptz = <N extends string>(name: N) =>
  timestamp(name, { withTimezone: true, mode: 'date' });

/** Chave pública (ULID) preenchida na criação, como o trait HasUlidKey. */
export const ulidColumn = () =>
  text('ulid')
    .notNull()
    .unique()
    .$defaultFn(() => ulidFactory());

/** `created_at`/`updated_at` (o `updated_at` é renovado em todo UPDATE do Drizzle). */
export const timestamps = () => ({
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/** Só `created_at` (tabelas imutáveis: post_versions, publish_logs). */
export const createdAtOnly = () => ({
  createdAt: timestamptz('created_at').notNull().defaultNow(),
});

/** `deleted_at` dos models com SoftDeletes. */
export const softDeletes = () => ({
  deletedAt: timestamptz('deleted_at'),
});

function quoteLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * Check constraint `<tabela>_<coluna>_check`: a coluna só aceita os valores
 * do enum (NULL passa, como em qualquer check; a nulidade é da coluna).
 */
export function enumCheck(table: string, column: ExtraConfigColumn, values: readonly string[]) {
  return check(
    `${table}_${column.name}_check`,
    sql`${column} in (${sql.raw(values.map(quoteLiteral).join(', '))})`,
  );
}
