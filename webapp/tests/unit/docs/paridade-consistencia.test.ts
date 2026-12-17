import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Consistência das listas de paridade (docs/paridade/*.md). Só lê arquivos.
 *
 * Formato das listas: cada item é uma linha `- [ ] ID — texto — fonte: ...`
 * ou `- [x] ...`, sem recuo; as notas vêm logo abaixo, indentadas, como
 * `  - **No webapp:** ...` (ou `**No webapp (ARQUITETURA §N):**`). Linha em
 * branco ou sem indentação encerra o item.
 *
 * Checagens:
 * 0. Toda linha com cara de item (`- [?] ID` com qualquer marcador de lista
 *    do Markdown — `-`, `*`, `+`, `1.`, `1)` —, recuo ou espaços a mais) é
 *    lida como item: `[X]`, `[-]`, `+ [ ]`, `1. [ ]`, `- [ ]  ID` ou um item
 *    recuado sumiriam das checagens abaixo sem aviso. E nenhuma nota
 *    "No webapp" fica solta (uma linha em branco entre o item e a nota a
 *    desligaria do item).
 * 1. Itens que citam o mesmo teste do Laravel (`Classe::test_*`, ou o
 *    `test_*` com a classe tirada do arquivo em "fonte") não ficam um [x] e
 *    outro [ ] sem nota "No webapp".
 * 2. ID de paridade citado em tests/**\/*.ts(x) existe nas listas (um item
 *    apagado, renumerado ou escrito de um jeito que o parser não lê seria
 *    apontado pelo arquivo de teste que o cita) e não fica [ ] sem nota.
 * 3. Nota que deixa algo para depois sem dizer quando ("no passo dela/deles",
 *    "nos passos", "do próximo passo", "no passo seguinte", "fica para
 *    depois", "numa fase futura"...) diz a fase (C, D ou E). A frase de tela
 *    "diz o próximo passo" (regra dos estados vazios) e a ordem "vai para
 *    depois de" não são adiamento e não contam. (A Fase E, a última, não vale
 *    como destino: a checagem 9 a recusa.)
 * 4. Nenhum item tem duas notas "No webapp".
 * 5. Toda nota de item usa o rótulo "No webapp" (outro rótulo escaparia das
 *    checagens 1, 2 e 4).
 * 6. Nenhuma nota "No webapp" fica vazia. Nas checagens 1 e 2, nota vazia
 *    também não conta como nota.
 * 7. A Fase D terminou (passo D4b): nenhuma nota manda trabalho para ela —
 *    seta (`→`, `->`, `=>`) apontando para a Fase D, um "passo D…" ou um
 *    "D4b" solto, "fica para/pra", "vai/vão para/pra", "passa para",
 *    "entra na/no", "deixado/adiado para" a Fase D ou um passo D são pegos; e
 *    item [ ] cuja nota cita a Fase D tem de dizer o que resta: a divergência
 *    registrada, a conferência no dia da troca ou que não se aplica (a Fase E,
 *    a última, não é mais destino). Citar um passo feito continua valendo,
 *    desde que diga o passo ("Fase D, passo D1" a "passo D3", "passo D3a",
 *    "passo D3b", "passo D4a" ou "passo D4b"): "Fase D" sozinha, ou
 *    "passo D4" sem a letra, não diz qual.
 * 8. Todo item [ ] tem nota "No webapp" (o que falta e para onde vai, ou por
 *    que não se aplica): item aberto sem nota não diz nada a quem lê.
 * 9. A Fase E (revisão) é a última, e todas as fases terminaram: nenhuma nota
 *    manda trabalho para fase nenhuma — seta (`→`, `->`, `=>`), "fica/vai/passa
 *    para (pra)", "entra na/no", "deixado/adiado para" uma fase (A a E), um
 *    passo ("passo C3") ou um passo solto depois da seta ("→ C3") —, nem para
 *    uma revisão sem fase ("fica para a revisão", "a triagem", "revisão do
 *    PWA"), nem usa "da Fase E" como destino ("na revisão da Fase E", "fica
 *    para a triagem da Fase E"); a nota de triagem ("ainda sem teste do webapp
 *    que cite este item…", "conferir e marcar, ou registrar a divergência") não
 *    é nota final, com ou sem a seta; e item [ ] não cita a Fase E sem o passo
 *    (a nota final diz a divergência, a decisão ou que não se aplica; "Fase E,
 *    passo E2" cita uma decisão tomada). O que só se confere com as contas
 *    reais é escrito "→ conferir no dia da troca (DEPLOY.md, roteiro 11.x)", e
 *    toda nota que fala do dia da troca usa essa forma.
 * 10. O mesmo comportamento do Laravel tem a mesma marca em todas as listas:
 *    itens de listas diferentes com a mesma fonte (o texto depois de
 *    "— fonte:", sem o "(ver …)" do fim) não ficam um [x] e outro [ ] — com ou
 *    sem nota (a nota de divergência vai nos dois, e os dois ficam [ ]).
 *
 * Cada checagem é uma função pura sobre os itens; os testes rodam todas nas
 * listas reais (nenhum problema) e em texto montado com o defeito (o
 * problema aparece, com a linha citada).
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

type ParsedList = { items: Item[]; problems: string[] };

const ITEM = /^- \[( |x)\] ([A-Z][A-Z0-9]*-\d+)\b(.*)$/;
/**
 * Qualquer linha que pareça item: marcador de lista do Markdown (`-`, `*`,
 * `+`, `1.`, `1)`), recuo e espaços em qualquer quantidade (inclusive
 * nenhum entre o marcador, a caixa e o ID, erro de digitação), caixa `[?]`.
 */
const ITEM_LIKE = /^\s*(?:[-*+]|\d+[.)])\s*\[.\]\s*[A-Z][A-Z0-9]*-\d+/;
const SUB_BULLET = /^\s+- /;
const CONTINUATION = /^\s+\S/;
const WEBAPP_NOTE = /^\s+- \*\*No webapp\b/;
/** Rótulo completo da nota e o texto depois dele. */
const WEBAPP_NOTE_TEXT = /^\s+- \*\*No webapp(?: \([^)]*\))?:\*\*(.*)$/;

