import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getTableName, isTable, type Table } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { APPEND_ONLY_TABLES } from '@/server/db/runtime-role';
import * as schema from '@/server/db/schema';

/**
 * Varredura do código de produção contra os privilégios que o papel do app não tem (integração do
 * papel de runtime com o F4-16, achado VER-01). `ensureRuntimeRole` tira UPDATE/DELETE das tabelas
 * só de inclusão (`APPEND_ONLY_TABLES`); um `.update(tabela)`, `.delete(tabela)` ou SQL cru com
 * UPDATE/DELETE numa delas passa nos testes (que rodam como superusuário) e quebra em produção com
 * 42501 — foi o que aconteceu com o `detachClientFinance` do F4-16. Este teste quebra quando um
 * caminho desses aparece em `src/` ou `scripts/` fora da lista de exceções justificadas abaixo.
 *
 * O que o banco faz sozinho (ON DELETE CASCADE, os gatilhos SECURITY DEFINER do dono, como o
 * `clients_finance_events_erase` da migration 0014) não aparece aqui: roda como o dono.
 */

type Operation = 'update' | 'delete';

/**
 * Exceções justificadas: arquivo (relativo à raiz do webapp), tabela, operação e o porquê. Hoje não
 * há nenhuma: todo caminho que precisa mudar uma tabela só de inclusão passa pelo banco como dono.
 */
const EXCEPTIONS: ReadonlyArray<{
  file: string;
  table: string;
  operation: Operation;
  reason: string;
}> = [];

const root = fileURLToPath(new URL('../../../', import.meta.url));

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full));
    } else if (/\.(ts|tsx|mts|mjs|js)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

/** O nome da variável do Drizzle de cada tabela do banco (`finance_events` → `financeEvents`). */
function drizzleNames(): Map<string, string[]> {
  const names = new Map<string, string[]>();
  for (const [exported, value] of Object.entries(schema)) {
    if (isTable(value)) {
      const table = getTableName(value as Table);
      names.set(table, [...(names.get(table) ?? []), exported]);
    }
  }
  return names;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Os padrões que fazem `operation` em `table` (Drizzle e SQL cru, com ou sem interpolação). */
function patternsFor(table: string, operation: Operation, variables: string[]): RegExp[] {
  const ids = variables.map(escapeRegExp).join('|');
  const sqlVerb = operation === 'update' ? 'update' : 'delete\\s+from';
  const patterns = [
    new RegExp(`\\.${operation}\\(\\s*(?:${ids})\\s*\\)`, 'g'),
    new RegExp(`\\b${sqlVerb}\\s+(?:only\\s+)?"?${escapeRegExp(table)}"?\\b`, 'gi'),
    new RegExp(`\\b${sqlVerb}\\s+\\$\\{\\s*(?:${ids})\\s*\\}`, 'gi'),
  ];
  if (operation === 'delete') {
    patterns.push(new RegExp(`\\btruncate\\s+(?:table\\s+)?"?${escapeRegExp(table)}"?\\b`, 'gi'));
  }
  return patterns;
}

interface Hit {
  file: string;
  table: string;
  operation: Operation;
  line: number;
  text: string;
}

function scan(files: Array<{ file: string; content: string }>): Hit[] {
  const names = drizzleNames();
  const hits: Hit[] = [];
  for (const { table, revoke } of APPEND_ONLY_TABLES) {
    const variables = names.get(table) ?? [];
    for (const operation of revoke.split(',').map((op) => op.trim()) as Operation[]) {
      for (const { file, content } of files) {
        for (const pattern of patternsFor(table, operation, variables)) {
          for (const match of content.matchAll(pattern)) {
            const line = content.slice(0, match.index).split('\n').length;
            hits.push({ file, table, operation, line, text: match[0] });
          }
        }
      }
    }
  }
  return hits;
}

function productionFiles(): Array<{ file: string; content: string }> {
  return ['src', 'scripts'].flatMap((dir) =>
    sourceFiles(path.join(root, dir)).map((full) => ({
      file: path.relative(root, full).split(path.sep).join('/'),
      content: readFileSync(full, 'utf8'),
    })),
  );
}

describe('DML do app nas tabelas só de inclusão (APPEND_ONLY_TABLES)', () => {
  it('toda tabela da lista existe no schema e tem a variável do Drizzle', () => {
    const names = drizzleNames();
    for (const { table, revoke } of APPEND_ONLY_TABLES) {
      expect(names.get(table), table).toBeDefined();
      expect(['update, delete', 'delete']).toContain(revoke);
    }
  });

  it('a varredura acha .update/.delete do Drizzle e UPDATE/DELETE/TRUNCATE em SQL cru', () => {
    const sample = [
      'await tx\n  .update(financeEvents)\n  .set({ reason: null });',
      'await tx.delete( commercialEvents ).where(x);',
      'await tx.delete(financePayments).where(x);',
      // `${quoteAcceptances}` interpolado no sql`` do Drizzle (montado aos pedaços para o lint).
      ['await tx.execute(sql`delete from ', '$', '{quoteAcceptances} where id = 1`);'].join(''),
      'await client.query(\'UPDATE "commercial_events" SET actor_label = $1\');',
      "await client.query('truncate finance_events');",
      // UPDATE em tabela que só perdeu o DELETE: permitido.
      'await tx.update(financePayments).set({ voidedAt: now });',
      'await tx.update(quoteAcceptances).set({ receiptPdfPath: p });',
    ].join('\n');
    const hits = scan([{ file: 'amostra.ts', content: sample }]).map(
      (hit) => `${hit.table}:${hit.operation}:${hit.line}`,
    );
    expect(hits.sort()).toEqual(
      [
        'finance_events:update:2',
        'commercial_events:delete:4',
        'finance_payments:delete:5',
        'quote_acceptances:delete:6',
        'commercial_events:update:7',
        'finance_events:delete:8',
      ].sort(),
    );
  });

  it('nenhum caminho de produção (src/, scripts/) depende de UPDATE/DELETE revogado, fora das exceções justificadas', () => {
    const hits = scan(productionFiles());
    const unexpected = hits.filter(
      (hit) =>
        !EXCEPTIONS.some(
          (allowed) =>
            allowed.file === hit.file &&
            allowed.table === hit.table &&
            allowed.operation === hit.operation,
        ),
    );
    expect(
      unexpected.map((hit) => `${hit.file}:${hit.line} ${hit.operation} ${hit.table}: ${hit.text}`),
    ).toEqual([]);
    // Exceção que não casa mais com nada sai da lista (não vira licença para o futuro).
    for (const allowed of EXCEPTIONS) {
      expect(
        hits.some(
          (hit) =>
            hit.file === allowed.file &&
            hit.table === allowed.table &&
            hit.operation === allowed.operation,
        ),
        `${allowed.file} ${allowed.operation} ${allowed.table}`,
      ).toBe(true);
    }
  });
});
