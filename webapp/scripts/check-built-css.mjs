#!/usr/bin/env node
/**
 * Checagem do CSS gerado pelo build (ARQUITETURA §15, "CSS do build").
 *
 *   node scripts/check-built-css.mjs              lê os .css de .next/static (depois do npm run build)
 *   node scripts/check-built-css.mjs <arquivo|pasta>...
 *   npm run check:css
 *
 * Confere, no CSS que vai para o navegador, as declarações essenciais dos componentes do
 * src/app/globals.css nos temas claro e escuro (lista ESSENTIAL_RULES, abaixo). Sai com 0 quando
 * todas estão lá com o valor esperado; com 1 quando falta alguma ou o valor mudou; com 2 quando
 * não há CSS para ler. Roda no Dockerfile logo depois do build do Next (a imagem não é gerada
 * com CSS quebrado), no CI depois do build e à mão.
 *
 * Por que existe: o minificador do CSS (lightningcss, no `optimize` do Tailwind) às vezes apagava
 * uma regra inteira de componente (o `.btn-primary` escuro saiu sem fundo, o `.btn-secondary`
 * escuro sem borda), conforme a sorte de cada processo do build. O globals.css foi reescrito para
 * não cair nesse caminho; esta checagem é a rede de segurança se algo parecido voltar.
 *
 * Sem dependência: um leitor de CSS mínimo, suficiente para o CSS minificado do build.
 */
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOVER = '@media (hover:hover)';

/**
 * Declarações que não podem faltar. `selector` é escrito como o minificador imprime (sem aspas no
 * atributo, sem espaço depois da vírgula); `media` é a @media em volta (só a do hover). Mudou a cor
 * de um componente de propósito no globals.css? Atualize aqui também.
 */
export const ESSENTIAL_RULES = [
  {
    component: 'página (body)',
    theme: 'claro',
    selector: 'body',
    declarations: { 'background-color': 'var(--color-slate-50)', color: 'var(--color-slate-900)' },
  },
  {
    component: 'página (body)',
    theme: 'escuro',
    selector: 'body:where(.dark,.dark *)',
    declarations: { 'background-color': 'var(--color-slate-950)', color: 'var(--color-slate-100)' },
  },
  {
    component: 'cartão (.card)',
    theme: 'claro',
    selector: '.card',
    declarations: {
      'border-color': 'var(--color-slate-200)',
      'background-color': 'var(--color-white)',
    },
  },
  {
    component: 'cartão (.card)',
    theme: 'escuro',
    selector: '.card:where(.dark,.dark *)',
    declarations: {
      'border-color': 'var(--color-slate-800)',
      'background-color': 'var(--color-slate-900)',
    },
  },
  {
    component: 'botão primário (.btn-primary)',
    theme: 'claro',
    selector: '.btn-primary',
    declarations: { 'background-color': 'var(--color-slate-950)', color: 'var(--color-slate-50)' },
  },
  {
    component: 'botão primário (.btn-primary)',
    theme: 'claro, com o mouse em cima',
    media: HOVER,
    selector: '.btn-primary:hover',
    declarations: { 'background-color': 'var(--color-slate-800)' },
  },
  {
    component: 'botão primário (.btn-primary)',
    theme: 'escuro',
    selector: '.btn-primary:where(.dark,.dark *)',
    declarations: { 'background-color': 'var(--color-slate-50)', color: 'var(--color-slate-950)' },
  },
  {
    component: 'botão primário (.btn-primary)',
    theme: 'escuro, com o mouse em cima',
    media: HOVER,
    selector: '.btn-primary:where(.dark,.dark *):hover',
    declarations: { 'background-color': 'var(--color-slate-200)' },
  },
  {
    component: 'botão secundário (.btn-secondary)',
    theme: 'claro',
    selector: '.btn-secondary',
    declarations: {
      'border-color': 'var(--color-slate-300)',
      'background-color': 'var(--color-white)',
      color: 'var(--color-slate-700)',
    },
  },
  {
    component: 'botão secundário (.btn-secondary)',
    theme: 'escuro',
    selector: '.btn-secondary:where(.dark,.dark *)',
    declarations: {
      'border-color': 'var(--color-slate-700)',
      'background-color': 'var(--color-slate-900)',
      color: 'var(--color-slate-200)',
    },
  },
  {
    component: 'botão secundário (.btn-secondary)',
    theme: 'escuro, com o mouse em cima',
    media: HOVER,
    selector: '.btn-secondary:where(.dark,.dark *):hover',
    declarations: { 'background-color': 'var(--color-slate-800)' },
  },
  {
    component: 'botão de perigo (.btn-danger)',
    theme: 'claro e escuro',
    selector: '.btn-danger',
    declarations: { 'background-color': 'var(--color-rose-600)', color: 'var(--color-white)' },
  },
  {
    component: 'botão discreto (.btn-ghost)',
    theme: 'claro',
    selector: '.btn-ghost',
    declarations: { color: 'var(--color-slate-600)' },
  },
  {
    component: 'botão discreto (.btn-ghost)',
    theme: 'escuro',
    selector: '.btn-ghost:where(.dark,.dark *)',
    declarations: { color: 'var(--color-slate-300)' },
  },
  {
    component: 'botão discreto (.btn-ghost)',
    theme: 'escuro, com o mouse em cima',
    media: HOVER,
    selector: '.btn-ghost:where(.dark,.dark *):hover',
    declarations: { 'background-color': 'var(--color-slate-800)' },
  },
  {
    component: 'campo (.input)',
    theme: 'claro',
    selector: '.input',
    declarations: { 'background-color': 'var(--color-white)', color: 'var(--color-slate-900)' },
  },
  {
    component: 'campo (.input)',
    theme: 'escuro',
    selector: '.input:where(.dark,.dark *)',
    declarations: { 'background-color': 'var(--color-slate-900)', color: 'var(--color-slate-100)' },
  },
  {
    component: 'texto de exemplo do campo (.input::placeholder)',
    theme: 'escuro',
    selector: '.input:where(.dark,.dark *)::placeholder',
    declarations: { color: 'var(--color-slate-400)' },
  },
  {
    component: 'rótulo (.label)',
    theme: 'escuro',
    selector: '.label:where(.dark,.dark *)',
    declarations: { color: 'var(--color-slate-300)' },
  },
  {
    component: 'rótulo editorial (.eyebrow)',
    theme: 'escuro',
    selector: '.eyebrow:where(.dark,.dark *)',
    declarations: { color: 'var(--color-slate-400)' },
  },
];

