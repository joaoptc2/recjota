import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import robots from '@/app/robots';
import { ThemeToggle } from '@/components/theme/theme-toggle';
import { componentClasses } from './component-classes';

/**
 * O sistema visual do `src/app/globals.css`: a base do `resources/css/app.css` do Laravel
 * (TELAS-043, TELAS-045, TELAS-046) com a identidade RecJota por cima (paleta, fontes,
 * botão principal; ARQUITETURA §33, que substitui TELAS-044 e TELAS-213), o botão de tema
 * (TELAS-401) e o `/robots.txt` (TELAS-390).
 */

const ROOT = join(__dirname, '..', '..', '..');
const css = readFileSync(join(ROOT, 'src/app/globals.css'), 'utf8');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(full);
    }
    return /\.(tsx?|css)$/.test(entry.name) ? [full] : [];
  });
}

/**
 * As classes do componente numa folha, como um `@apply` só: no webapp cada estado é uma regra
 * própria (`.card:where(.dark, .dark *) { @apply bg-slate-900; }` vira `dark:bg-slate-900`; ver
 * component-classes.ts); no Laravel o `@apply` já traz as variantes (e quebra a linha).
 */
function applied(sheet: string, selector: string): string[] {
  return componentClasses(sheet, selector);
}

describe('tema e CSS', () => {
  const laravel = readFileSync(join(ROOT, '..', 'resources/css/app.css'), 'utf8');

  it('base igual à do app.css do Laravel: fundo slate-50 e texto slate-900 (escuro slate-950 e slate-100), antialias, sem destaque de toque e foco visível de 2 px brand-500 com afastamento (TELAS-045)', () => {
    for (const selector of ['body', ':focus-visible']) {
      expect(applied(laravel, selector).length).toBeGreaterThan(2);
      expect(applied(css, selector)).toEqual(applied(laravel, selector));
    }
    expect(css).toMatch(/html\s*\{[^}]*-webkit-tap-highlight-color:\s*transparent;/);
  });

  it('.card, .badge, .btn-secondary e .label com as classes do app.css do Laravel; .btn-primary em tinta e .input com foco em tinta, da identidade RecJota (ARQUITETURA §33); o aria-disabled repete o disabled (TELAS-046)', () => {
    for (const selector of ['.card', '.badge', '.btn-secondary', '.label']) {
      expect(applied(laravel, selector).length).toBeGreaterThan(3);
      expect(applied(css, selector)).toEqual(expect.arrayContaining(applied(laravel, selector)));
    }
    // Ação principal em tinta (INK sobre o papel; no escuro, o inverso): o vermelho é acento.
    const primary = applied(css, '.btn-primary');
    expect(primary).toEqual(
      expect.arrayContaining([
        'bg-slate-950',
        'text-slate-50',
        'dark:bg-slate-50',
        'dark:text-slate-950',
        'disabled:opacity-60',
        'aria-disabled:opacity-60',
      ]),
    );
    expect(primary.some((token) => token.startsWith('bg-brand'))).toBe(false);
    // Campo focado com anel em tinta: anel vermelho se confundia com erro.
    const input = applied(css, '.input');
    expect(input).toEqual(
      expect.arrayContaining(['focus:ring-2', 'focus:ring-slate-950', 'dark:focus:ring-slate-50']),
    );
    expect(input.some((token) => token.includes('ring-brand'))).toBe(false);
  });

  it('nenhuma variante (dark:, hover:, disabled:...) dentro de @apply: cada estado é uma regra própria, porque o minificador às vezes apagava a regra do tema escuro gerada pelo @apply com variantes (ARQUITETURA §15, "CSS do build")', () => {
    const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const lists = [...code.matchAll(/@apply\s+([^;]+);/g)].map((match) => match[1] ?? '');
    expect(lists.length).toBeGreaterThan(20);
    const withVariant = lists.flatMap((list) =>
      // Variante = qualquer ':' fora de colchetes (pega também 2xl:, group-hover/x:, [&_svg]:, @md:).
      list.split(/\s+/).filter((name) => /^(?:[^[:]|\[[^\]]*\])+:/.test(name)),
    );
    expect(withVariant).toEqual([]);
    // Os estados que a checagem pós-build confere continuam lá, cada um no seu seletor.
    for (const component of ['.btn-primary', '.btn-secondary', '.btn-ghost', '.card', '.input']) {
      expect(css, component).toContain(`${component}:where(.dark, .dark *) {`);
    }
  });

  it('todo :hover do globals.css fica dentro de @media (hover: hover), como a variante hover do Tailwind 4 (no celular o toque não deixa o botão preso na cor do hover)', () => {
    const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const hovers = code.match(/[^\s{}][^{}]*:hover\s*\{/g) ?? [];
    expect(hovers.length).toBeGreaterThanOrEqual(6);
    const wrapped = code.match(/@media \(hover: hover\) \{\s*[^{}]*:hover\s*\{/g) ?? [];
    expect(wrapped).toHaveLength(hovers.length);
  });

  it('variante dark: ligada à classe .dark no <html>, não à mídia do sistema (TELAS-043)', () => {
    expect(css).toContain('@custom-variant dark (&:where(.dark, .dark *));');
    // Nenhuma outra definição da variante (a padrão do Tailwind 4 segue a mídia).
    expect(css.match(/@custom-variant dark\b/g)).toHaveLength(1);
  });

  it('identidade RecJota (brand book v1.0): REC RED como acento (brand-500), neutros quentes do PAPER ao INK no lugar do slate, e as três famílias de fonte (ARQUITETURA §33)', () => {
    expect(css).toContain('--color-rec: #e63946;');
    expect(css).toContain('--color-paper: #f4efe6;');
    expect(css).toContain('--color-ink: #0a0a0a;');
    expect(css).toContain('--color-brand-500: #e63946;');
    // Texto e botão no acento usam 600 (4,9:1 sobre o papel, 5,6:1 sobre o branco).
    expect(css).toContain('--color-brand-600: #c9202f;');
    expect(css).toContain('--color-slate-50: #f4efe6;');
    expect(css).toContain('--color-slate-950: #0a0a0a;');
    for (const [variable, family] of [
      ['--font-sans', '"Inter Variable"'],
      ['--font-display', '"Inter Tight Variable"'],
      ['--font-mono', '"JetBrains Mono Variable"'],
    ] as const) {
      const stack = new RegExp(`${variable}:\\s*([^;]*);`).exec(css)?.[1]?.trim() ?? '';
      expect(stack.startsWith(family), variable).toBe(true);
    }
  });

  it('fontes servidas pelo próprio app (@fontsource-variable no layout raiz): nenhuma folha ou arquivo de fonte de terceiros (Google Fonts), que a CSP `font-src self` bloquearia (ARQUITETURA §33)', () => {
    const files = sourceFiles(join(ROOT, 'src'));
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.filter((file) =>
      /next\/font|fonts\.googleapis|fonts\.gstatic/.test(readFileSync(file, 'utf8')),
    );
    expect(offenders).toEqual([]);
    const layout = readFileSync(join(ROOT, 'src/app/layout.tsx'), 'utf8');
    for (const pkg of ['inter', 'inter-tight', 'jetbrains-mono']) {
      expect(layout).toContain(`import '@fontsource-variable/${pkg}';`);
    }
  });

  it('botão de tema: rótulo fixo "Alternar tema claro e escuro", sem aria-pressed; o sol aparece no claro e a lua no escuro, pelo CSS (TELAS-401)', () => {
    const html = renderToStaticMarkup(<ThemeToggle />);
    const button = /^<button[^>]*>/.exec(html)?.[0] ?? '';
    expect(button).toContain('type="button"');
    expect(button).toContain('aria-label="Alternar tema claro e escuro"');
    expect(button).toContain('title="Alternar tema claro e escuro"');
    expect(button).not.toContain('aria-pressed');
    const icons = html.match(/<svg[^>]*>/g) ?? [];
    expect(icons).toHaveLength(2);
    // Sol (lucide-sun) some no escuro; lua (lucide-moon) só aparece no escuro.
    expect(icons[0]).toMatch(/class="[^"]*lucide-sun[^"]*dark:hidden"/);
    expect(icons[1]).toMatch(/class="[^"]*lucide-moon[^"]*hidden dark:block"/);
    for (const icon of icons) {
      expect(icon).toContain('aria-hidden="true"');
    }
  });

  it('/robots.txt libera tudo, como o do Laravel: quem tira as telas da busca é o noindex de cada página (TELAS-390)', () => {
    expect(robots()).toEqual({ rules: { userAgent: '*', allow: '/' } });
  });
});
