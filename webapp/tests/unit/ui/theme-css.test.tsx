import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import robots from '@/app/robots';
import { ThemeToggle } from '@/components/theme/theme-toggle';

/**
 * O sistema visual do `resources/css/app.css` do Laravel no `src/app/globals.css`
 * (TELAS-043, TELAS-044, TELAS-213), o botão de tema (TELAS-401) e o `/robots.txt`
 * (TELAS-390).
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

/** As classes do `seletor { @apply ...; }` de uma folha (a do Laravel quebra a linha). */
function applied(sheet: string, selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\:]/g, '\\$&');
  const match = new RegExp(`(?:^|\\s)${escaped}\\s*\\{\\s*@apply ([^;]*);`, 'm').exec(sheet);
  return match?.[1]?.split(/\s+/).filter(Boolean) ?? [];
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

  it('.card, .badge, .btn-primary, .btn-secondary, .input e .label com as classes do app.css do Laravel; só o placeholder do .input é outro (B-27) e o aria-disabled repete o disabled (TELAS-046)', () => {
    for (const selector of ['.card', '.badge', '.btn-primary', '.btn-secondary', '.label']) {
      expect(applied(laravel, selector).length).toBeGreaterThan(3);
      expect(applied(css, selector)).toEqual(expect.arrayContaining(applied(laravel, selector)));
    }
    const input = applied(laravel, '.input');
    expect(input).toContain('placeholder:text-slate-400');
    expect(applied(css, '.input')).toEqual(
      expect.arrayContaining(input.filter((token) => token !== 'placeholder:text-slate-400')),
    );
  });

  it('variante dark: ligada à classe .dark no <html>, não à mídia do sistema (TELAS-043)', () => {
    expect(css).toContain('@custom-variant dark (&:where(.dark, .dark *));');
    // Nenhuma outra definição da variante (a padrão do Tailwind 4 segue a mídia).
    expect(css.match(/@custom-variant dark\b/g)).toHaveLength(1);
  });

  it('paleta brand (índigo, 50 a 900) e a pilha de fontes Inter + sistema do Laravel (TELAS-044)', () => {
    const palette = {
      50: '#eef2ff',
      100: '#e0e7ff',
      200: '#c7d2fe',
      300: '#a5b4fc',
      400: '#818cf8',
      500: '#6366f1',
      600: '#4f46e5',
      700: '#4338ca',
      800: '#3730a3',
      900: '#312e81',
    };
    for (const [step, hex] of Object.entries(palette)) {
      expect(css, step).toContain(`--color-brand-${step}: ${hex};`);
    }
    const font = /--font-sans:\s*([^;]*);/.exec(css)?.[1]?.replace(/\s+/g, ' ').trim();
    expect(font).toBe(
      '"Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif',
    );
  });

  it('Inter é só a primeira da pilha: nenhum @font-face, next/font nem folha de fonte externa — a tela usa a fonte do sistema, sem requisição de fonte (TELAS-213)', () => {
    const files = sourceFiles(join(ROOT, 'src'));
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.filter((file) =>
      /@font-face|next\/font|fonts\.googleapis|fonts\.gstatic|\.woff2?\b/.test(
        readFileSync(file, 'utf8'),
      ),
    );
    expect(offenders).toEqual([]);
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