/** Seletor sem diferenças de escrita: espaços, aspas em valor de atributo simples. */
export function normalizeSelector(selector) {
  return selector
    .replace(/\s+/g, ' ')
    .replace(/\s*([,()>+~])\s*/g, '$1')
    .replace(/=\s*(["'])([\w-]+)\1\s*\]/g, '=$2]')
    .trim();
}

function normalizeValue(value) {
  return value
    .replace(/!important\s*$/i, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([,()])\s*/g, '$1')
    .trim();
}

function normalizeAt(prelude) {
  return prelude
    .replace(/\s+/g, ' ')
    .replace(/\(\s*([^:)]+?)\s*:\s*/g, '($1:')
    .trim();
}

/** Divide no separador do nível de cima (fora de parênteses, colchetes e aspas). */
function splitTop(text, separator) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === '\\') {
        current += text[++i] ?? '';
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(' || ch === '[') {
      depth++;
    } else if (ch === ')' || ch === ']') {
      depth--;
    } else if (ch === separator && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

/**
 * Lê o CSS em regras { selectors, media, declarations } na ordem do arquivo. `media` junta as
 * @media em volta (as @layer e @supports não mudam o tema e ficam de fora).
 */
export function parseRules(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  let pos = 0;

  function readBlock(mediaStack) {
    let prelude = '';
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === '"' || ch === "'") {
        const end = text.indexOf(ch, pos + 1);
        const stop = end === -1 ? text.length : end + 1;
        prelude += text.slice(pos, stop);
        pos = stop;
        continue;
      }
      if (ch === '}') {
        pos++;
        return;
      }
      if (ch === ';') {
        // @import, @layer a, b; e afins: sem bloco.
        prelude = '';
        pos++;
        continue;
      }
      if (ch === '{') {
        pos++;
        const head = prelude.trim();
        prelude = '';
        if (head.startsWith('@')) {
          const isMedia = /^@media\b/i.test(head);
          const hasRules = /^@(media|layer|supports|container|scope|document)\b/i.test(head);
          if (hasRules) {
            readBlock(isMedia ? [...mediaStack, normalizeAt(head)] : mediaStack);
          } else {
            skipBlock();
          }
        } else {
          const body = readBody();
          const declarations = [];
          for (const piece of splitTop(body, ';')) {
            const colon = piece.indexOf(':');
            if (colon === -1) {
              continue;
            }
            const property = piece.slice(0, colon).trim().toLowerCase();
            const value = normalizeValue(piece.slice(colon + 1));
            if (property) {
              declarations.push([property, value]);
            }
          }
          rules.push({
            selectors: splitTop(head, ',').map(normalizeSelector).filter(Boolean),
            media: mediaStack.join(' '),
            declarations,
          });
        }
        continue;
      }
      prelude += ch;
      pos++;
    }
  }

  function skipBlock() {
    let depth = 1;
    while (pos < text.length && depth > 0) {
      const ch = text[pos++];
      if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
      }
    }
  }

  function readBody() {
    const start = pos;
    let depth = 1;
    while (pos < text.length) {
      const ch = text[pos];
      if (ch === '"' || ch === "'") {
        const end = text.indexOf(ch, pos + 1);
        pos = end === -1 ? text.length : end + 1;
        continue;
      }
      if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          const body = text.slice(start, pos);
          pos++;
          return body;
        }
      }
      pos++;
    }
    return text.slice(start);
  }

  readBlock([]);
  return rules;
}

