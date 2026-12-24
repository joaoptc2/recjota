/**
 * As classes do Tailwind de um componente de uma folha (o `src/app/globals.css` ou o `app.css` do
 * Laravel), juntas como se fossem um `@apply` só.
 *
 * No Laravel cada componente é um `@apply` com as variantes dentro (`dark:bg-slate-900`). No
 * webapp cada estado é uma regra própria com `@apply` só de utilitários sem variante
 * (`.card:where(.dark, .dark *) { @apply bg-slate-900; }`; ARQUITETURA §15, "CSS do build"): aqui
 * o estado do seletor volta a ser o prefixo da variante, e as duas folhas ficam comparáveis.
 */

/** Estado do seletor → prefixo da variante do Tailwind 4 (o `@media (hover: hover)` é do `hover`). */
const STATES: readonly (readonly [string, string])[] = [
  [':where(.dark, .dark *)', 'dark:'],
  ['[aria-disabled="true"]', 'aria-disabled:'],
  [':focus-visible', 'focus-visible:'],
  [':focus', 'focus:'],
  [':hover', 'hover:'],
  [':disabled', 'disabled:'],
  ['::placeholder', 'placeholder:'],
];

/** Divide uma lista de seletores nas vírgulas de fora dos parênteses. */
function splitSelectors(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of list) {
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
    } else if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current.trim());
  return parts.filter(Boolean);
}

/** O prefixo de variante de `selector` em relação ao componente, ou null se é de outro componente. */
function variantOf(selector: string, component: string): string | null {
  const normalized = selector.replace(/\s+/g, ' ');
  if (!normalized.startsWith(component)) {
    return null;
  }
  let rest = normalized.slice(component.length);
  if (/^[\w-]/.test(rest)) {
    // `.btn-primary-x` não é o `.btn-primary`.
    return null;
  }
  let prefix = '';
  while (rest !== '') {
    const state = STATES.find(([suffix]) => rest.startsWith(suffix));
    if (!state) {
      throw new Error(`estado sem variante conhecida em "${selector}": "${rest}"`);
    }
    prefix += state[1];
    rest = rest.slice(state[0].length);
  }
  return prefix;
}

export function componentClasses(sheet: string, component: string): string[] {
  const css = sheet.replace(/\/\*[\s\S]*?\*\//g, '');
  const classes: string[] = [];
  for (const match of css.matchAll(/([^{};]+)\{\s*@apply\s+([^;]+);\s*\}/g)) {
    const selectors = splitSelectors(match[1] ?? '');
    const applied = (match[2] ?? '').split(/\s+/).filter(Boolean);
    for (const selector of selectors) {
      const prefix = variantOf(selector, component);
      if (prefix === null) {
        continue;
      }
      classes.push(...applied.map((name) => `${prefix}${name}`));
    }
  }
  return classes;
}