function parseList(file: string, content: string): ParsedList {
  const items: Item[] = [];
  const problems: string[] = [];
  let current: Item | null = null;
  content.split('\n').forEach((raw, index) => {
    const line = index + 1;
    const match = ITEM.exec(raw);
    if (match) {
      current = {
        id: match[2] ?? '',
        file,
        line,
        checked: match[1] === 'x',
        text: match[3] ?? '',
        notes: [],
      };
      items.push(current);
      return;
    }
    if (ITEM_LIKE.test(raw)) {
      // Recuada, ela viraria nota do item de cima; com outro marcador, sumiria.
      problems.push(
        `${file}:${line}: linha com cara de item que não é lida como item (use "- [ ] ID" ou "- [x] ID", sem recuo): ${raw.trim().slice(0, 100)}`,
      );
      current = null;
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
    if (WEBAPP_NOTE.test(raw)) {
      problems.push(
        `${file}:${line}: nota "No webapp" solta, fora de item (linha em branco ou texto entre o item e a nota?): ${raw.trim().slice(0, 100)}`,
      );
    }
    current = null;
  });
  return { items, problems };
}

function loadLists(): ParsedList {
  const parsed = readdirSync(docsDir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => parseList(name, readFileSync(path.join(docsDir, name), 'utf8')));
  return {
    items: parsed.flatMap((list) => list.items),
    problems: parsed.flatMap((list) => list.problems),
  };
}

function webappNotes(item: Item): string[] {
  return item.notes.filter((note) => WEBAPP_NOTE.test(note));
}

/** Nota com texto depois do rótulo (letra ou número). */
function noteHasText(note: string): boolean {
  const text = WEBAPP_NOTE_TEXT.exec(note)?.[1] ?? '';
  return /[\p{L}\p{N}]/u.test(text);
}

/** Para as checagens 1 e 2: só conta nota "No webapp" que diz alguma coisa. */
function hasWebappNote(item: Item): boolean {
  return webappNotes(item).some(noteHasText);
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

function groupByLaravelTest(items: Item[]): Map<string, Item[]> {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    for (const key of laravelTests(item)) {
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
  }
  return groups;
}

/** Checagem 1. */
function sameLaravelTestProblems(groups: Map<string, Item[]>): string[] {
  const problems: string[] = [];
  for (const [key, group] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const marked = group.filter((item) => item.checked);
    if (marked.length === 0) continue;
    for (const item of group) {
      if (!item.checked && !hasWebappNote(item)) {
        problems.push(`${key}: ${where(item)} sem nota, mas ${marked.map(where).join(', ')}`);
      }
    }
  }
  return problems;
}

/**
 * Checagem 2. `citedBy`: ID → arquivos de teste que o citam. ID que não está
 * em lista nenhuma também é problema: o item foi apagado ou renumerado, ou
 * está escrito de um jeito que o parser não lê (e então sumiria das outras
 * checagens sem aviso).
 */
function citedIdProblems(items: Item[], citedBy: Map<string, Set<string>>): string[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const problems: string[] = [];
  for (const [id, files] of [...citedBy.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const item = byId.get(id);
    const cited = [...files].sort().join(', ');
    if (!item) {
      problems.push(
        `${id} citado em ${cited} não existe nas listas (item apagado, renumerado ou escrito de um jeito que o parser não lê?)`,
      );
    } else if (!item.checked && !hasWebappNote(item)) {
      problems.push(`${where(item)} citado em ${cited}`);
    }
  }
  return problems;
}

/**
 * Adiamento sem dizer quando. "do/no/pelo próximo passo", "para o próximo
 * passo", "no passo seguinte" (e o mesmo com etapa/fase) são adiamento; "diz
 * o próximo passo", "o aviso com o próximo passo" e "e o próximo passo" são a
 * frase da regra dos estados vazios (o texto da tela diz o que fazer) e não
 * casam: o adiamento sempre vem depois de preposição (no, do, pelo, para o,
 * até o). "Fica para depois" e "numa fase futura" também são adiamento; "vai
 * para depois de qualquer taxa" (ordem) não é: "para depois" seguido de
 * "de/do/da" não casa.
 */
const DEFERRED = new RegExp(
  [
    String.raw`passos? del[ae]s?\b`,
    String.raw`\bnos passos\b`,
    String.raw`\b(?:n|d|pel)[oa]s? próxim[oa]s? (?:passos?|etapas?|fases?)\b`,
    String.raw`\b(?:para|até) [oa]s? próxim[oa]s? (?:passos?|etapas?|fases?)\b`,
    String.raw`\b(?:n|d|pel)[oa]s? (?:passos?|etapas?|fases?) seguintes?\b`,
    String.raw`\b(?:para|até) [oa]s? (?:passos?|etapas?|fases?) seguintes?\b`,
    String.raw`\bpara depois\b(?!\s+d[aeo]s?\b)`,
    String.raw`\bfases? futuras?\b`,
  ].join('|'),
  'i',
);
const PHASE = /Fase [CDE]\b/;

/** Checagem 3. */
function deferredWithoutPhaseProblems(items: Item[]): string[] {
  return items.flatMap((item) =>
    webappNotes(item)
      .filter((note) => DEFERRED.test(note) && !PHASE.test(note))
      .map((note) => `${where(item)}: ${note.trim().slice(0, 140)}`),
  );
}

/** Checagem 4. */
function duplicateNoteProblems(items: Item[]): string[] {
  return items
    .filter((item) => webappNotes(item).length > 1)
    .map((item) => `${where(item)}: ${webappNotes(item).length} notas`);
}

/** Checagem 5. */
function foreignLabelProblems(items: Item[]): string[] {
  return items.flatMap((item) =>
    item.notes
      .filter((note) => !WEBAPP_NOTE.test(note))
      .map((note) => `${where(item)}: ${note.trim().slice(0, 80)}`),
  );
}

/** Checagem 6. */
function emptyNoteProblems(items: Item[]): string[] {
  return items.flatMap((item) =>
    webappNotes(item)
      .filter((note) => !noteHasText(note))
      .map((note) => `${where(item)}: nota vazia "${note.trim()}"`),
  );
}

/**
 * "Fase D" sem o passo logo depois: ", passo D1", ", passo D2", ", passo D3" (ou as partes D3a e
 * D3b), ", passo D4a" ou ", passo D4b".
 */
const PHASE_D_WITHOUT_STEP = /Fase D(?!, passo D(?:[12]|3[ab]?|4[ab])\b)/;

/** "passo D4" sem a letra da parte (o D4 foi dividido em D4a e D4b). */
const BARE_STEP_D4 = /passo D4(?![ab]\b)/;

/**
 * Trabalho mandado para a Fase D, que já terminou: seta, "fica para" ou "entra em" apontando
 * para a Fase D ou para um passo D (citar um passo feito, sem seta, continua valendo).
 */
const TO_PHASE_D =
  /(?:→|->|=>|\bfica(?:m)?\s+(?:para|pra)|\bvai\s+(?:para|pra)|\bvão\s+(?:para|pra)|\bpassa(?:m)?\s+(?:para|pra)|\bentra(?:m)?\s+n[ao]|\b(?:deixad|adiad)[oa]s?\s+(?:para|pra))\s*(?:a\s+|o\s+|à\s+|ao\s+)?(?:Fase D\b|passo D\d|D\d[ab]?\b)/i;

/**
 * Item aberto que cita a Fase D precisa dizer o que resta: a divergência registrada, a conferência
 * no dia da troca ou que não se aplica.
 */
const OPEN_ITEM_DESTINATION = /não se aplica|divergência|→ conferir no dia da troca/i;

/** Checagem 7. */
function phaseDWithoutStepProblems(items: Item[]): string[] {
  return items.flatMap((item) =>
    webappNotes(item)
      .filter(
        (note) =>
          PHASE_D_WITHOUT_STEP.test(note) ||
          BARE_STEP_D4.test(note) ||
          TO_PHASE_D.test(note) ||
          (!item.checked && /Fase D\b/.test(note) && !OPEN_ITEM_DESTINATION.test(note)),
      )
      .map((note) => `${where(item)}: ${note.trim().slice(0, 140)}`),
  );
}

/**
 * Trabalho mandado para uma fase — todas terminaram, e a E é a última: seta, "fica para", "entra
 * em" ou "deixado para" uma fase (A a E), um passo ("passo C3") ou, depois da seta, um passo solto
 * ("→ C3", "-> D4b").
 */
const TO_ANY_PHASE =
  /(?:(?:→|->|=>)\s*(?:a\s+|o\s+|à\s+|ao\s+)?(?:Fase [A-E]\b|passo [A-E]\d|[A-E]\d[ab]?\b)|(?:\bfica(?:m)?\s+(?:para|pra)|\bvai\s+(?:para|pra)|\bvão\s+(?:para|pra)|\bpassa(?:m)?\s+(?:para|pra)|\bentra(?:m)?\s+n[ao]|\b(?:deixad|adiad)[oa]s?\s+(?:para|pra))\s*(?:a\s+|o\s+|à\s+|ao\s+)?(?:Fase [A-E]\b|passo [A-E]\d))/i;

/** Trabalho mandado para uma revisão sem fase ("fica para a revisão do PWA", "vai para a triagem"). */
const TO_REVIEW =
  /\b(?:fica(?:m)?|vai|vão|passa(?:m)?|deixad[oa]s?|adiad[oa]s?)\s+(?:para|pra)\s+(?:a\s+|o\s+)?(?:revisão|triagem)\b|\brevisão do PWA\b/i;

/** A nota de triagem, que não é nota final (com ou sem a seta para a Fase E). */
const TRIAGE_NOTE =
  /ainda sem teste do webapp|conferência item a item contra o código|conferir e marcar, ou registrar/i;

/** "da Fase E" como destino ("na revisão da Fase E", "a triagem da Fase E"). */
const OF_PHASE_E = /\bda Fase E\b/i;

/** "Fase E" sem o passo logo depois (num item aberto, é destino). */
const PHASE_E_WITHOUT_STEP = /Fase E\b(?!, passo E\d)/;

/** A única forma da conferência que fica para o dia da troca. */
const DAY_OF_SWITCH_FORM = /→ conferir no dia da troca \(DEPLOY\.md, roteiro 11\.\d+\)/;

/** Checagem 9. */
function phaseEDestinationProblems(items: Item[]): string[] {
  return items.flatMap((item) =>
    webappNotes(item)
      .filter(
        (note) =>
          TO_ANY_PHASE.test(note) ||
          TO_REVIEW.test(note) ||
          TRIAGE_NOTE.test(note) ||
          OF_PHASE_E.test(note) ||
          (!item.checked && PHASE_E_WITHOUT_STEP.test(note)) ||
          (/dia da troca/i.test(note) && !DAY_OF_SWITCH_FORM.test(note)),
      )
      .map((note) => `${where(item)}: ${note.trim().slice(0, 140)}`),
  );
}

/** Checagem 8. */
function openWithoutNoteProblems(items: Item[]): string[] {
  return items
    .filter((item) => !item.checked && !webappNotes(item).some(noteHasText))
    .map((item) => `${where(item)}: item [ ] sem nota "No webapp"`);
}

/** A fonte do item (depois de "— fonte:"), sem o "(ver …)" do fim e o ponto final. */
function sourceOf(item: Item): string | null {
  const index = item.text.lastIndexOf('— fonte:');
  if (index < 0) return null;
  return item.text
    .slice(index + '— fonte:'.length)
    .trim()
    .replace(/\s*\((?:ver|mesmo que|como)\b[^)]*\)\s*$/i, '')
    .replace(/\.$/, '');
}

/** Checagem 10: itens de listas diferentes com a mesma fonte têm a mesma marca. */
function crossListMarkProblems(items: Item[]): string[] {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const source = sourceOf(item);
    if (source) groups.set(source, [...(groups.get(source) ?? []), item]);
  }
  const problems: string[] = [];
  for (const [source, group] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (new Set(group.map((item) => item.file)).size < 2) continue;
    if (new Set(group.map((item) => item.checked)).size < 2) continue;
    problems.push(`${source}: ${group.map(where).join(', ')}`);
  }
  return problems;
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

const lists = loadLists();
const items = lists.items;

describe('listas de paridade', () => {
  it('são lidas (o parser encontrou os itens e as notas) e toda linha com cara de item é item', () => {
    expect(items.length).toBeGreaterThan(2000);
    expect(items.filter((item) => webappNotes(item).length > 0).length).toBeGreaterThan(500);
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    expect(lists.problems).toEqual([]);
  });

  it('o mesmo teste do Laravel não está [x] numa lista e [ ] sem nota "No webapp" em outra', () => {
    const groups = groupByLaravelTest(items);
    // Garante que a extração continua achando os espelhos entre listas.
    const shared = [...groups.values()].filter(
      (group) => new Set(group.map((i) => i.file)).size > 1,
    );
    expect(shared.length).toBeGreaterThan(100);
    expect(sameLaravelTestProblems(groups)).toEqual([]);
  });

  it('ID de paridade citado em tests/ existe nas listas e não está [ ] sem nota "No webapp"', () => {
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
    expect(citedIdProblems(items, citedBy)).toEqual([]);
  });

  it('nota que deixa algo para depois ("no passo dela", "do próximo passo", "fica para depois"...) diz a fase de destino', () => {
    expect(deferredWithoutPhaseProblems(items)).toEqual([]);
  });

  it('nenhum item tem duas notas "No webapp"', () => {
    expect(duplicateNoteProblems(items)).toEqual([]);
  });

  it('toda nota de item usa o rótulo "No webapp" (as checagens acima só enxergam esse rótulo)', () => {
    expect(foreignLabelProblems(items)).toEqual([]);
  });

  it('nenhuma nota "No webapp" está vazia', () => {
    expect(emptyNoteProblems(items)).toEqual([]);
  });

  it('nenhuma nota manda trabalho para a Fase D, que terminou ("→ Fase D", "fica para o passo D…"), e a que cita um passo feito diz qual', () => {
    // Piso só para provar que a leitura ainda acha as notas que citam uma fase ou um passo
    // (é nelas que a checagem 7 procura). Não só "Fase D/E": a triagem final da paridade (passo
    // E2) trocou as notas que mandavam trabalho para a revisão pela nota final, e esse número
    // caiu de propósito.
    expect(
      items.filter((item) =>
        webappNotes(item).some((note) => /Fase [A-E]\b|passo [A-E]\d/.test(note)),
      ).length,
    ).toBeGreaterThan(100);
    expect(phaseDWithoutStepProblems(items)).toEqual([]);
  });

  it('nenhuma nota manda trabalho para uma fase ("→ Fase C", "fica para o passo C3", "→ Fase E", "da Fase E") nem para uma revisão sem fase ("revisão do PWA"), nenhuma é a nota de triagem, item [ ] não cita a Fase E sem o passo, e o dia da troca é "→ conferir no dia da troca (DEPLOY.md, roteiro 11.x)"', () => {
    // Piso só para provar que a leitura acha as notas do dia da troca (é a forma que sobra).
    expect(
      items.filter((item) => webappNotes(item).some((note) => DAY_OF_SWITCH_FORM.test(note)))
        .length,
    ).toBeGreaterThanOrEqual(5);
    expect(phaseEDestinationProblems(items)).toEqual([]);
  });

  it('o mesmo comportamento do Laravel (a mesma fonte) tem a mesma marca em todas as listas', () => {
    // Piso só para provar que a leitura acha as fontes repetidas entre listas.
    const shared = new Map<string, Set<string>>();
    for (const item of items) {
      const source = sourceOf(item);
      if (source) shared.set(source, (shared.get(source) ?? new Set()).add(item.file));
    }
    expect([...shared.values()].filter((files) => files.size > 1).length).toBeGreaterThan(100);
    expect(crossListMarkProblems(items)).toEqual([]);
  });

  it('todo item [ ] tem nota "No webapp" (o que falta e para onde vai, ou por que não se aplica)', () => {
    // Piso só para provar que a leitura separa [ ] de [x]; cai à medida que a triagem da Fase E
    // fecha itens (83 depois do lote de telas.md; os que sobram são decisões e "não se aplica").
    expect(items.filter((item) => !item.checked).length).toBeGreaterThan(50);
    expect(openWithoutNoteProblems(items)).toEqual([]);
  });
});

/**
 * Texto montado com cada defeito: prova que as checagens o pegam. IDs
 * fictícios (`TESTE-*`); este arquivo fica fora da checagem 2.
 */
describe('as checagens pegam o defeito (texto montado)', () => {
  const parse = (lines: string[]) => parseList('montado.md', lines.join('\n'));

  it('linha com cara de item e marcador "[X]", "[-]", recuo ou "*" é citada com a linha', () => {
    const { items: parsed, problems } = parse([
      '- [x] TESTE-001 — item normal',
      '- [X] TESTE-002 — marcador maiúsculo',
      '  - [ ] TESTE-003 — recuado (viraria nota do TESTE-001)',
      '- [-] TESTE-004 — outro marcador',
      '* [x] TESTE-005 — asterisco',
      ' - [ ] TESTE-006 — um espaço de recuo',
    ]);
    expect(parsed.map((item) => item.id)).toEqual(['TESTE-001']);
    expect(parsed[0]?.notes).toEqual([]);
    expect(problems).toHaveLength(5);
    expect(problems[0]).toMatch(/^montado\.md:2: .*- \[X\] TESTE-002/);
    expect(problems[1]).toMatch(/^montado\.md:3: .*- \[ \] TESTE-003/);
    expect(problems[2]).toMatch(/^montado\.md:4: .*- \[-\] TESTE-004/);
    expect(problems[3]).toMatch(/^montado\.md:5: .*\* \[x\] TESTE-005/);
    expect(problems[4]).toMatch(/^montado\.md:6: .*- \[ \] TESTE-006/);
  });

  it('outros marcadores de lista do Markdown e espaços a mais também são citados com a linha', () => {
    const { items: parsed, problems } = parse([
      '- [x] TESTE-001 — item normal',
      '+ [ ] TESTE-002 — marcador +',
      '1. [ ] TESTE-003 — lista numerada com ponto',
      '2) [x] TESTE-004 — lista numerada com parêntese',
      '- [ ]  TESTE-005 — dois espaços antes do ID',
      '-  [ ] TESTE-006 — dois espaços depois do marcador',
      '- [x]\tTESTE-007 — tab antes do ID',
      '10. [ ] TESTE-008 — número de dois dígitos',
      '- [ ]TESTE-009 — sem espaço entre a caixa e o ID',
      '-[x] TESTE-010 — sem espaço entre o marcador e a caixa',
    ]);
    expect(parsed.map((item) => item.id)).toEqual(['TESTE-001']);
    expect(problems.map((problem) => problem.split(': ')[0])).toEqual(
      [2, 3, 4, 5, 6, 7, 8, 9, 10].map((line) => `montado.md:${line}`),
    );
    expect(problems[0]).toMatch(/\+ \[ \] TESTE-002/);
    expect(problems[1]).toMatch(/1\. \[ \] TESTE-003/);
    expect(problems[3]).toMatch(/- \[ \] {2}TESTE-005/);
  });

  it('nota "No webapp" separada do item por linha em branco é citada como solta', () => {
    const { items: parsed, problems } = parse([
      '- [x] TESTE-001 — item',
      '',
      '  - **No webapp:** ficou solta.',
    ]);
    expect(parsed[0]?.notes).toEqual([]);
    expect(problems).toEqual([
      'montado.md:3: nota "No webapp" solta, fora de item (linha em branco ou texto entre o item e a nota?): - **No webapp:** ficou solta.',
    ]);
  });

  it('nota "No webapp" vazia não conta nas checagens 1 e 2 e é citada pela 6', () => {
    const { items: parsed, problems } = parse([
      '- [x] TESTE-001 — `TesteTest::test_um_caso` — fonte: tests/Feature/TesteTest.php:1',
      '- [ ] TESTE-002 — `TesteTest::test_um_caso` — fonte: tests/Feature/TesteTest.php:1',
      '  - **No webapp:**',
      '- [ ] TESTE-003 — citado num teste do webapp',
      '  - **No webapp (ARQUITETURA §5):**   ',
      '- [ ] TESTE-004 — com nota de verdade',
      '  - **No webapp:** fica para a Fase C.',
    ]);
    expect(problems).toEqual([]);
    expect(sameLaravelTestProblems(groupByLaravelTest(parsed))).toEqual([
      'TesteTest::test_um_caso: TESTE-002 [ ] (montado.md:2) sem nota, mas TESTE-001 [x] (montado.md:1)',
    ]);
    const cited = new Map([
      ['TESTE-003', new Set(['tests/x.test.ts'])],
      ['TESTE-004', new Set(['tests/x.test.ts'])],
    ]);
    expect(citedIdProblems(parsed, cited)).toEqual([
      'TESTE-003 [ ] (montado.md:4) citado em tests/x.test.ts',
    ]);
    expect(emptyNoteProblems(parsed)).toHaveLength(2);
  });

  it('checagem 2: ID citado em teste que não existe nas listas é apontado pelo arquivo de teste', () => {
    // TESTE-002 está escrito com "+": o parser não o lê, e a checagem 0 o cita.
    const { items: parsed, problems } = parse([
      '- [x] TESTE-001 — item',
      '+ [ ] TESTE-002 — marcador que o parser não lê',
    ]);
    expect(problems).toHaveLength(1);
    const cited = new Map([
      ['TESTE-001', new Set(['tests/a.test.ts'])],
      ['TESTE-002', new Set(['tests/b.test.ts', 'tests/a.test.ts'])],
      ['TESTE-099', new Set(['tests/e2e/c.spec.ts'])],
    ]);
    expect(citedIdProblems(parsed, cited)).toEqual([
      'TESTE-002 citado em tests/a.test.ts, tests/b.test.ts não existe nas listas (item apagado, renumerado ou escrito de um jeito que o parser não lê?)',
      'TESTE-099 citado em tests/e2e/c.spec.ts não existe nas listas (item apagado, renumerado ou escrito de um jeito que o parser não lê?)',
    ]);
  });

  it('checagem 3: adiamento sem fase é pego; com a fase passa; a frase de tela e a ordem "para depois de" não contam', () => {
    const note = (text: string) => `  - **No webapp:** ${text}`;
    const deferred = [
      '`validatePostMediaForPlatform` para o composer do próximo passo.',
      'o restante fica no próximo passo.',
      'o resto fica para o próximo passo.',
      'chega no passo seguinte.',
      'as telas ficam nos próximos passos.',
      'o restante fica no passo dela.',
      'as demais telas nos passos deles.',
      'o seletor chega na próxima etapa.',
      'o restante fica para depois.',
      'o seletor fica para uma fase futura.',
      'as telas ficam para fases futuras.',
    ];
    const screenPhrase = [
      'sem vínculo, estado vazio que diz o próximo passo (seção 16).',
      'o painel mostra o aviso com o próximo passo no lugar das seções.',
      'os estados vazios dizem o próximo passo, como manda a regra.',
      'os indicadores como "indisponível" e o próximo passo (D2).',
      'a taxa nula vai para depois de qualquer taxa (inclusive 0).',
      'os e-mails ficam na outbox para depois do commit.',
    ];
    const { items: parsed } = parse(
      [
        ...deferred,
        ...screenPhrase,
        'o resto fica para o próximo passo (Fase D).',
        'o restante fica para depois (Fase C).',
        'o seletor fica para uma fase futura (Fase E).',
      ].flatMap((text, index) => [
        `- [ ] TESTE-${String(index + 1).padStart(3, '0')} — item`,
        note(text),
      ]),
    );
    const flagged = deferredWithoutPhaseProblems(parsed).map((problem) => problem.split(' ')[0]);
    expect(flagged).toEqual(
      deferred.map((_, index) => `TESTE-${String(index + 1).padStart(3, '0')}`),
    );
  });

  it('checagem 7: seta (→, ->, =>) ou "fica/vai/passa para (pra)"/"entra" na Fase D, num passo D ou num D4b solto é pego, "Fase D" sem o passo e "passo D4" sem a letra também, e item [ ] que cita a Fase D sem dizer o que resta (divergência, dia da troca ou "não se aplica"; a Fase E não vale mais); citar um passo feito passa', () => {
    const { items: parsed, problems } = parse([
      '- [ ] TESTE-001 — item',
      '  - **No webapp:** o batimento → Fase D.',
      '- [ ] TESTE-002 — item',
      '  - **No webapp:** a exportação LGPD → Fase D (a policy já existe).',
      '- [x] TESTE-003 — item',
      '  - **No webapp:** pronto; o disparo é da Fase D, que fecha o resto.',
      '- [ ] TESTE-004 — item',
      '  - **No webapp:** o importador da Fase D, passo 4 mapeia a chave.',
      '- [ ] TESTE-005 — item',
      '  - **No webapp:** → Fase D, passo D3 (LGPD).',
      '- [ ] TESTE-006 — item',
      '  - **No webapp:** coluna a coluna fica para o importador (Fase D, passo D4).',
      '- [x] TESTE-007 — item',
      '  - **No webapp:** o envio mensal (Fase D, passo D2) chama.',
      '- [ ] TESTE-008 — item',
      '  - **No webapp:** → Fase D, passo D5.',
      '- [ ] TESTE-009 — item',
      '  - **No webapp:** → Fase C, passo C1; o resto → conferir no dia da troca (DEPLOY.md, roteiro 11.1).',
      '- [ ] TESTE-010 — item',
      '  - **No webapp:** o monitor externo está no DEPLOY.md (Fase D, passo D4b).',
      '- [x] TESTE-011 — item',
      '  - **No webapp:** a CLI do container (Fase D, passo D4a) faz isso.',
      '- [ ] TESTE-012 — item',
      '  - **No webapp:** conferir com a Meta real no passo D4 (PENDENCIAS).',
      '- [ ] TESTE-013 — item',
      '  - **No webapp:** → Fase D, passo D4c.',
      '- [ ] TESTE-014 — item',
      '  - **No webapp:** fica para o passo D4.',
      '- [ ] TESTE-015 — item',
      '  - **No webapp:** conferir com a Meta real → Fase D, passo D4b (PENDENCIAS).',
      '- [ ] TESTE-016 — item',
      '  - **No webapp:** o resto fica para a Fase D, passo D4b.',
      '- [ ] TESTE-017 — item',
      '  - **No webapp:** a conferência entra no passo D4b (roteiro).',
      '- [ ] TESTE-018 — item',
      '  - **No webapp:** → passo D3a (saúde).',
      '- [ ] TESTE-019 — item',
      '  - **No webapp:** a Meta real → conferir no dia da troca (DEPLOY.md, roteiro 11.1).',
      '- [x] TESTE-020 — item',
      '  - **No webapp:** feito na Fase D, passo D3a; o roteiro → conferir no dia da troca (DEPLOY.md, roteiro 11.2).',
      '- [ ] TESTE-021 — item',
      '  - **No webapp:** conferir → D4b.',
      '- [ ] TESTE-022 — item',
      '  - **No webapp:** -> Fase D, passo D4b.',
      '- [ ] TESTE-023 — item',
      '  - **No webapp:** a conferência vai para a Fase D, passo D4b.',
      '- [ ] TESTE-024 — item',
      '  - **No webapp:** o roteiro fica pra Fase D, passo D4b.',
      '- [ ] TESTE-025 — item',
      '  - **No webapp:** falta conferir com a Meta real (Fase D, passo D4b; PENDENCIAS).',
      '- [ ] TESTE-026 — item',
      '  - **No webapp:** a ponte da Fase D, passo D2 não existe aqui: não se aplica.',
      '- [x] TESTE-027 — item',
      '  - **No webapp:** => passo D4b.',
      '- [ ] TESTE-028 — item',
      '  - **No webapp:** o gerador ficou no passo D4a (Fase D, passo D4a); o resto não se aplica.',
      '- [ ] TESTE-029 — item',
      '  - **No webapp:** divergência registrada (Fase D, passo D3b; ARQUITETURA §30).',
      '- [ ] TESTE-030 — item',
      '  - **No webapp:** o importador (Fase D, passo D4a); o resto → Fase E.',
    ]);
    expect(problems).toEqual([]);
    expect(phaseDWithoutStepProblems(parsed).map((problem) => problem.split(' ')[0])).toEqual([
      'TESTE-001',
      'TESTE-002',
      'TESTE-003',
      'TESTE-004',
      'TESTE-005',
      'TESTE-006',
      'TESTE-008',
      'TESTE-010',
      'TESTE-012',
      'TESTE-013',
      'TESTE-014',
      'TESTE-015',
      'TESTE-016',
      'TESTE-017',
      'TESTE-018',
      'TESTE-021',
      'TESTE-022',
      'TESTE-023',
      'TESTE-024',
      'TESTE-025',
      'TESTE-027',
      'TESTE-030',
    ]);
  });

  it('checagem 9: "→ Fase E", "fica/vai/passa para a Fase E", "entra na Fase E", "da Fase E" como destino, item [ ] citando a Fase E sem o passo e o dia da troca fora da forma são pegos; a forma do dia da troca, o passo E citado e o [x] com "Fase E, passo E2" passam', () => {
    const { items: parsed, problems } = parse([
      '- [ ] TESTE-001 — item',
      '  - **No webapp:** o teste do resto → Fase E.',
      '- [x] TESTE-002 — item',
      '  - **No webapp:** pronto; a tela fica para a Fase E.',
      '- [ ] TESTE-003 — item',
      '  - **No webapp:** a lista geral fica para a revisão de interface da Fase E.',
      '- [ ] TESTE-004 — item',
      '  - **No webapp:** falta o teste do composer sem conta (Fase E).',
      '- [ ] TESTE-005 — item',
      '  - **No webapp:** conferir com a Meta real → Fase E (dia da troca: DEPLOY.md, roteiro 11.1).',
      '- [ ] TESTE-006 — item',
      '  - **No webapp:** a conferência real fica para o dia da troca (PENDENCIAS).',
      '- [x] TESTE-007 — item',
      '  - **No webapp:** a tela entra na Fase E.',
      '- [ ] TESTE-008 — item',
      '  - **No webapp:** -> passo E3 (revisão).',
      '- [ ] TESTE-009 — item',
      '  - **No webapp:** a Meta real → conferir no dia da troca (DEPLOY.md, roteiro 11.4).',
      '- [x] TESTE-010 — item',
      '  - **No webapp:** decisão final (Fase E, passo E2): sem tela, como no Laravel.',
      '- [ ] TESTE-011 — item',
      '  - **No webapp:** divergência (ARQUITETURA §15; decisão da Fase E, passo E2).',
      '- [x] TESTE-012 — item',
      '  - **No webapp:** a mesma regra (teste citado); o roteiro → conferir no dia da troca (DEPLOY.md, roteiro 11.8).',
      '- [ ] TESTE-013 — item',
      '  - **No webapp:** a Meta real, no dia da troca (DEPLOY.md, roteiro 11.4).',
      '- [ ] TESTE-014 — item',
      '  - **No webapp:** o despachante que publica ou pula o post → Fase C.',
      '- [x] TESTE-015 — item',
      '  - **No webapp:** pronto; o ponto de extensão da nuvem fica para o passo C3.',
      '- [ ] TESTE-016 — item',
      '  - **No webapp:** filtros com 16 px; a área segura e os demais campos ficam para a revisão do PWA.',
      '- [ ] TESTE-017 — item',
      '  - **No webapp:** ainda sem teste do webapp que cite este item nem conferência item a item contra o código; conferir e marcar, ou registrar a divergência (triagem final da paridade).',
      '- [x] TESTE-018 — item',
      '  - **No webapp:** a tela de integrações → Fase A.',
      '- [ ] TESTE-019 — item',
      '  - **No webapp:** o resto -> C3.',
      '- [x] TESTE-020 — item',
      '  - **No webapp:** a lista geral vai para a triagem.',
      '- [x] TESTE-021 — item',
      '  - **No webapp:** feito no passo C3 (Fase C), com o teste citado; a revisão interna do composer continua (D1).',
      '- [x] TESTE-022 — item',
      '  - **No webapp:** "gestor: cada permissão do catálogo confere item a item" (teste citado).',
    ]);
    expect(problems).toEqual([]);
    expect(phaseEDestinationProblems(parsed).map((problem) => problem.split(' ')[0])).toEqual([
      'TESTE-001',
      'TESTE-002',
      'TESTE-003',
      'TESTE-004',
      'TESTE-005',
      'TESTE-006',
      'TESTE-007',
      'TESTE-008',
      'TESTE-011',
      'TESTE-013',
      'TESTE-014',
      'TESTE-015',
      'TESTE-016',
      'TESTE-017',
      'TESTE-018',
      'TESTE-019',
      'TESTE-020',
    ]);
  });

  it('checagem 10: a mesma fonte em listas diferentes com [x] numa e [ ] noutra é pega, com ou sem nota e com o "(ver …)" do fim; na mesma lista, ou com a mesma marca, passa', () => {
    const a = parseList(
      'a.md',
      [
        '- [x] TESTE-001 — 429 — fonte: resources/views/errors/429.blade.php:1-9',
        '- [x] TESTE-002 — 503 — fonte: resources/views/errors/503.blade.php:1-9',
        '- [ ] TESTE-003 — banco — fonte: bootstrap/app.php:60-70',
        '  - **No webapp:** divergência (ARQUITETURA §15).',
        '- [x] TESTE-004 — 404 — fonte: resources/views/errors/404.blade.php:1-9',
      ].join('\n'),
    ).items;
    const b = parseList(
      'b.md',
      [
        '- [ ] TESTE-101 — 429 — fonte: resources/views/errors/429.blade.php:1-9 (ver TESTE-001)',
        '  - **No webapp:** divergência (ARQUITETURA §15).',
        '- [x] TESTE-102 — 503 — fonte: resources/views/errors/503.blade.php:1-9.',
        '- [x] TESTE-103 — banco — fonte: bootstrap/app.php:60-70',
        '- [x] TESTE-104 — 404 — fonte: resources/views/errors/404.blade.php:1-9 (ver TESTE-004)',
        '- [ ] TESTE-105 — mesma lista — fonte: resources/views/errors/419.blade.php:1-9',
        '  - **No webapp:** não se aplica.',
        '- [x] TESTE-106 — mesma lista — fonte: resources/views/errors/419.blade.php:1-9',
      ].join('\n'),
    ).items;
    expect(crossListMarkProblems([...a, ...b])).toEqual([
      'bootstrap/app.php:60-70: TESTE-003 [ ] (a.md:3), TESTE-103 [x] (b.md:4)',
      'resources/views/errors/429.blade.php:1-9: TESTE-001 [x] (a.md:1), TESTE-101 [ ] (b.md:1)',
    ]);
  });

  it('checagem 8: item [ ] sem nota, ou só com nota vazia, é citado; [x] sem nota e [ ] com nota passam', () => {
    const { items: parsed, problems } = parse([
      '- [ ] TESTE-001 — item aberto sem nota',
      '- [ ] TESTE-002 — item aberto com nota',
      '  - **No webapp:** → conferir no dia da troca (DEPLOY.md, roteiro 11.1).',
      '- [x] TESTE-003 — item feito sem nota',
      '- [ ] TESTE-004 — item aberto com nota vazia',
      '  - **No webapp:**',
    ]);
    expect(problems).toEqual([]);
    expect(openWithoutNoteProblems(parsed).map((problem) => problem.split(' ')[0])).toEqual([
      'TESTE-001',
      'TESTE-004',
    ]);
  });
});