/**
 * Confere as declarações essenciais. Para cada uma vale a última ocorrência no CSS (a que ganha
 * na cascata entre regras do mesmo seletor). Devolve a lista do que falta ou mudou.
 */
export function checkCss(css, essentials = ESSENTIAL_RULES) {
  const rules = parseRules(css);
  const problems = [];
  for (const essential of essentials) {
    const selector = normalizeSelector(essential.selector);
    const media = essential.media ? normalizeAt(essential.media) : '';
    const found = new Map();
    for (const rule of rules) {
      if (rule.media !== media || !rule.selectors.includes(selector)) {
        continue;
      }
      for (const [property, value] of rule.declarations) {
        found.set(property, value);
      }
    }
    for (const [property, expected] of Object.entries(essential.declarations)) {
      const actual = found.get(property);
      if (actual !== normalizeValue(expected)) {
        problems.push({
          component: essential.component,
          theme: essential.theme,
          selector,
          media,
          property,
          expected: normalizeValue(expected),
          actual: actual ?? null,
        });
      }
    }
  }
  return problems;
}

export function formatProblems(problems) {
  const lines = [
    'O CSS gerado pelo build está incompleto: faltam declarações essenciais dos componentes.',
  ];
  for (const p of problems) {
    const where = p.media ? `\`${p.selector}\` dentro de \`${p.media}\`` : `\`${p.selector}\``;
    const what = p.actual === null ? 'não encontrado' : `valor diferente: \`${p.actual}\``;
    lines.push(
      `  - ${p.component}, tema ${p.theme}: \`${p.property}: ${p.expected}\` em ${where} (${what}).`,
    );
  }
  lines.push(
    'Com o CSS assim a tela sai errada (o botão primário escuro sem fundo, por exemplo, fica com o texto da cor do fundo).',
    'O que fazer: rode o build de novo (npm run build, ou docker compose build na VPS). Se persistir, confira se o src/app/globals.css mudou essas cores de propósito (então atualize ESSENTIAL_RULES em scripts/check-built-css.mjs) ou se voltou a ter variante (dark:, hover:, disabled:...) dentro de @apply; veja docs/ARQUITETURA.md §15, "CSS do build".',
  );
  return lines.join('\n');
}

function collectCssFiles(target, out) {
  const stat = statSync(target);
  if (stat.isDirectory()) {
    for (const entry of readdirSync(target).sort()) {
      collectCssFiles(path.join(target, entry), out);
    }
  } else if (target.endsWith('.css')) {
    out.push(target);
  }
  return out;
}

function main(argv) {
  const targets = argv.length > 0 ? argv : [path.join('.next', 'static')];
  const files = [];
  for (const target of targets) {
    try {
      collectCssFiles(target, files);
    } catch {
      // Caminho que não existe: tratado abaixo como "nenhum CSS".
    }
  }
  if (files.length === 0) {
    console.error(
      `Nenhum arquivo .css encontrado em ${targets.join(', ')}. O que fazer: rode npm run build antes desta checagem (ou passe o caminho dos .css gerados).`,
    );
    return 2;
  }
  const css = files.map((file) => readFileSync(file, 'utf8')).join('\n');
  const problems = checkCss(css);
  if (problems.length > 0) {
    console.error(formatProblems(problems));
    return 1;
  }
  const total = ESSENTIAL_RULES.reduce((n, r) => n + Object.keys(r.declarations).length, 0);
  console.log(
    `CSS do build conferido: as ${total} declarações essenciais dos componentes estão no CSS gerado, nos temas claro e escuro (${files.length} arquivo(s) .css).`,
  );
  return 0;
}

/**
 * Roda como CLI só quando este arquivo é o script chamado. Compara os caminhos reais: o Node
 * resolve symlinks no `import.meta.url`, mas não no `process.argv[1]`; sem o `realpathSync`, a
 * chamada por um caminho com symlink saía com 0 sem conferir nada.
 */
function isEntryPoint() {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  process.exitCode = main(process.argv.slice(2));
}
