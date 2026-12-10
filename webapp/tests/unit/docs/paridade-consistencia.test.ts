import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Consistência das listas de paridade (docs/paridade/*.md). Só lê arquivos.
 *
 * Formato das listas: cada item é uma linha `- [ ] ID — texto — fonte: ...`
 * ou `- [x] ...`; as notas vêm logo abaixo, indentadas, como
 * `  - **No webapp:** ...` (ou `**No webapp (ARQUITETURA §N):**`). Linha em
 * branco ou sem indentação encerra o item.
 *
 * Checagens:
 * 1. Itens que citam o mesmo teste do Laravel (`Classe::test_*`, ou o
 *    `test_*` com a classe tirada do arquivo em "fonte") não ficam um [x] e
 *    outro [ ] sem nota "No webapp".
 * 2. ID de paridade citado em tests/**\/*.ts(x) não fica [ ] sem nota.
 * 3. Nota que deixa algo "no passo dela/deles" diz a fase (C, D ou E).
 * 4. Nenhum item tem duas notas "No webapp".
 * 5. Toda nota de item usa o rótulo "No webapp" (outro rótulo escaparia das
 *    checagens 1, 2 e 4).
 */

const root = fileURLToPath(new URL('../../../', import.meta.url));
const docsDir = path.join(root, 'docs', 'paridade');
const testsDir = path.join(root, 'tests');
const selfFile = fileURLToPath(import.meta.url);

type Item = {
  id: string;
  file: string;
  line: number;
  checked: boolean;
  text: string;
  notes: string[];
};

const ITEM = /^- \[( |x)\] ([A-Z][A-Z0-9]*-\d+)\b(.*)$/;
const SUB_BULLET = /^\s+- /;
const CONTINUATION = /^\s+\S/;
const WEBAPP_NOTE = /^\s+- \*\*No webapp\b/;

function parseList(file: string, content: string): Item[] {
  const items: Item[] = [];
  let current: Item | null = null;
  content.split('\n').forEach((raw, index) => {
    const match = ITEM.exec(raw);
    if (match) {
      current = {
        id: match[2] ?? '',
        file,
        line: index + 1,
        checked: match[1] === 'x',
        text: match[3] ?? '',
        notes: [],
      };
      items.push(current);
      return;
    }
    if (current && SUB_BULLET.test(raw)) {
      current.notes.push(raw);
      return;
    }
    if (current && current.notes.length > 0 && CONTINUATION.test(raw)) {
      const last = current.notes.length - 1;
      current.notes[last] = `${current.notes[last]} ${raw.trim()}`;
      return;
    }
    current = null;
  });
  return items;
}

function loadItems(): Item[] {
  return readdirSync(docsDir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .flatMap((name) => parseList(name, readFileSync(path.join(docsDir, name), 'utf8')));
}

function webappNotes(item: Item): string[] {
  return item.notes.filter((note) => WEBAPP_NOTE.test(note));
}

function where(item: Item): string {
  return `${item.id} [${item.checked ? 'x' : ' '}] (${item.file}:${item.line})`;
}

const EXPLICIT_TEST = /\b([A-Z][A-Za-z0-9]*)::(test_[a-z0-9_]+)/g;
const BARE_TEST = /(?<!::)\b(test_[a-z0-9_]+)/g;
const SOURCE_TEST_CLASS = /tests\/(?:Feature|Unit)\/(?:[A-Za-z0-9_]+\/)*([A-Za-z0-9_]+)\.php/g;

/** Testes do Laravel citados pelo item, como `Classe::test_metodo`. */
function laravelTests(item: Item): string[] {
  const found = new Set<string>();
  for (const match of item.text.matchAll(EXPLICIT_TEST)) {
    found.add(`${match[1]}::${match[2]}`);
  }
  const sourceIndex = item.text.lastIndexOf('— fonte:');
  const source = sourceIndex >= 0 ? item.text.slice(sourceIndex) : '';
  const classes = new Set([...source.matchAll(SOURCE_TEST_CLASS)].map((match) => match[1]));
  // `test_*` sem classe só conta quando a fonte aponta um único arquivo de
  // teste; com dois ou mais, a classe seria um palpite.
  if (classes.size === 1) {
    const [testClass] = [...classes];
    for (const match of item.text.matchAll(BARE_TEST)) {
      found.add(`${testClass}::${match[1]}`);
    }
  }
  return [...found];
}

function listTestFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? [] : listTestFiles(full);
    }
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const items = loadItems();
const itemsById = new Map(items.map((item) => [item.id, item]));

describe('listas de paridade', () => {
  it('são lidas (o parser encontrou os itens e as notas)', () => {
    expect(items.length).toBeGreaterThan(2000);
    expect(items.filter((item) => webappNotes(item).length > 0).length).toBeGreaterThan(500);
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
  });

  it('o mesmo teste do Laravel não está [x] numa lista e [ ] sem nota "No webapp" em outra', () => {
    const groups = new Map<string, Item[]>();
    for (const item of items) {
      for (const key of laravelTests(item)) {
        groups.set(key, [...(groups.get(key) ?? []), item]);
      }
    }
    // Garante que a extração continua achando os espelhos entre listas.
    const shared = [...groups.values()].filter(
      (group) => new Set(group.map((i) => i.file)).size > 1,
    );
    expect(shared.length).toBeGreaterThan(100);

    const problems: string[] = [];
    for (const [key, group] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const marked = group.filter((item) => item.checked);
      if (marked.length === 0) continue;
      for (const item of group) {
        if (!item.checked && webappNotes(item).length === 0) {
          problems.push(`${key}: ${where(item)} sem nota, mas ${marked.map(where).join(', ')}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it('ID de paridade citado em tests/ não está [ ] sem nota "No webapp"', () => {
    const prefixes = [...new Set(items.map((item) => item.id.replace(/-\d+$/, '')))].sort();
    const idPattern = new RegExp(`\\b(?:${prefixes.join('|')})-\\d+\\b`, 'g');
    const citedBy = new Map<string, Set<string>>();
    for (const file of listTestFiles(testsDir)) {
      if (path.resolve(file) === path.resolve(selfFile)) continue;
      const relative = path.relative(root, file);
      for (const match of readFileSync(file, 'utf8').matchAll(idPattern)) {
        citedBy.set(match[0], (citedBy.get(match[0]) ?? new Set()).add(relative));
      }
    }
    expect(citedBy.size).toBeGreaterThan(100);

    const problems: string[] = [];
    for (const [id, files] of [...citedBy.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const item = itemsById.get(id);
      if (item && !item.checked && webappNotes(item).length === 0) {
        problems.push(`${where(item)} citado em ${[...files].sort().join(', ')}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('nota que deixa algo "no passo dela/deles" diz a fase de destino', () => {
    const deferred = /passos? del[ae]s?\b|nos passos\b/i;
    const phase = /Fase [CDE]\b/;
    const problems = items.flatMap((item) =>
      webappNotes(item)
        .filter((note) => deferred.test(note) && !phase.test(note))
        .map((note) => `${where(item)}: ${note.trim().slice(0, 140)}`),
    );
    expect(problems).toEqual([]);
  });

  it('nenhum item tem duas notas "No webapp"', () => {
    const problems = items
      .filter((item) => webappNotes(item).length > 1)
      .map((item) => `${where(item)}: ${webappNotes(item).length} notas`);
    expect(problems).toEqual([]);
  });

  it('toda nota de item usa o rótulo "No webapp" (as checagens acima só enxergam esse rótulo)', () => {
    const problems = items.flatMap((item) =>
      item.notes
        .filter((note) => !WEBAPP_NOTE.test(note))
        .map((note) => `${where(item)}: ${note.trim().slice(0, 80)}`),
    );
    expect(problems).toEqual([]);
  });
});
